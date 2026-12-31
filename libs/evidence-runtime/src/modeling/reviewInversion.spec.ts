import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { storyCompositions } from '@evidence/model-core';
import {
  storyExecutionIndex,
  storySources,
} from '@evidence/model-core/testing';
import { isRecord } from '@evidence/schema';
import {
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  ModelingRehearseResponseSchema,
  type ModelingExecuteResponse,
  type ModelingWorkbenchEvent,
  type ModelingWorkbenchReview,
} from '@evidence/protocol/modeling';
import { afterEach, expect, it } from 'vitest';
import { openEditor } from '../editor.js';
import {
  createWorkspace,
  readWorkspaceSnapshot,
  workspaceFingerprint,
} from '../workspaces.js';
import { openModelingWorkbench } from './workbench.js';

const baseline = 'subscribe-core';
const receiptTitle = '云桥代付回执';
const journeyTitle = '云桥代付订阅';
const providerStoryTitle = '云桥支付划付';
const variant = {
  kind: 'variation',
  variationKind: 'roleify_and_invert_dependency',
} as const;
const providerProgram = `const domain = FindContext("支付服务商")
const context = Context("云桥代付协议",{kind:"contract"})
const principal = Role(context,"代付委托方",{kind:"party"})
const agent = Role(context,"代付服务方",{kind:"party"})
Assign(FindParty("用户"),principal)
Assign(Party("云桥支付",{domain:domain}),agent)
const mandate = Contract(context,"云桥代付委托",{buyer:principal,seller:agent,subject:FindProduct("专栏")})
const instruction = Request(mandate,"云桥代付指令",{issuer:principal,debtor:agent,billId:Id()})
Deadline(instruction,{after:instruction.startedAt,within:Hours(24)})
const receipt = Confirmation(instruction,"${receiptTitle}",{issuer:agent,id:Id(),billId:Id(),paidMinor:Integer()})
const receiving = FindContext("内容订阅协议")
InvertDependency(FindEvidence(receiving,"订阅款到账确认"),receipt,{mode:"reuse",role:FindRole(receiving,"订阅到账依据")})
const example = Story("${providerStoryTitle}",{context:context,provenance:"simulation"})
const signed = Create(example,mandate,{id:"sign",actor:principal,target:agent,activity:"签署",asOf:"2026-08-10T09:10:00Z"})
const instructed = Create(example,instruction,{id:"instruct",actor:principal,target:agent,activity:"发代付指令",asOf:"2026-08-10T09:15:00Z",basedOn:[signed],values:{billId:"author-onboarding-and-royalty-bill-1"}})
const transferred = Create(example,receipt,{id:"transfer",actor:agent,target:principal,activity:"签发代付回执",asOf:"2026-08-10T10:00:00Z",basedOn:[instructed],values:{id:"cloudbridge-transfer-sample",billId:"author-onboarding-and-royalty-bill-1",paidMinor:3900}})
const original = FindStory("订阅、确认到账与开通")
const assembly = Story("${journeyTitle}",{rootStory:original})
Use(assembly,example,{slot:Step(original,"payment-proof-slot"),through:transferred})
Variation(original,example,{kind:"${variant.variationKind}",assembly:assembly})`;

