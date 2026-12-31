import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  indexStoryReview,
  projectDisputeEvidenceChain,
} from '@evidence/model-core';
import { storyExecutionIndex } from '@evidence/model-core/testing';
import {
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  type ModelingWorkbenchAction,
  type ModelingWorkbenchEvent,
  type ModelingWorkbenchReview,
  type ModelingWorkbenchSelection,
} from '@evidence/protocol/modeling';
import {
  createEmptyDomainModel,
  type DomainModelDocument,
} from '@evidence/schema';
import { assert, expect, it, onTestFinished } from 'vitest';
import { openEditor } from '../editor.js';
import { checkModel } from '../queries.js';
import { createWorkspace, readWorkspaceSnapshot } from '../workspaces.js';
import { openModelingWorkbench } from './workbench.js';

const originalTitle = '到店送修';
const courierTitle = '快递寄修';
const monthlyChoice = '签年度维修协议，按月出账，不再逐单报价付款';
const claim = '快递寄修的维修费用没有客户签收确认，不能据此核对月账单';
const signedNumber = 'TEST-SIGN-1107';
const courierAmount = { currency: 'CNY', minorUnits: 85000 };

function repairExample(title: string, intake: string, cents: number) {
  return `const repair = Story("${title}",{context:c,provenance:"simulation"})
const agreement = Create(repair,contract,{id:"agreement",actor:client,target:shop,activity:"签约",asOf:"2026-01-01T09:00:00Z",values:{terms:"${title === originalTitle ? '逐单报价付款' : monthlyChoice}"}})
const job = Create(repair,order,{id:"job",actor:client,target:shop,activity:"送修",asOf:"2026-11-05T09:00:00Z",basedOn:[agreement],values:{channel:"${intake}",expiredAt:"2026-11-12T09:00:00Z"}})
const fee = Create(repair,feeNote,{id:"fee",actor:shop,target:client,activity:"报完工费用",asOf:"2026-11-06T09:00:00Z",basedOn:[job],values:{amount:CNY(${cents})}})`;
}

const firstDraft = `const domain = Context("设备维修业务",{kind:"domain"})
const c = Context("维修",{kind:"contract"})
const client = Role(c,"客户",{kind:"party"})
const shop = Role(c,"维修方",{kind:"party"})
Assign(Party("星河工厂",{domain:domain}),client)
Assign(Party("远山维修",{domain:domain}),shop)
const contract = Contract(c,"单次维修协议",{buyer:client,seller:shop,subject:Product("待修设备",{domain:domain}),terms:Text()})
const order = Request(contract,"维修工单",{issuer:client,debtor:shop,channel:Text()})
const feeNote = Confirmation(order,"完工费用单",{issuer:shop,amount:MoneyType("CNY")})
const quote = Request(contract,"单次维修报价",{issuer:shop,debtor:client,basedOn:feeNote,amount:MoneyType("CNY")})
const payment = Confirmation(quote,"逐单付款回执",{issuer:client})
${repairExample(originalTitle, '门店', 48000)}
const price = Create(repair,quote,{id:"quote",actor:shop,target:client,activity:"逐单报价",asOf:"2026-11-06T10:00:00Z",basedOn:[agreement,fee],values:{amount:CNY(48000),expiredAt:"2026-11-12T09:00:00Z"}})
Create(repair,payment,{id:"paid",actor:client,target:shop,activity:"逐单付款",asOf:"2026-11-07T09:00:00Z",basedOn:[price]})
Assume(repair,{impact:"high",category:"pricing_and_derivation",summary:"维修费用结算周期",rationale:"尚无明确的结算安排",currentChoice:"逐单报价付款",alternatives:[{id:"monthly",label:"${monthlyChoice}",businessEffect:"月末汇总维修费用"}]})
Assume(job,{impact:"high",category:"evidence_sufficiency",summary:"送修时的交接凭证",rationale:"尚未核实入店登记要求",currentChoice:"工单作为交接凭证",alternatives:[{id:"handoff",label:"另外签署交接单",businessEffect:"交接须有独立签字"}]})
Dispute(fee,{title:"到店维修费用核对",challengerRole:"客户",claim:"需要核对到店费用",field:"amount",evidence:[{step:fee,evidenceLabel:"完工费用单",field:"amount",explanation:"原例报出的完工费用"}],verdict:"示例待复核"})`;

