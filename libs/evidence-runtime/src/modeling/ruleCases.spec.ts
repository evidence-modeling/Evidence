import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectAcceptanceTests } from '@evidence/acceptance-compiler';
import {
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
} from '@evidence/protocol/modeling';
import {
  createEmptyDomainModel,
  type DomainModelDocument,
} from '@evidence/schema';
import { expect, it } from 'vitest';
import { createWorkspace, readWorkspaceSnapshot } from '../workspaces.js';
import { openModelingWorkspace } from './index.js';

const definitions = `const d = Context("Sales domain", {kind:"domain"})
const c = Context("Sale", {kind:"contract"})
const buyer = Role(c,"Buyer",{kind:"party"})
const seller = Role(c,"Seller",{kind:"party"})
Assign(Person("Customer",{domain:d}),buyer)
Assign(Party("Merchant",{domain:d}),seller)
const item = Product("Machine",{domain:d})
const contract = Contract(c,"Purchase",{buyer:buyer,seller:seller,subject:item,id:Id()})
const request = Request(contract,"Confirm delivery",{issuer:seller,debtor:buyer,id:Id()})
const receipt = Confirmation(request,"Delivery receipt",{issuer:buyer,receivedAt:Timestamp()})`;

function story(variable: string, title: string, receivedAt: string) {
  return `const ${variable} = Story("${title}",{context:c,provenance:"simulation"})
const ${variable}Sale = Perform(${variable},contract,{id:"signed",actor:buyer,target:seller,activity:"Sign",asOf:"2025-12-31T23:59:00Z"})
const ${variable}Request = Perform(${variable},request,{id:"request",actor:seller,target:buyer,activity:"Request",asOf:"2026-01-01T00:00:00Z",basedOn:[${variable}Sale],values:{expiredAt:"2026-01-05T00:00:00Z"}})
Perform(${variable},receipt,{id:"received",actor:buyer,target:seller,activity:"Record receipt",asOf:"2026-01-04T00:00:00Z",basedOn:[${variable}Request],values:{receivedAt:"${receivedAt}"}})`;
}

const lookup = `const c = FindContext("Sale")
const request = FindEvidence(c,"Confirm delivery")
const receipt = FindEvidence(c,"Delivery receipt")
const positive = Step(FindStory("Early receipt"),"received")
const boundary = Step(FindStory("At the deadline"),"received")
const rule = FindRule(c,"Delivery deadline")`;

function expectCases(
  document: DomainModelDocument,
  early: string,
  boundary: string,
  late: string,
  guardId: string,
) {
  for (const [title, receivedAt] of [
    ['Early receipt', early],
    ['At the deadline', boundary],
  ] as const) {
    const selected = document.stories.find((flow) => flow.title === title)!;
    const projection = projectAcceptanceTests(document, undefined, selected.id);
    expect(projection.partialStories).toEqual([]);
    expect(
      projection.flows.find(({ id }) => id === selected.id)?.steps.at(-1),
    ).toMatchObject({ status: 201, inputs: { received_at: receivedAt } });
    const refusals = projection.flows.filter(
      ({ origin }) => origin === 'rule_counterexample',
    );
    if (title === 'Early receipt') expect(refusals).toEqual([]);
    else {
      expect(refusals).toHaveLength(1);
      expect(refusals[0].counterexample).toMatchObject({
        ruleRef: guardId,
        counterexampleId: 'late',
        sourceFlowId: selected.id,
        sourceStepRef: `${selected.id}#received`,
      });
      expect(refusals[0].steps.at(-1)).toMatchObject({
        status: 409,
        inputs: { received_at: late },
        assertions: {
          '$.code': 'guard.rejected',
          '$.failedRuleRef': guardId,
        },
      });
    }
  }
}