const extractDirectReceipt = `const receiving = FindContext("内容订阅协议")
const provider = FindContext("第三方代付协议")
InvertDependency(FindEvidence(receiving,"订阅款到账确认"),FindEvidence(provider,"代付支付凭证"),{mode:"reuse",role:FindRole(receiving,"订阅到账依据")})`;
const directReceiptRef = 'relation.subscription-direct-transfer';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function runReview(
  target: ModelingWorkbenchReview['target'],
  { stepId = 'paid-1', extractDirect = false } = {},
) {
  const { document } = await readWorkspaceSnapshot(
    resolve(
      import.meta.dirname,
      '../../../evidence-model-core/tests/fixtures/regression/column-subscription',
    ),
  );
  if (extractDirect) {
    // Start with an old direct reference alongside the adopted receipt slot.
    const receive = document.relationships.find(
      ({ id }) =>
        id === 'relation.confirmation.subscription-payment-role.payment-proof',
    );
    const proof = document.entities.find(
      ({ key }) => key === 'confirmation.transfer',
    );
    if (!receive || !proof) throw Error('Missing subscription receipt');
    document.relationships.push({
      ...receive,
      id: directReceiptRef,
      targetRef: proof.id,
    });
  }
  const root = await mkdtemp(join(tmpdir(), 'evidence-reviewed-inversion-'));
  cleanups.push(() => rm(root, { force: true, recursive: true }));
  await createWorkspace(root, document, { githubWorkflows: false });
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const before = editor.snapshot();
  const originalDigest = await workspaceFingerprint(root);
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const operationId = randomUUID();
  let response: ModelingExecuteResponse | undefined;
  const workbench = await openModelingWorkbench(editor, {
    taskId,
    selection: {
      flowId: extractDirect ? 'journey-subscribe-prepaid' : baseline,
      stepRef: `${baseline}#${stepId}`,
    },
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
    prompt: ({ port }) => ({
      async run({ signal }) {
        const state = ModelingGetStateResponseSchema.parse(
          await port.call('get_state', {}),
        );
        if (state.status !== 'ok') throw Error(JSON.stringify(state));
        response = ModelingExecuteResponseSchema.parse(
          await port.call(
            'execute',
            {
              base: state.base,
              operationId,
              description: extractDirect
                ? '统一既有代付回执的接收方式'
                : '接入云桥支付回执作为订阅到账依据',
              intent: 'apply',
              program: extractDirect ? extractDirectReceipt : providerProgram,
            },
            signal,
          ),
        );
        return response.status === 'needs_approval'
          ? { status: 'blocked', blocked: 'approval' }
          : { status: 'completed', answer: '云桥支付回执演练' };
      },
    }),
  });
  cleanups.push(() => workbench.close());
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: extractDirect
        ? '统一到账依据，保留既有的两条付款旅程。'
        : target.kind === 'variation'
          ? '保留原到账方式，新增云桥代付回执作为订阅到账依据。'
          : '请核对云桥代付回执能否作为订阅到账依据。',
      review: { revision: before.revision, target },
    },
    { trustedUserInput: true },
  );
  return { before, editor, events, originalDigest, response, root, workbench };
}

