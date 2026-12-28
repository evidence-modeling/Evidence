import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectAcceptanceTests } from '@evidence/acceptance-compiler';
import {
  MODELING_PROTOCOL_VERSION,
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
} from '@evidence/protocol/modeling';
import {
  createEmptyDomainModel,
  type DomainModelDocument,
} from '@evidence/schema';
import { expect, it } from 'vitest';
import {
  createWorkspace,
  readWorkspaceSnapshot,
  saveWorkspace,
} from '../workspaces.js';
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

function story(
  variable: string,
  title: string,
  receivedAt: string,
  clock = '2026-01-04T00:00:00Z',
) {
  return `const ${variable} = Story("${title}",{context:c,provenance:"simulation"})
const ${variable}Sale = Perform(${variable},contract,{id:"signed",actor:buyer,target:seller,activity:"Sign",asOf:"2025-12-31T23:59:00Z"})
const ${variable}Request = Perform(${variable},request,{id:"request",actor:seller,target:buyer,activity:"Request",asOf:"2026-01-01T00:00:00Z",basedOn:[${variable}Sale],values:{expiredAt:"2026-01-05T00:00:00Z"}})
Perform(${variable},receipt,{id:"received",actor:buyer,target:seller,activity:"Record receipt",asOf:"${clock}",basedOn:[${variable}Request],values:{receivedAt:"${receivedAt}"}})`;
}

const early24 = '2026-01-01T12:00:00Z';
const at24 = '2026-01-02T00:00:00Z';
const late24 = '2026-01-02T01:00:00Z';
const at48 = '2026-01-03T00:00:00Z';
const late48 = '2026-01-03T00:01:00Z';
const initialDeadline = `${definitions}
${story('early', 'Early receipt', early24)}
${story('exact', 'At the deadline', at24)}
const late = Counterexample(exact.received,{id:"late",title:"Refuse late delivery",inputs:{receivedAt:"${late24}"},basedOn:[exact.request]})
Require("Delivery deadline",{kind:"precondition",event:"before_emit",subject:receipt,counterexamples:[late]},LessOrEqual(receipt.receivedAt,request.startedAt + Hours(24)))`;

const initialClock = `${definitions}
${story('early', 'Early receipt', early24, early24)}
${story('exact', 'At the deadline', at24, at24)}
Require("Delivery deadline",{kind:"precondition",event:"before_emit",subject:receipt},LessOrEqual(Clock(),request.startedAt + Hours(24)))`;

const proofLookup = `const c = FindContext("Sale")
const receipt = FindEvidence(c,"Delivery receipt")
const boundary = Step(FindStory("At the deadline"),"received")`;
const lookup = `${proofLookup}
const request = FindEvidence(c,"Confirm delivery")
const positive = Step(FindStory("Early receipt"),"received")
const rule = FindRule(c,"Delivery deadline")`;

const initialPrice = `${definitions.replace('receivedAt:Timestamp()', 'receivedAt:Timestamp(),quote:MoneyType("CNY")')}
${story('exact', 'At the deadline', at24).replace(`receivedAt:"${at24}"`, `receivedAt:"${at24}",quote:CNY(120000)`)}
const late = Counterexample(exact.received,{id:"late",title:"Reject different amount",inputs:{quote:CNY(125000)},basedOn:[exact.request]})
Require("Delivery price",{kind:"precondition",event:"before_emit",subject:receipt,counterexamples:[late]},Equal(receipt.quote,CNY(120000)))`;

const monthlySettlement = `const flow = FindStory("At the deadline")
const contract = FindEvidence(c,"Purchase")
const buyer = FindRole(c,"Buyer")
const seller = FindRole(c,"Seller")
const settlement = Request(contract,"Monthly settlement",{issuer:seller,debtor:buyer,basedOn:receipt,amount:MoneyType("CNY")})
const paid = Confirmation(settlement,"Monthly payment receipt",{issuer:buyer})
const billed = Perform(flow,settlement,{id:"monthly",actor:seller,target:buyer,activity:"Bill monthly",asOf:"2026-01-31T00:00:00Z",basedOn:[Step(flow,"signed"),boundary],values:{amount:CNY(150000),expiredAt:"2026-02-15T00:00:00Z"}})
Perform(flow,paid,{id:"month-paid",actor:buyer,target:seller,activity:"Pay monthly",asOf:"2026-02-01T00:00:00Z",basedOn:[billed]})`;