const lookup = `const c = FindContext("维修")
const client = FindRole(c,"客户")
const shop = FindRole(c,"维修方")
const feeNote = FindEvidence(c,"完工费用单")`;
const billStep = `Create(repair,bill,{id:"bill",actor:shop,target:client,activity:"出月账单",asOf:"2026-11-30T09:00:00Z",basedOn:[agreement,fee],values:{month:"2026-11",expiredAt:"2026-12-15T09:00:00Z"}})`;
const correction = `${lookup}
const contract = FindEvidence(c,"单次维修协议")
const repair = FindStory("${originalTitle}")
const agreement = Step(repair,"agreement")
const fee = Step(repair,"fee")
Change(contract,{label:"年度维修协议"})
ChangeStep(agreement,{values:{terms:"${monthlyChoice}"}})
RemoveStep(Step(repair,"paid"))
RemoveStep(Step(repair,"quote"))
const bill = Request(contract,"维修月账单",{issuer:shop,debtor:client,basedOn:feeNote,month:Text(),total:MoneyType("CNY")})
Derive(bill.total,feeNote.amount)
${billStep}`;

const courierExample = `${lookup}
const contract = FindEvidence(c,"年度维修协议")
const order = FindEvidence(c,"维修工单")
const bill = FindEvidence(c,"维修月账单")
${repairExample(courierTitle, '快递', courierAmount.minorUnits)}
${billStep}
Variation(FindStory("${originalTitle}"),repair,{})`;

const signedConfirmation = `${lookup}
const repair = FindStory("${courierTitle}")
const signed = Confirmation(feeNote,"客户签收确认",{issuer:client,number:Text(),amount:MoneyType("CNY")})
Require("签收金额与维修费用一致",{kind:"precondition",event:"before_emit",subject:signed},Equal(signed.amount,feeNote.amount))
Create(repair,signed,{id:"signed",actor:client,target:shop,activity:"确认维修费用",asOf:"2026-11-30T10:00:00Z",basedOn:[Step(repair,"fee")],values:{number:"${signedNumber}",amount:CNY(${courierAmount.minorUnits})}})`;

function feeDispute(supplement = false) {
  const evidence = [
    '{step:fee,evidenceLabel:"完工费用单",field:"amount",explanation:"维修方在快递寄修演练中申报的费用"}',
    ...(supplement
      ? [
          '{step:Step(repair,"signed"),evidenceLabel:"客户签收确认",field:"amount",explanation:"客户签收确认中的费用"}',
          '{step:Step(repair,"bill"),evidenceLabel:"维修月账单",field:"total",explanation:"由完工费用生成的月账单金额"}',
        ]
      : []),
  ];
  const verdict = supplement
    ? '本演练的签收金额与维修月账单一致；不代表真实付款。'
    : '报价样本不是客户确认，需要补充签收。';
  return `const repair = FindStory("${courierTitle}")
const fee = Step(repair,"fee")
Dispute(fee,{title:"快递寄修费用核对",challengerRole:"客户",claim:"${claim}",field:"amount",evidence:[${evidence.join(',')}],verdict:"${verdict}"})`;
}

function story(document: DomainModelDocument, title: string) {
  const item = storyExecutionIndex(document).issueStories.find(
    (candidate) => candidate.title === title,
  );
  assert.isDefined(item, title);
  return item;
}