it('persists and replays early delivery, the inclusive boundary and a rule rejection as the deadline moves from 24h to 48h', async () => {
  const root = await mkdtemp(join(tmpdir(), 'evidence-rule-cases-'));
  try {
    await createWorkspace(root, createEmptyDomainModel(), {
      githubWorkflows: false,
    });
    const execute = async (program: string, requireRehearsal = true) => {
      const task = randomUUID();
      const host = await openModelingWorkspace(root, 2, () => ({
        subject: 'owner',
        task,
        client: 'test',
        mode: 'W',
        approver: 'owner',
        contexts: 'all',
        createContexts: true,
        expires: Number.MAX_SAFE_INTEGER,
      }));
      try {
        const state = ModelingGetStateResponseSchema.parse(
          await host.port.call('get_state', {}),
        );
        if (state.status !== 'ok') throw Error(JSON.stringify(state));
        return ModelingExecuteResponseSchema.parse(
          await host.port.call('execute', {
            base: state.base,
            operationId: randomUUID(),
            description: 'Maintain delivery deadline and examples',
            program,
            intent: 'apply',
            requireRehearsal,
          }),
        );
      } finally {
        host.close();
      }
    };
    {
      const early24 = '2026-01-01T12:00:00Z';
      const at24 = '2026-01-02T00:00:00Z';
      const late24 = '2026-01-02T01:00:00Z';
      const at48 = '2026-01-03T00:00:00Z';
      const late48 = '2026-01-03T00:01:00Z';
      const created = await execute(`${definitions}
${story('early', 'Early receipt', early24)}
${story('exact', 'At the deadline', at24)}
const late = Counterexample(exact.received,{id:"late",title:"Refuse late delivery",inputs:{receivedAt:"${late24}"},basedOn:[exact.request]})
Require("Delivery deadline",{kind:"precondition",event:"before_emit",subject:receipt,counterexamples:[late]},LessOrEqual(receipt.receivedAt,request.startedAt + Hours(24)))`);
      expect(created.status, JSON.stringify(created)).toBe('committed');
      const before = await readWorkspaceSnapshot(root);
      const rule = before.document.rules.find(
        ({ label }) => label === 'Delivery deadline',
      );
      const priorExample = rule?.counterexamples?.[0];
      if (!rule || !priorExample) throw Error('Missing delivery rejection');
      expectCases(before.document, early24, at24, late24, rule.id);

      const rejectedChange = await execute(`${lookup}
ChangeRule(rule,LessOrEqual(receipt.receivedAt,request.startedAt + Hours(48)))`);
      expect(rejectedChange).toMatchObject({
        status: 'invalid',
        diagnostics: [
          {
            code: 'rehearsal.rule_counterexample',
            message: expect.stringContaining(
              'runtime accepted the counterexample',
            ),
          },
        ],
      });
      const forbiddenInput = await execute(`${lookup}
const late = Counterexample(boundary,{id:"late",title:"Refuse late delivery",inputs:{confirmedAt:"${late24}"}})
ChangeRule(rule,{counterexamples:[late]})`);
      expect(forbiddenInput).toMatchObject({
        status: 'invalid',
        diagnostics: [
          {
            code: 'rule.counterexample.forbiddenInput',
            message: expect.stringContaining('confirmed_at'),
          },
        ],
      });
      const templateAnchor = await execute(
        `${lookup}
const template = Story("Receipt template",{context:c,provenance:"simulation"})
const upstream = Input(template,"request",request)
const received = Perform(template,receipt,{id:"received",actor:FindRole(c,"Buyer"),target:FindRole(c,"Seller"),activity:"Record receipt",asOf:"2026-01-04T00:00:00Z",basedOn:[upstream],values:{receivedAt:"${at24}"}})
const late = Counterexample(received,{id:"late",title:"Refuse late delivery",inputs:{receivedAt:"${late24}"}})
ChangeRule(rule,{counterexamples:[late]})`,
        false,
      );
      expect(templateAnchor).toMatchObject({
        status: 'invalid',
        diagnostics: [
          {
            code: 'rehearsal.rule_counterexample',
            message: expect.stringContaining('不能单独执行'),
          },
        ],
      });
      expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
        before.sourceDigest,
      );

      const changed = await execute(`${lookup}
ChangeStep(positive,{values:{receivedAt:"${late24}"}})
ChangeStep(boundary,{values:{receivedAt:"${at48}"}})
const late = Counterexample(boundary,{id:"late",title:"Refuse late delivery",inputs:{receivedAt:"${late48}"}})
ChangeRule(rule,{predicate:LessOrEqual(receipt.receivedAt,request.startedAt + Hours(48)),counterexamples:[late]})`);
      expect(changed.status, JSON.stringify(changed)).toBe('committed');
      const after = await readWorkspaceSnapshot(root);
      expectCases(after.document, late24, at48, late48, rule.id);
      expect(await execute(`${lookup}\nRemoveStep(boundary)`)).toMatchObject({
        status: 'invalid',
        diagnostics: [{ code: 'rule.counterexample.unresolved' }],
      });
      expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
        after.sourceDigest,
      );
      expect(
        await execute(`${lookup}\nChangeRule(rule,{counterexamples:[]})`),
      ).toMatchObject({ status: 'committed' });
      const { document } = await readWorkspaceSnapshot(root);
      const { storyId } = priorExample;
      const cleared = projectAcceptanceTests(document, undefined, storyId);
      expect(
        cleared.flows.find(({ id }) => id === storyId)?.steps.at(-1),
      ).toMatchObject({ status: 201, inputs: { received_at: at48 } });
      expect(
        cleared.flows.some(({ origin }) => origin === 'rule_counterexample'),
      ).toBe(false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