const revisedDeadline = `${lookup}
ChangeStep(positive,{values:{receivedAt:"${late24}"}})
ChangeStep(boundary,{values:{receivedAt:"${at48}"}})
const late = Counterexample(boundary,{id:"late",title:"Refuse late delivery",inputs:{receivedAt:"${late48}"},basedOn:[Step(FindStory("At the deadline"),"request")]})
ChangeRule(rule,{predicate:LessOrEqual(receipt.receivedAt,request.startedAt + Hours(48)),counterexamples:[late]})`;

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
      const host = await openModelingWorkspace(
        root,
        MODELING_PROTOCOL_VERSION,
        () => ({
          subject: 'owner',
          task,
          client: 'test',
          mode: 'W',
          approver: 'owner',
          contexts: 'all',
          createContexts: true,
          expires: Number.MAX_SAFE_INTEGER,
        }),
      );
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
      const created = await execute(initialDeadline);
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

      const changed = await execute(revisedDeadline);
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

async function reviewFixture(
  kind: 'deadline' | 'clock' | 'price' | 'settlement' = 'deadline',
) {
  const initial =
    kind === 'price'
      ? initialPrice
      : kind === 'clock'
        ? initialClock
        : initialDeadline;
  const root = await mkdtemp(join(tmpdir(), 'evidence-assumption-cases-'));
  await createWorkspace(root, createEmptyDomainModel(), {
    githubWorkflows: false,
  });
  const host = await openModelingWorkspace(
    root,
    MODELING_PROTOCOL_VERSION,
    () => ({
      subject: 'owner',
      task: 'review-delivery',
      client: 'test',
      mode: 'W',
      approver: 'owner',
      contexts: 'all',
      createContexts: true,
      expires: Number.MAX_SAFE_INTEGER,
    }),
  );
  const base = async () => {
    const state = ModelingGetStateResponseSchema.parse(
      await host.port.call('get_state', {}),
    );
    if (state.status !== 'ok') throw Error(JSON.stringify(state));
    return state.base;
  };
  const execute = async (program: string) =>
    host.port.call('execute', {
      base: await base(),
      operationId: randomUUID(),
      description: 'Review delivery terms',
      program,
      intent: 'apply',
      requireRehearsal: true,
    });
  const assumption =
    kind === 'price'
      ? `Assume(exact.received,{impact:"high",category:"pricing_and_derivation",summary:"确认货款",rationale:"尚无合同约定",currentChoice:"1,200 元",alternatives:[{id:"discount",label:"1,000 元",businessEffect:"降低货款"}]})`
      : kind === 'settlement'
        ? `Assume(exact.received,{impact:"high",category:"pricing_and_derivation",summary:"如何结算货款",rationale:"尚未约定结算周期",currentChoice:"逐笔付款",alternatives:[{id:"monthly",label:"签收后按月结算",businessEffect:"月底归集签收凭证"}]})`
        : `Assume(exact.received,{impact:"high",category:"deadline_and_breach",summary:"交货期限",rationale:"尚无合同约定",currentChoice:"24 小时内签收",alternatives:[{id:"extend",label:"48 小时内签收",businessEffect:"第二天内仍可签收"}]})`;
  const adjacent = `Assume(exact.received,{impact:"medium",category:"rights_direction",summary:"核对凭证",rationale:"尚未确认签收主体",currentChoice:"买方签收",alternatives:[{id:"carrier",label:"物流方签收",businessEffect:"核对物流凭证"}]})`;
  const created = await execute(`${initial}\n${assumption}\n${adjacent}`);
  expect(created.status, JSON.stringify(created)).toBe('committed');
  const baseline = await readWorkspaceSnapshot(root);
  const selected = baseline.document.assumptions!.find(
    ({ impact }) => impact === 'high',
  )!;
  const other = baseline.document.assumptions!.find(
    ({ summary }) => summary === '核对凭证',
  )!;
  const rule = baseline.document.rules.find(
    ({ label }) =>
      label === (kind === 'price' ? 'Delivery price' : 'Delivery deadline'),
  )!;
  return { root, host, base, baseline, selected, other, rule, execute };
}