it('corrects, extends and reconciles repair billing across one persisted workbench journey', async () => {
  const root = await mkdtemp(join(tmpdir(), 'evidence-repair-journey-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await createWorkspace(root, createEmptyDomainModel(), {
    githubWorkflows: false,
  });
  const editor = await openEditor(root);
  onTestFinished(() => editor.close(true));
  const disk = () => readWorkspaceSnapshot(root);

  async function run(
    action: ModelingWorkbenchAction,
    selection?: ModelingWorkbenchSelection,
    program?: string,
    approve = false,
  ) {
    const taskId = randomUUID();
    const turnId = randomUUID();
    const events: ModelingWorkbenchEvent[] = [];
    const operationId = randomUUID();
    const task = await openModelingWorkbench(editor, {
      taskId,
      selection,
      authorize: () => ({
        task: taskId,
        client: 'desktop',
        subject: 'owner',
        mode: 'W',
        contexts: 'all',
        createContexts: true,
        approver: 'owner',
        expires: Number.MAX_SAFE_INTEGER,
      }),
      notify: (event) => events.push(event),
      ...(program && {
        prompt: ({ port }) => ({
          async run({ text, signal }) {
            const state = ModelingGetStateResponseSchema.parse(
              await port.call('get_state', {}, signal),
            );
            if (state.status !== 'ok') throw Error(JSON.stringify(state));
            const result = ModelingExecuteResponseSchema.parse(
              await port.call(
                'execute',
                {
                  base: state.base,
                  operationId,
                  description: text,
                  program,
                  intent: 'apply',
                  requireRehearsal: true,
                },
                signal,
              ),
            );
            if (result.status === 'needs_approval')
              return { status: 'blocked', blocked: 'approval' };
            return result.status === 'previewed'
              ? { status: 'completed' }
              : {
                  status: 'blocked',
                  blocked: 'invalid',
                  code: JSON.stringify(result),
                };
          },
        }),
      }),
    });
    try {
      const before = editor.state();
      await task.run(turnId, action, { trustedUserInput: true });
      if (approve) {
        const request = events.findLast(
          (event) => event.kind === 'task.blocked' && event.proposal,
        );
        if (request?.kind !== 'task.blocked' || !request.proposal)
          throw Error(JSON.stringify(events));
        expect(editor.state().persistedRevision).toBe(before.persistedRevision);
        expect((await disk()).sourceDigest).toBe(before.sourceDigest);
        await task.decide({ ...request.proposal, approved: true });
      }
      if (action.kind === 'replay') {
        expect(
          events.find((event) => event.kind === 'rehearsal.finished'),
          JSON.stringify(events),
        ).toMatchObject({
          mode: 'replay',
          passed: true,
          provenance: 'simulation',
          gaps: [],
        });
        expect(events.at(-1)).toMatchObject({
          kind: 'task.finished',
          verified: true,
          saved: false,
        });
        return;
      }
      const blocked = events.findLast((event) => event.kind === 'task.blocked');
      expect(events.at(-1), JSON.stringify(blocked)).toMatchObject({
        kind: 'task.finished',
        status: 'completed',
        saved: true,
      });
      const commits = events.filter(
        (event) => event.kind === 'model.committed',
      );
      expect(commits).toHaveLength(1);
      const [commit] = commits;
      assert.isDefined(commit);
      expect(commit.base.revision).toBe(before.persistedRevision + 1);
      expect(editor.snapshot().checkpoints.at(-1)?.turnId).toBe(
        commit.checkpoint.id,
      );
      expect(
        await task.port.call('inspect', {
          view: 'operation',
          ref: { kind: 'operation', id: commit.operationId },
        }),
      ).toMatchObject({
        data: {
          receipt: {
            status: 'committed',
            base: commit.base,
            checkpoint: commit.checkpoint,
          },
        },
      });
    } finally {
      await task.close();
    }
  }

  const review = (
    selection: ModelingWorkbenchSelection,
    target: ModelingWorkbenchReview['target'],
    text: string,
    program: string,
    approve?: boolean,
  ) =>
    run(
      {
        kind: 'prompt',
        text,
        review: { revision: editor.state().persistedRevision, target },
      },
      selection,
      program,
      approve,
    );
  const decide = async (
    operator: string,
    input: Record<string, string | { id: string; action: string }[]>,
  ) => {
    const { sessionId, revision } = editor.state();
    editor.edit({
      method: 'model.apply',
      params: {
        sessionId,
        expectedRevision: revision,
        operationId: randomUUID(),
        operator,
        input,
      },
    });
    await editor.flush();
  };

  await run({ kind: 'eml', program: firstDraft, intent: 'apply' });
  const initial = (await disk()).document;
  const originalId = story(initial, originalTitle).id;
  const [settlement, handoff] = initial.assumptions ?? [];
  const [firstDispute] = initial.disputes ?? [];
  assert.isDefined(settlement);
  assert.isDefined(handoff);
  assert.isDefined(firstDispute);
  expect([settlement.status, handoff.status, firstDispute.status]).toEqual([
    'ai_assumed',
    'ai_assumed',
    'pending_review',
  ]);
  expect(story(initial, originalTitle).steps.map(({ id }) => id)).toEqual([
    'agreement',
    'job',
    'fee',
    'quote',
    'paid',
  ]);

  const originalSelection = { flowId: originalId };
  await review(
    originalSelection,
    { kind: 'assumption', id: settlement.id, choice: monthlyChoice },
    monthlyChoice,
    correction,
    true,
  );
  const corrected = (await disk()).document;
  const original = story(corrected, originalTitle);
  expect(original).toMatchObject({ id: originalId, provenance: 'simulation' });
  expect(original.steps.map(({ id }) => id)).toEqual([
    'agreement',
    'job',
    'fee',
    'bill',
  ]);
  expect(original.steps[0]?.values).toMatchObject({ terms: monthlyChoice });
  expect(corrected.assumptions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: settlement.id,
        status: 'user_overridden',
        currentChoice: monthlyChoice,
      }),
      handoff,
    ]),
  );
  expect(checkModel(corrected)).toMatchObject({ valid: true });
  expect(checkModel(corrected, undefined, true)).toMatchObject({
    valid: false,
    pendingAssumptions: [{ id: handoff.id, impact: 'high' }],
  });

  await review(
    originalSelection,
    { kind: 'variation' },
    '增加独立的快递寄修演练，不改到店例子。',
    courierExample,
  );
  const withCourier = (await disk()).document;
  const courier = story(withCourier, courierTitle);
  expect(story(withCourier, originalTitle)).toEqual(original);
  expect(courier).toMatchObject({
    provenance: 'simulation',
    tags: [`variation:${originalId}`],
  });
  expect(courier.prerequisites ?? []).toEqual([]);
  expect(courier.steps.find(({ id }) => id === 'job')?.values).toMatchObject({
    channel: '快递',
  });
  const feeStep = courier.steps.find(({ id }) => id === 'fee');
  assert.isDefined(feeStep);
  const courierSelection = { flowId: courier.id };
  const feeSelection = {
    ...courierSelection,
    stepRef: `${courier.id}#${feeStep.id}`,
  };
  await review(
    feeSelection,
    {
      kind: 'field',
      entityId: feeStep.workObjectRef,
      fieldName: 'amount',
      challenge: true,
    },
    claim,
    feeDispute(),
  );
  const challenged = (await disk()).document;
  const dispute = challenged.disputes?.find((item) => item.claim === claim);
  assert.isDefined(dispute);
  expect(dispute).toMatchObject({
    status: 'pending_review',
    fieldTarget: {
      targetStepRef: { storyId: courier.id, stepId: 'fee' },
      fieldName: 'amount',
    },
    evidenceChain: [
      { stepRef: { storyId: courier.id, stepId: 'fee' }, proofField: 'amount' },
    ],
  });
  expect(story(challenged, courierTitle)).toEqual(courier);
  expect(
    challenged.entities.some(({ label }) => label === '客户签收确认'),
  ).toBe(false);

  await decide('review_dispute', { id: dispute.id, status: 'gap_reported' });
  await run(
    {
      kind: 'prompt',
      text: `客户提供签收确认 ${signedNumber}，确认维修费用 850 元。请补入快递寄修演练，不登记付款。`,
    },
    courierSelection,
    signedConfirmation,
    true,
  );
  expect(
    (await disk()).document.disputes?.find(({ id }) => id === dispute.id)
      ?.status,
  ).toBe('gap_reported');
  await review(
    feeSelection,
    { kind: 'dispute', id: dispute.id, supplement: true },
    `用已提供的签收确认 ${signedNumber} 核对维修月账单。`,
    feeDispute(true),
  );
  const supplemented = (await disk()).document;
  const updated = supplemented.disputes?.find(({ id }) => id === dispute.id);
  assert.isDefined(updated);
  expect(supplemented.disputes).toEqual([firstDispute, updated]);
  expect(updated).toMatchObject({
    status: 'pending_review',
    fieldTarget: dispute.fieldTarget,
    claim,
  });
  expect(updated.evidenceChain[0]).toEqual(dispute.evidenceChain[0]);
  expect(
    projectDisputeEvidenceChain(indexStoryReview(supplemented), updated),
  ).toMatchObject(
    [
      ['fee', 'amount'],
      ['signed', 'amount'],
      ['bill', 'total'],
    ].map(([stepId, proofField]) => ({
      stepRef: { storyId: courier.id, stepId },
      proofField,
      status: 'supported',
      provenance: 'simulation',
      value: courierAmount,
    })),
  );
  await decide('review_dispute', { id: dispute.id, status: 'accepted' });
  await decide('resolve_assumptions', {
    resolutions: [{ id: handoff.id, action: 'confirm' }],
  });

  const final = (await disk()).document;
  expect(final.disputes?.map(({ id, status }) => ({ id, status }))).toEqual([
    { id: firstDispute.id, status: 'pending_review' },
    { id: dispute.id, status: 'accepted' },
  ]);
  expect(final.assumptions).toMatchObject([
    {
      id: settlement.id,
      status: 'user_overridden',
      currentChoice: monthlyChoice,
    },
    {
      id: handoff.id,
      status: 'user_confirmed',
      currentChoice: handoff.currentChoice,
    },
  ]);
  expect(checkModel(final, undefined, true)).toMatchObject({
    valid: true,
    pendingAssumptions: [],
  });
  expect(story(final, originalTitle)).toEqual(original);
  expect(story(final, courierTitle).steps.map(({ id }) => id)).toEqual([
    'agreement',
    'job',
    'fee',
    'bill',
    'signed',
  ]);
  expect(story(final, courierTitle).steps.at(-1)?.values).toMatchObject({
    number: signedNumber,
    amount: courierAmount,
  });
  for (const selection of [originalSelection, courierSelection])
    await run({ kind: 'replay', wholeFlow: true }, selection);
});