it('publishes a new cross-contract receipt on the existing socket only after one business approval and undoes it in one checkpoint', async () => {
  // The selected receiving story is a fragment; the original prepaid journey
  // already binds its socket and replays without this proposed provider.
  const { before, editor, events, originalDigest, response, root, workbench } =
    await runReview(variant);
  expect(response).toMatchObject({
    status: 'needs_approval',
    committed: false,
  });
  if (response?.status !== 'needs_approval') throw Error('Missing proposal');
  const { operationId } = response;
  const checked = events.find(({ kind }) => kind === 'draft.checked');
  if (checked?.kind !== 'draft.checked') throw Error('Missing draft check');
  expect(checked).toMatchObject({
    operationId,
    requiredApprovals: [
      { ref: { kind: 'relationship', id: expect.any(String) } },
    ],
    rehearsals: expect.arrayContaining([
      expect.objectContaining({
        title: '预付账户订阅',
        kind: 'journey',
        passed: true,
      }),
      expect.objectContaining({
        title: '第三方代付订阅',
        kind: 'journey',
        passed: true,
      }),
      expect.objectContaining({
        title: '作者违约与读者退款',
        kind: 'journey',
        passed: true,
      }),
      expect.objectContaining({
        title: '订阅收入与月度稿酬结算',
        kind: 'journey',
        passed: true,
      }),
      expect.objectContaining({
        title: providerStoryTitle,
        kind: 'story',
        passed: true,
      }),
      expect.objectContaining({
        title: journeyTitle,
        kind: 'journey',
        passed: true,
      }),
    ]),
  });
  const approvals = events.filter(
    (event) => event.kind === 'task.blocked' && event.reason === 'approval',
  );
  expect(approvals).toHaveLength(1);
  const pending = approvals[0];
  if (pending?.kind !== 'task.blocked' || !pending.proposal)
    throw Error('Missing receipt approval');
  expect(events.at(-1)).toMatchObject({ kind: 'task.finished', saved: false });
  expect(events.some(({ kind }) => kind === 'model.committed')).toBe(false);
  expect(editor.snapshot().revision).toBe(before.revision);
  expect(editor.snapshot().checkpoints).toEqual(before.checkpoints);
  expect(await workspaceFingerprint(root)).toBe(originalDigest);

  await workbench.decide({ ...pending.proposal, approved: true });
  const commits = events.filter(({ kind }) => kind === 'model.committed');
  expect(commits).toHaveLength(1);
  const [commit] = commits;
  if (commit?.kind !== 'model.committed')
    throw Error('Missing publication receipt');
  expect(commit).toMatchObject({
    operationId,
    base: { revision: before.revision + 1 },
    checkpoint: { kind: 'checkpoint' },
  });
  const replayChecks = commit.checks.filter(
    ({ code }) => code === 'rehearsal.replay',
  );
  expect(replayChecks.filter(({ passed }) => !passed)).toEqual([]);
  // The named journeys verified above and the provider story must also replay after saving.
  expect(replayChecks.length).toBeGreaterThanOrEqual(6);
  expect(events.at(-1)).toMatchObject({ kind: 'task.finished', saved: true });
  expect(editor.snapshot().checkpoints.map(({ turnId }) => turnId)).toEqual([
    commit.checkpoint.id,
  ]);

  const { document: saved } = await readWorkspaceSnapshot(root);
  const socket = before.document.entities.find(
    ({ key }) => key === 'role.payment-proof',
  );
  const posting = before.document.entities.find(
    ({ key }) => key === 'confirmation.subscription-payment',
  );
  const receipt = saved.entities.find(({ label }) => label === receiptTitle);
  if (
    !socket ||
    posting?.category !== 'evidence' ||
    receipt?.category !== 'evidence'
  )
    throw Error('Missing socket or fulfillment confirmations');
  expect(receipt.kind).toBe('fulfillment_confirmation');
  expect(receipt.contextRef).not.toBe(posting.contextRef);
  expect(checked.diff).toContainEqual(
    expect.objectContaining({
      ref: checked.requiredApprovals[0]?.ref,
      kind: 'added',
      after: expect.objectContaining({
        kind: 'plays_role',
        sourceRef: receipt.id,
        targetRef: socket.id,
      }),
    }),
  );
  expect(saved.relationships).toEqual(
    expect.arrayContaining([
      ...before.document.relationships,
      expect.objectContaining({
        kind: 'plays_role',
        sourceRef: receipt.id,
        targetRef: socket.id,
      }),
    ]),
  );
  // Disk ordering can change the execution index, not the authored originals.
  const originals = storySources(before.document);
  const published = storySources(saved);
  expect(published.fulfillmentStories).toEqual(
    expect.arrayContaining(originals.fulfillmentStories),
  );
  expect(published.businessStories).toEqual(
    expect.arrayContaining(originals.businessStories),
  );
  expect(published.domainStories).toEqual(originals.domainStories);
  expect(saved.rules).toEqual(expect.arrayContaining(before.document.rules));
  expect(saved.entities).toContainEqual(posting);
  const journey = storyCompositions(saved).find(
    ({ title }) => title === journeyTitle,
  );
  const proofStory = storyExecutionIndex(saved).issueStories.find(
    ({ id }) => id === journey?.roleBindings[0]?.providerStoryId,
  );
  expect(journey).toMatchObject({
    rootStoryId: baseline,
    roleBindings: [
      {
        slotStepRef: `${baseline}#payment-proof-slot`,
        returnStepId: 'transfer',
      },
    ],
  });
  expect(
    proofStory?.steps.find(({ id }) => id === 'transfer')?.workObjectRef,
  ).toBe(receipt.id);

  for (const title of ['预付账户订阅', '第三方代付订阅', journeyTitle]) {
    const search = ModelingInspectResponseSchema.parse(
      await workbench.port.call('inspect', { view: 'search', query: title }),
    );
    if (search.status !== 'ok' || search.data.view !== 'search')
      throw Error(`Cannot find journey ${title}`);
    const item = search.data.items.find(
      (result) => result.title === title && result.ref.kind === 'journey',
    );
    if (!item) throw Error(`Missing journey ${title}`);
    const replay = ModelingRehearseResponseSchema.parse(
      await workbench.port.call('rehearse', {
        base: commit.base,
        mode: 'replay',
        ref: item.ref,
      }),
    );
    expect(replay, title).toMatchObject({
      status: 'ok',
      passed: true,
      gaps: [],
    });
    if (replay.status !== 'ok') throw Error(`Cannot replay ${title}`);
    // A mixed assembly includes the domain prerequisite and returns complete
    // operation results. Compare the same issued and received fields in both.
    const fields = replay.sources.flatMap((source) =>
      source.field === 'result' && isRecord(source.value)
        ? Object.entries(source.value).map(([name, value]) => ({
            ref: source.ref,
            field: `values.${name}`,
            value,
          }))
        : [source],
    );
    const postingReceipt = fields.find(
      ({ field }) => field === 'values.receipt_id',
    );
    if (!postingReceipt) throw Error(`Missing posted receipt in ${title}`);
    const issuedReceipt = fields.find(
      ({ field, value }) =>
        field === 'values.id' && value === postingReceipt.value,
    );
    if (!issuedReceipt) throw Error(`Missing issuing receipt in ${title}`);
    expect(issuedReceipt.ref).not.toEqual(postingReceipt.ref);
    expect(fields, title).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: postingReceipt.ref,
          field: 'values.paid_minor',
          value: 3900,
        }),
        expect.objectContaining({
          ref: issuedReceipt.ref,
          field: 'values.bill_id',
          value: 'author-onboarding-and-royalty-bill-1',
        }),
        expect.objectContaining({
          ref: issuedReceipt.ref,
          field: 'values.paid_minor',
          value: 3900,
        }),
      ]),
    );
  }

  await workbench.run(randomUUID(), {
    kind: 'undo',
    base: commit.base,
    checkpoint: { kind: 'checkpoint', id: commit.checkpoint.id },
  });
  expect(events.at(-1)).toMatchObject({ kind: 'task.finished', saved: true });
  expect(editor.snapshot().document).toEqual(before.document);
  expect(await workspaceFingerprint(root)).toBe(originalDigest);
}, 15000);