it('saves a single deadline decision with the changed rule, both proof cases and the rejecting case, then undoes them together', async () => {
  const { host, root, base, baseline, execute, selected, other, rule } =
    await reviewFixture();
  try {
    const at = await base();
    const turn = host.port.beginTurn({
      review: {
        revision: at.revision,
        assumptionId: selected.id,
        choice: '48 小时内签收',
      },
    });
    const staged = await execute(revisedDeadline);
    expect(staged, JSON.stringify(staged)).toMatchObject({
      status: 'previewed',
      requiredApprovals: [],
    });
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
      baseline.sourceDigest,
    );
    const saved = await turn.finish('completed', new AbortController().signal);
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: 'committed',
      base: { revision: at.revision + 1 },
      changes: expect.arrayContaining([
        { kind: 'assumption', id: expect.any(String) },
      ]),
    });
    if (saved?.status !== 'committed') throw Error('Expected checkpoint');
    const { document } = await readWorkspaceSnapshot(root);
    expect(document.assumptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: selected.id,
          currentChoice: '48 小时内签收',
          status: 'user_overridden',
          alternatives: [
            expect.objectContaining({ id: 'extend', label: '24 小时内签收' }),
          ],
        }),
        other,
      ]),
    );
    expect(
      document.rules.find(({ id }) => id === rule.id)?.expression,
    ).toContain('duration("2880m")');
    expectCases(document, late24, at48, late48, rule.id);
    expect(await host.undo(saved.checkpoint, saved.base)).toMatchObject({
      status: 'committed',
    });
    expect((await readWorkspaceSnapshot(root)).document).toEqual(
      baseline.document,
    );
  } finally {
    host.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('does not decide a discussion, stale choice, misaligned edit, failed check or cancelled candidate', async () => {
  const { host, root, base, baseline, execute, selected, other } =
    await reviewFixture();
  const signal = new AbortController().signal;
  try {
    const { revision } = await base();
    const review = {
      revision,
      assumptionId: selected.id,
      choice: '48 小时内签收',
    };
    for (const [options, program, receipt] of [
      [
        { reviewReadOnly: true },
        revisedDeadline,
        { status: 'denied', reason: 'review.discussion_only' },
      ],
      [
        { review: { ...review, revision: revision - 1 } },
        revisedDeadline,
        { status: 'stale' },
      ],
      [
        { review },
        'Change(FindStory("At the deadline"),{label:"New heading"})',
        { status: 'denied', reason: 'review.correction_mismatch' },
      ],
      [
        { review },
        `${revisedDeadline}\nChangeStep(Step(FindStory("At the deadline"),"request"),{values:{expiredAt:"2026-01-06T00:00:00Z"}})`,
        { status: 'denied', reason: 'review.correction_mismatch' },
      ],
      [
        { review },
        revisedDeadline.replace('Hours(48)', 'Hours(47)'),
        { status: 'denied', reason: 'review.correction_mismatch' },
      ],
      [
        { review: { ...review, assumptionId: 'different-assumption' } },
        revisedDeadline,
        { status: 'denied', reason: 'review.choice_unavailable' },
      ],
      [
        { review: { ...review, assumptionId: other.id, choice: '物流方签收' } },
        revisedDeadline,
        { status: 'denied', reason: 'review.correction_mismatch' },
      ],
      [
        { review: { ...review, assumptionId: other.id, choice: '物流方签收' } },
        `${lookup}\nChangeStep(boundary,{values:{receivedAt:"2026-01-01T23:00:00Z"}})`,
        { status: 'denied', reason: 'review.correction_mismatch' },
      ],
      [
        { review: { ...review, assumptionId: other.id, choice: '物流方签收' } },
        `${lookup}\nChangeRule(rule,And(LessOrEqual(receipt.receivedAt,request.startedAt+Hours(24)),true))`,
        { status: 'denied', reason: 'review.correction_mismatch' },
      ],
      [
        { review },
        `${revisedDeadline}\nRequire("Minimum wait",{kind:"precondition",event:"before_emit",subject:receipt},GreaterOrEqual(receipt.receivedAt,request.startedAt+Hours(25)))`,
        { status: 'denied', reason: 'review.correction_mismatch' },
      ],
      [
        { review },
        `${revisedDeadline}\n${monthlySettlement}`,
        { status: 'denied', reason: 'review.correction_mismatch' },
      ],
      [
        { review },
        `${lookup}\nChangeStep(boundary,{values:{receivedAt:"${at24}"}})`,
        { status: 'denied', reason: 'review.correction_mismatch' },
      ],
      [
        { review },
        `${lookup}\nChangeRule(rule,{counterexamples:[]})`,
        { status: 'denied', reason: 'review.correction_mismatch' },
      ],
      [
        { review },
        `${lookup}\nChangeRule(rule,LessOrEqual(receipt.receivedAt,request.startedAt + Hours(48)))`,
        { status: 'invalid' },
      ],
      [{ review }, revisedDeadline, { status: 'previewed' }],
    ] as const) {
      const turn = host.port.beginTurn(options);
      const outcome = await execute(program);
      expect(outcome, JSON.stringify(outcome)).toMatchObject(receipt);
      await turn.finish('discard', signal);
      expect(host.proposal()).toBeUndefined();
    }
    expect(
      await execute('ResolveAssumptions("forged", "48 小时内签收")'),
    ).toMatchObject({ status: 'invalid' });
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
      baseline.sourceDigest,
    );

    const staleTurn = host.port.beginTurn({ review });
    expect(await execute(revisedDeadline)).toMatchObject({
      status: 'previewed',
    });
    const edited = await readWorkspaceSnapshot(root);
    edited.document.stories.find(
      ({ title }) => title === 'Early receipt',
    )!.description = 'A concurrent edit';
    await saveWorkspace(root, edited.document, edited.sourceDigest);
    expect(await staleTurn.finish('completed', signal)).toMatchObject({
      status: 'stale',
    });
    const after = await readWorkspaceSnapshot(root);
    expect(after.document).toEqual(edited.document);
  } finally {
    host.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('does not let a pending choice bypass approval for a different confirmed decision', async () => {
  const { host, root, base, baseline, execute, selected, other, rule } =
    await reviewFixture();
  const signal = new AbortController().signal;
  try {
    other.status = 'user_confirmed';
    other.targetRefs[0].ruleIds = [rule.id];
    await saveWorkspace(root, baseline.document, baseline.sourceDigest);
    const protectedSource = await readWorkspaceSnapshot(root);
    const { revision } = await base();
    const turn = host.port.beginTurn({
      review: { revision, assumptionId: selected.id, choice: '48 小时内签收' },
    });
    expect(await execute(revisedDeadline)).toMatchObject({
      status: 'needs_approval',
      committed: false,
    });
    await turn.finish('needs_approval', signal);
    const proposal = host.proposal();
    if (!proposal) throw Error('Expected protected change proposal');
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
      protectedSource.sourceDigest,
    );
    expect(
      await host.decide({
        proposalRef: proposal.proposalRef,
        digest: proposal.digest,
        approver: 'owner',
        approved: false,
      }),
    ).toMatchObject({ status: 'denied', reason: 'proposal.rejected' });
    expect((await readWorkspaceSnapshot(root)).document.assumptions).toEqual(
      protectedSource.document.assumptions,
    );

    const retryAt = await base();
    const retry = host.port.beginTurn({
      review: {
        revision: retryAt.revision,
        assumptionId: selected.id,
        choice: '48 小时内签收',
      },
    });
    expect(await execute(revisedDeadline)).toMatchObject({
      status: 'needs_approval',
    });
    await retry.finish('needs_approval', signal);
    const approved = host.proposal();
    if (!approved) throw Error('Expected review requiring approval');
    expect(
      await host.decide({
        proposalRef: approved.proposalRef,
        digest: approved.digest,
        approver: 'owner',
        approved: true,
      }),
    ).toMatchObject({
      status: 'committed',
      base: { revision: retryAt.revision + 1 },
    });
    const { document } = await readWorkspaceSnapshot(root);
    expect(document.assumptions).toEqual(
      expect.arrayContaining([
        other,
        expect.objectContaining({
          id: selected.id,
          status: 'user_overridden',
          currentChoice: '48 小时内签收',
        }),
      ]),
    );
    expectCases(document, late24, at48, late48, rule.id);
  } finally {
    host.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('saves an explicitly supplied monetary correction only with a matching rule, preserving protected counterexample removals', async () => {
  const { host, root, base, baseline, execute, selected, rule } =
    await reviewFixture('price');
  const signal = new AbortController().signal;
  try {
    const { revision } = await base();
    const review = {
      revision,
      assumptionId: selected.id,
      choice: '实际按 1,500 元结算',
    };
    const price = `${proofLookup}
const rule = FindRule(c,"Delivery price")
ChangeStep(boundary,{values:{quote:CNY(150000)}})`;
    const predicate = 'Equal(receipt.quote,CNY(150000))';
    const deceptive = host.port.beginTurn({ review });
    expect(
      await execute(
        `${proofLookup}\nChangeRule(FindRule(c,"Delivery price"),Equal(receipt.quote,Percentage(CNY(150000),8000)))`,
      ),
    ).toMatchObject({ status: 'denied', reason: 'review.correction_mismatch' });
    await deceptive.finish('discard', signal);
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
      baseline.sourceDigest,
    );

    const destructive = host.port.beginTurn({ review });
    const proposed = await execute(
      `${price}\nChangeRule(rule,{predicate:${predicate},counterexamples:[]})`,
    );
    expect(proposed, JSON.stringify(proposed)).toMatchObject({
      status: 'needs_approval',
    });
    await destructive.finish('discard', signal);
    expect(host.proposal()).toBeUndefined();
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
      baseline.sourceDigest,
    );

    const amend = host.port.beginTurn({ review });
    const staged = await execute(`${price}\nChangeRule(rule,${predicate})`);
    expect(staged, JSON.stringify(staged)).toMatchObject({
      status: 'previewed',
      requiredApprovals: [],
    });
    expect(await amend.finish('completed', signal)).toMatchObject({
      status: 'committed',
    });
    const { document } = await readWorkspaceSnapshot(root);
    expect(document.assumptions).toContainEqual({
      ...selected,
      status: 'user_overridden',
      currentChoice: review.choice,
    });
    expect(
      document.rules.find(({ id }) => id === rule.id)?.expression,
    ).toContain('dyn(150000)');
    const proof = document.stories.find(
      ({ title }) => title === 'At the deadline',
    )!;
    const projection = projectAcceptanceTests(document, undefined, proof.id);
    expect(projection.partialStories).toEqual([]);
    expect(
      projection.flows.find(({ id }) => id === proof.id)?.steps.at(-1),
    ).toMatchObject({
      status: 201,
      inputs: { quote: { currency: 'CNY', minorUnits: 150000 } },
    });
    expect(
      projection.flows
        .find(({ origin }) => origin === 'rule_counterexample')
        ?.steps.at(-1),
    ).toMatchObject({
      status: 409,
      inputs: { quote: { currency: 'CNY', minorUnits: 125000 } },
      assertions: { '$.failedRuleRef': rule.id },
    });
  } finally {
    host.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('adopts monthly settlement through a new obligation and proof-linked steps on the reviewed story', async () => {
  const { host, root, base, execute, selected, baseline } =
    await reviewFixture('settlement');
  const signal = new AbortController().signal;
  try {
    const { revision } = await base();
    const review = {
      revision,
      assumptionId: selected.id,
      choice: '签收后按月结算 1,500 元',
    };
    const change = `${proofLookup}\n${monthlySettlement}`;
    const unrelated = host.port.beginTurn({ review });
    expect(
      await execute(
        `${change}\nChangeStep(Step(FindStory("Early receipt"),"received"),{values:{receivedAt:"${at24}"}})`,
      ),
    ).toMatchObject({ status: 'denied', reason: 'review.correction_mismatch' });
    await unrelated.finish('discard', signal);
    for (const program of [
      change.replace('CNY(150000)', 'CNY(160000)'),
      change
        .replace(',amount:MoneyType("CNY")', '')
        .replace('amount:CNY(150000),', ''),
    ]) {
      const wrongPrice = host.port.beginTurn({ review });
      expect(await execute(program)).toMatchObject({
        status: 'denied',
        reason: 'review.correction_mismatch',
      });
      await wrongPrice.finish('discard', signal);
    }
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
      baseline.sourceDigest,
    );

    const turn = host.port.beginTurn({ review });
    const staged = await execute(change);
    expect(staged, JSON.stringify(staged)).toMatchObject({
      status: 'previewed',
      requiredApprovals: [],
    });
    expect(await turn.finish('completed', signal)).toMatchObject({
      status: 'committed',
    });
    const { document } = await readWorkspaceSnapshot(root);
    expect(document.assumptions).toContainEqual(
      expect.objectContaining({
        id: selected.id,
        status: 'user_overridden',
        currentChoice: review.choice,
      }),
    );
    const flow = document.stories.find(
      ({ title }) => title === 'At the deadline',
    )!;
    const request = document.entities.find(
      ({ label }) => label === 'Monthly settlement',
    );
    expect(flow.steps.find(({ id }) => id === 'monthly')).toMatchObject({
      workObjectRef: request?.id,
      basedOn: ['signed', 'received'],
    });
    expect(flow.steps.at(-1)).toMatchObject({
      id: 'month-paid',
      basedOn: ['monthly'],
    });
    const projection = projectAcceptanceTests(document, undefined, flow.id);
    expect(projection.partialStories).toEqual([]);
    expect(
      projection.flows.find(({ id }) => id === flow.id)?.steps.at(-1),
    ).toMatchObject({ status: 201 });
  } finally {
    host.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('allows a clock-only sample change that proves the corrected clock-based deadline', async () => {
  const { host, root, base, execute, selected } = await reviewFixture('clock');
  try {
    const { revision } = await base();
    const turn = host.port.beginTurn({
      review: {
        revision,
        assumptionId: selected.id,
        choice: '把 24 小时改为 48 小时（订单金额 300 元不变）',
      },
    });
    const staged = await execute(
      `${lookup}\nChangeStep(boundary,{asOf:"${at48}"})\nChangeRule(rule,LessOrEqual(Clock(),request.startedAt + Hours(48)))`,
    );
    expect(staged, JSON.stringify(staged)).toMatchObject({
      status: 'previewed',
      requiredApprovals: [],
    });
    expect(
      await turn.finish('completed', new AbortController().signal),
    ).toMatchObject({ status: 'committed' });
    const { document } = await readWorkspaceSnapshot(root);
    const flow = document.stories.find(
      ({ title }) => title === 'At the deadline',
    )!;
    expect(flow.steps.at(-1)).toMatchObject({
      asOf: at48,
      values: { received_at: at24 },
    });
    expect(document.assumptions).toContainEqual(
      expect.objectContaining({ id: selected.id, status: 'user_overridden' }),
    );
  } finally {
    host.close();
    await rm(root, { recursive: true, force: true });
  }
});