it('reuses the actual provider when the selected comparison row aligns the two receiving confirmations', async () => {
  const { before, editor, events, response, root, workbench } = await runReview(
    {
      kind: 'comparison',
      variationKind: variant.variationKind,
      comparisonFlowId: 'journey-subscribe-third-party',
      comparisonStepRef: `${baseline}#paid-1`,
    },
    { extractDirect: true },
  );
  expect(response).toMatchObject({
    status: 'needs_approval',
    committed: false,
  });
  const blocked = events.find((event) => event.kind === 'task.blocked');
  if (blocked?.kind !== 'task.blocked' || !blocked.proposal)
    throw Error('Missing extraction approval');
  await workbench.decide({ ...blocked.proposal, approved: true });
  expect(events.at(-1)).toMatchObject({ kind: 'task.finished', saved: true });
  expect(editor.snapshot().revision).toBe(before.revision + 1);
  expect(editor.snapshot().checkpoints).toHaveLength(1);
  const { document } = await readWorkspaceSnapshot(root);
  expect(storyExecutionIndex(document).businessStories).toEqual(
    storyExecutionIndex(before.document).businessStories,
  );
  expect(document.relationships).toEqual(
    before.document.relationships.filter(({ id }) => id !== directReceiptRef),
  );
});

it.each([
  {
    label: 'ordinary comparison',
    stepId: 'paid-1',
    target: {
      kind: 'comparison',
      comparisonFlowId: 'journey-subscribe-prepaid',
    },
    reason: 'review.discussion_only',
  },
  {
    label:
      'inversion review of the bill rather than the receiving confirmation',
    stepId: 'bill-1',
    target: variant,
    reason: 'review.evolution_scope',
  },
] as const)(
  'does not publish the same receipt extension during $label',
  async ({ target, stepId, reason }) => {
    const { before, editor, events, originalDigest, response, root } =
      await runReview(target, { stepId });
    expect(response).toMatchObject({
      status: 'denied',
      committed: false,
      reason,
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'task.blocked',
        reason: 'denied',
        code: reason,
      }),
    );
    expect(
      events.some(
        (event) =>
          event.kind === 'model.committed' ||
          (event.kind === 'task.blocked' && event.reason === 'approval'),
      ),
    ).toBe(false);
    expect(editor.snapshot().revision).toBe(before.revision);
    expect(editor.snapshot().checkpoints).toEqual(before.checkpoints);
    expect(await workspaceFingerprint(root)).toBe(originalDigest);
  },
);
