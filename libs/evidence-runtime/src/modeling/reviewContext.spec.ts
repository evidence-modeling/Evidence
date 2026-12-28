import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDomainGraph, inspectModelHealth } from '@evidence/model-core';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import {
  MODELING_WORKBENCH_VERSION,
  ModelingGetStateResponseSchema,
  ModelingWorkbenchEventSchema,
  type ModelingRef,
  type ModelingWorkbenchAction,
  type ModelingWorkbenchEvent,
} from '@evidence/protocol/modeling';
import { parseRequest, parseResult, type Method } from '@evidence/protocol';
import type { Assumption, DomainModelDocument } from '@evidence/schema';
import { afterEach, expect, it } from 'vitest';
import { openEditor } from '../editor.js';
import { createRuntimeHost } from '../host.js';
import { createWorkspace } from '../workspaces.js';
import { createModelingTask } from './agent.js';
import { resolveReviewContext } from './reviewContext.js';
import {
  openModelingWorkbench,
  type WorkbenchPromptFactory,
} from './workbench.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function reviewFixture() {
  const document = createRehearsablePaymentModel();
  const [story] = document.stories;
  const [sign, request] = story!.steps;
  const target = { storyId: story!.id, stepId: sign!.id };
  const item: Assumption = {
    type: 'assumption',
    id: 'contract-rate',
    category: 'pricing_and_derivation',
    status: 'ai_assumed',
    impact: 'high',
    summary: '协议按照固定单价结算',
    rationale: '当前样本没有约定阶梯价格',
    currentChoice: '固定单价',
    alternatives: [
      {
        id: 'tiers',
        label: '阶梯价格',
        businessEffect: '数量超过门槛后改变单价',
      },
    ],
    targetRefs: [{ ...target, ruleIds: ['rule.contract-total'] }],
  };
  document.assumptions = [
    { ...item, id: 'other-rate', summary: '另一个同一步骤的口径' },
    {
      ...item,
      id: 'other-step',
      targetRefs: [{ storyId: story!.id, stepId: request!.id }],
    },
    item,
  ];
  return { document, story: story!, sign: sign!, request: request! };
}

async function persistReview(
  document: DomainModelDocument,
  selection: { flowId: string; stepRef: string },
) {
  const root = await mkdtemp(join(tmpdir(), 'evidence-scoped-review-'));
  cleanups.push(() => rm(root, { force: true, recursive: true }));
  await createWorkspace(root, document, { githubWorkflows: false });
  return { root, selection };
}

async function openReview(
  prompt: WorkbenchPromptFactory,
  approveEach?: boolean,
  document = reviewFixture().document,
  selection = { flowId: 'payment', stepRef: 'payment#sign' },
  mode: 'R' | 'W' = 'W',
) {
  const { root } = await persistReview(document, selection);
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const workbench = await openModelingWorkbench(editor, {
    taskId,
    selection,
    authorize: () => ({
      task: taskId,
      client: 'desktop',
      subject: 'owner',
      mode,
      contexts: 'all',
      createContexts: true,
      approver: 'owner',
      approveEach,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify: (event) => events.push(event),
    prompt,
  });
  cleanups.push(() => workbench.close());
  return { workbench, editor, events };
}

it('rejects stale, misplaced and untrusted review requests before reaching Pi; binds later prompts to the target', async () => {
  let received = 0;
  const { workbench, editor, events } = await openReview(() => ({
    async run() {
      received++;
      return { status: 'completed', answer: '当前口径' };
    },
  }));
  const initial = editor.state().revision;
  const action: ModelingWorkbenchAction & { kind: 'prompt' } = {
    kind: 'prompt',
    text: '这个口径是否合适？',
    review: {
      revision: initial,
      target: { kind: 'assumption', id: 'contract-rate' },
    },
  };
  editor.edit({
    method: 'model.apply',
    params: {
      operationId: randomUUID(),
      sessionId: editor.state().sessionId,
      expectedRevision: initial,
      operator: 'update_model_manifest',
      input: { name: '修订后模型' },
    },
  });
  await editor.flush();
  await workbench.run(randomUUID(), action);
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    code: 'review.revision_stale',
  });
  const revision = editor.state().persistedRevision;
  action.review!.revision = revision;
  await workbench.run(
    randomUUID(),
    {
      ...action,
      review: {
        revision,
        target: { kind: 'assumption', id: 'other-step', choice: '阶梯价格' },
      },
    },
    { trustedUserInput: true },
  );
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    code: 'review.target_stale',
  });
  await workbench.run(randomUUID(), {
    ...action,
    review: {
      revision,
      target: { kind: 'assumption', id: 'contract-rate', choice: '阶梯价格' },
    },
  });
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    code: 'review.choice_not_authorized',
  });
  expect(received).toBe(0);
  await workbench.run(randomUUID(), action);
  await workbench.run(randomUUID(), {
    ...action,
    review: { revision, target: { kind: 'assumption', id: 'other-rate' } },
  });
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    code: 'review.scope_changed',
  });
  await workbench.run(randomUUID(), { kind: 'prompt', text: '让普通聊天接手' });
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    code: 'review.scope_changed',
  });
  expect(received).toBe(1);
});

it('does not let a generic W RPC client grant itself a review decision', async () => {
  const { root, selection } = await persistReview(reviewFixture().document, {
    flowId: 'payment',
    stepRef: 'payment#sign',
  });
  const finished = Promise.withResolvers<void>();
  const events: ModelingWorkbenchEvent[] = [];
  let invoked = false;
  const host = createRuntimeHost(
    ({ params }) => {
      if (params.type !== 'modeling') return;
      const event = ModelingWorkbenchEventSchema.parse(params.data.event);
      events.push(event);
      if (event.kind === 'task.finished') finished.resolve();
    },
    {
      modelingPrompt: () => ({
        async run() {
          invoked = true;
          return { status: 'completed', answer: '这不应执行' };
        },
      }),
    },
  );
  cleanups.push(() => host.shutdown(true));
  const request = async (method: Method, params: Record<string, unknown>) => {
    const parsed = parseRequest(method, params);
    return parseResult(await host.handle(parsed), parsed);
  };
  const { sessionId, revision } = await request('workspace.open', { root });
  await request('modeling.start', {
    version: MODELING_WORKBENCH_VERSION,
    clientId: randomUUID(),
    taskId: randomUUID(),
    turnId: randomUUID(),
    sessionId,
    selection,
    mode: 'W',
    action: {
      kind: 'prompt',
      text: '应用阶梯价格',
      review: {
        revision,
        target: { kind: 'assumption', id: 'contract-rate', choice: '阶梯价格' },
      },
    },
  });
  await finished.promise;
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    reason: 'denied',
    code: 'review.choice_not_authorized',
  });
  expect(events.at(-1)).toMatchObject({ kind: 'task.finished', saved: false });
  expect(invoked).toBe(false);
});

it('provides the selected assumption and its rule to Pi, then strips the submitted choice from discussion', async () => {
  const contexts: unknown[] = [];
  const tools: string[][] = [];
  const { workbench, editor, events } = await openReview(({ port, taskId }) => {
    const task = createModelingTask({
      port,
      taskId,
      pi: {
        async run(turn) {
          contexts.push(turn.input);
          tools.push(turn.tools.map(({ name }) => name));
          expect(turn.instructions).toContain('真正修改受影响的规则');
          return {
            stopReason: 'end_turn',
            text: JSON.stringify({
              answer:
                contexts.length === 1
                  ? '缺少门槛适用范围，无法改动这条规则。'
                  : '本例仍按固定单价结算。',
              citations: [],
              unresolved: [],
            }),
          };
        },
        dispose: async () => undefined,
      },
    });
    return {
      async run(input) {
        const result = await task.run(input);
        if (
          result.status === 'paused' &&
          result.reason === 'review_edit_required'
        )
          return {
            status: 'blocked',
            blocked: 'denied',
            answer: result.answer?.answer,
          };
        if (result.status !== 'completed') throw Error(result.status);
        return { status: 'completed', answer: result.answer.answer };
      },
    };
  });
  const revision = editor.state().revision;
  const target = { kind: 'assumption', id: 'contract-rate' } as const;
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '应用采购量超过十件减免十元这条口径',
      review: {
        revision,
        target: { ...target, choice: '采购量超过十件减免十元' },
      },
    },
    { trustedUserInput: true },
  );
  expect(events.at(-1)).toMatchObject({
    kind: 'task.finished',
    status: 'blocked',
    saved: false,
    answer: '缺少门槛适用范围，无法改动这条规则。',
  });
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '有哪些备选？',
      review: { revision, target },
    },
    { trustedUserInput: true },
  );
  expect(contexts).toHaveLength(2);
  expect(contexts[0]).toMatchObject({
    reviewContext: {
      intent: 'adopt_choice',
      flow: { title: '正常付款' },
      selectedStep: {
        storyTitle: '正常付款',
        stepId: 'sign',
        activity: '签署',
        title: expect.any(String),
        contextTitle: expect.any(String),
      },
      review: {
        id: target.id,
        currentChoice: '固定单价',
        requestedChoice: '采购量超过十件减免十元',
        alternatives: [
          { label: '阶梯价格', businessEffect: '数量超过门槛后改变单价' },
        ],
        rules: expect.arrayContaining([
          expect.objectContaining({
            id: 'rule.contract-total',
            label: '协议总金额派生',
          }),
        ]),
      },
    },
  });
  expect(JSON.stringify(contexts[0])).not.toContain('另一个同一步骤的口径');
  expect(tools[0]).toContain('execute');
  expect(contexts[1]).toMatchObject({
    reviewContext: { intent: 'discussion' },
    state: { mode: 'R' },
  });
  expect(JSON.stringify(contexts[1])).not.toContain('采购量超过十件减免十元');
  expect(tools[1]).not.toContain('execute');
  expect(editor.state().revision).toBe(revision);
});

it('passes the validated choice to host settlement alongside a real scoped rule edit', async () => {
  const { document, story, sign } = reviewFixture();
  const context = document.entities.find(
    ({ id }) => id === story.primaryContextRef,
  )!;
  const contract = document.entities.find(
    ({ id }) => id === sign.workObjectRef,
  )!;
  const { workbench, editor, events } = await openReview(({ port }) => ({
    async run({ signal }) {
      const state = ModelingGetStateResponseSchema.parse(
        await port.call('get_state', {}),
      );
      if (state.status !== 'ok') throw Error(state.status);
      const result = await port.call(
        'execute',
        {
          base: state.base,
          operationId: randomUUID(),
          description: '改为按采购数量直接登记计费分数',
          intent: 'apply',
          program: `const context = FindContext(${JSON.stringify(context.label)})
const contract = FindEvidence(context, ${JSON.stringify(contract.label)})
ChangeRule(FindRule(context, "协议总金额派生"), contract.quantity)`,
        },
        signal,
      );
      expect(result).toMatchObject({ status: 'previewed', committed: false });
      return { status: 'completed', answer: '拟按采购数量直接登记计费分数。' };
    },
  }));
  const before = editor.snapshot();
  const { revision } = before;
  const choice = '按采购数量直接登记计费分数';
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: `应用${choice}`,
      review: {
        revision,
        target: { kind: 'assumption', id: 'contract-rate', choice },
      },
    },
    { trustedUserInput: true },
  );
  const commit = events.find((event) => event.kind === 'model.committed');
  if (!commit)
    throw Error(
      JSON.stringify(events.filter(({ kind }) => kind === 'task.blocked')),
    );
  expect(events.at(-1)).toMatchObject({ kind: 'task.finished', saved: true });
  expect(editor.snapshot()).toMatchObject({
    revision: revision + 1,
    document: {
      rules: expect.arrayContaining([
        expect.objectContaining({
          id: 'rule.contract-total',
          expression: expect.stringMatching(/\.quantity$/),
        }),
      ]),
      assumptions: expect.arrayContaining([
        expect.objectContaining({
          id: 'contract-rate',
          status: 'user_overridden',
          currentChoice: choice,
        }),
        expect.objectContaining({
          id: 'other-rate',
          status: 'ai_assumed',
          currentChoice: '固定单价',
        }),
      ]),
    },
  });
  expect(editor.snapshot().checkpoints).toHaveLength(1);
  await workbench.run(randomUUID(), {
    kind: 'undo',
    base: commit.base,
    checkpoint: { kind: 'checkpoint', id: commit.checkpoint.id },
  });
  expect(events.at(-1)).toMatchObject({ kind: 'task.finished', saved: true });
  expect(editor.snapshot().document).toEqual(before.document);
});

it('keeps a protected scoped edit pending while showing its hypothetical business effect', async () => {
  const example =
    '例如，同一份采购协议增加一件商品时，按固定单价计算的应付款随采购数量增加。';
  const { workbench, editor, events } = await openReview(({ port, taskId }) => {
    const task = createModelingTask({
      port,
      taskId,
      pi: {
        async run(turn) {
          const state = ModelingGetStateResponseSchema.parse(
            await port.call('get_state', {}),
          );
          if (state.status !== 'ok') throw Error(state.status);
          const receipt = await turn.call(
            'execute',
            {
              operationId: turn.input.operationId,
              base: state.base,
              intent: 'apply',
              description: '增加演练采购数量',
              program:
                'ChangeStep(Step(FindStory("正常付款"), "sign"), {values:{quantity:3}})',
            },
            'protected-write',
            turn.signal,
          );
          expect(receipt).toMatchObject({
            status: 'needs_approval',
            committed: false,
          });
          return {
            stopReason: 'end_turn',
            text: JSON.stringify({
              answer: example,
              citations: [],
              unresolved: [],
            }),
          };
        },
        dispose: async () => undefined,
      },
    });
    return {
      async run(input) {
        const result = await task.run(input);
        if (result.status !== 'paused' || result.reason !== 'needs_approval')
          throw Error(result.status);
        return {
          status: 'blocked',
          blocked: 'approval',
          answer: result.answer?.answer,
        };
      },
    };
  }, true);
  const revision = editor.state().revision;
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '把演练采购数量加一',
      review: {
        revision,
        target: {
          kind: 'field',
          entityId: reviewFixture().sign.workObjectRef,
          fieldName: 'quantity',
        },
      },
    },
    { trustedUserInput: true },
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      kind: 'task.blocked',
      reason: 'approval',
      proposal: expect.any(Object),
    }),
  );
  expect(events.at(-1)).toMatchObject({
    kind: 'task.finished',
    status: 'blocked',
    saved: false,
    answer: example,
  });
  expect(editor.state().revision).toBe(revision);
});

it('denies a write from a discussion even when the workbench grant permits ordinary drafting', async () => {
  let result: unknown;
  const { workbench, editor } = await openReview(({ port }) => ({
    async run() {
      const state = ModelingGetStateResponseSchema.parse(
        await port.call('get_state', {}),
      );
      if (state.status !== 'ok') throw Error(state.status);
      result = await port.call('execute', {
        base: state.base,
        operationId: randomUUID(),
        description: '改动与审阅无关的业务',
        intent: 'apply',
        program: 'Context("额外模型",{kind:"domain"})',
      });
      return { status: 'completed', answer: '当前口径' };
    },
  }));
  const revision = editor.state().revision;
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '能否采用阶梯价格？',
      review: { revision, target: { kind: 'assumption', id: 'contract-rate' } },
    },
    { trustedUserInput: true },
  );
  expect(result).toMatchObject({ status: 'denied' });
  expect(editor.state().revision).toBe(revision);
});

it('provides a scoped first occurrence when a journey is added around an existing story', async () => {
  const { workbench, events } = await openReview(() => ({
    async run() {
      throw Error('No provider expected for EML');
    },
  }));
  await workbench.run(randomUUID(), {
    kind: 'eml',
    intent: 'apply',
    program: 'Journey("结算复核", FindStory("正常付款"))',
  });
  const commit = events.find((event) => event.kind === 'model.committed');
  if (!commit) throw Error('Journey did not commit');
  const flow = Object.values(commit.locations ?? {}).find(
    (location) => location.kind === 'flow' && location.title === '结算复核',
  );
  if (flow?.kind !== 'flow') throw Error('Missing journey location');
  const step = commit.steps?.find(
    ({ location }) =>
      location.kind === 'step' && location.flowId === flow.flowId,
  );
  expect(step?.location).toMatchObject({
    kind: 'step',
    flowId: flow.flowId,
    stepRef: 'payment#sign',
  });
  expect(await workbench.locate(commit.base, step!.ref, 'change')).toEqual(
    step!.location,
  );
});

it('uses actual comparison flows and rejects a health finding assigned to the wrong object', () => {
  const { document, story } = reviewFixture();
  const variant = { ...story, id: 'variant', title: '采购协议备选' };
  document.stories.push(variant);
  const comparison = (comparisonFlowId: string) =>
    resolveReviewContext(
      '',
      document,
      { revision: 1, target: { kind: 'comparison', comparisonFlowId } },
      { flowId: story.id },
      'W',
      true,
    );
  expect(comparison(variant.id).context.review).toMatchObject({
    kind: 'comparison',
    comparison: { id: variant.id, title: variant.title },
  });
  expect(() => comparison(story.id)).toThrow('review.target_stale');
  const issue = inspectModelHealth(createDomainGraph(document)).issues[0]!;
  const gap = (entityId: string) =>
    resolveReviewContext(
      '',
      document,
      {
        revision: 1,
        target: { kind: 'gap', id: issue.id, entityIds: [entityId] },
      },
      undefined,
      'R',
      true,
    );
  expect(gap(issue.targetNodeId).context.review).toMatchObject({
    id: issue.id,
    question: issue.question,
    objects: [{ id: issue.targetNodeId }],
  });
  const other = document.entities.find(({ id }) => id !== issue.targetNodeId)!;
  expect(() => gap(other.id)).toThrow('review.target_stale');
});

function repeatedJourney() {
  const document = createRehearsablePaymentModel();
  const [story] = document.stories;
  const [sign, request] = story!.steps;
  const provider = {
    ...story!,
    id: 'provider',
    title: '采购签署模板',
    steps: [sign!],
  };
  story!.steps = story!.steps
    .slice(1)
    .map((step, index) => ({ ...step, sequence: index + 1 }));
  story!.steps[0]!.basedOn = ['left#sign'];
  story!.prerequisites = [
    { storyId: provider.id, alias: 'left' },
    { storyId: provider.id, alias: 'right' },
  ];
  document.stories.push(provider);
  document.journeys.push({
    type: 'journey',
    id: 'checkout',
    title: '结算复核',
    rootStoryId: story!.id,
    roleBindings: [],
    prerequisiteBindings: [
      {
        targetRef: 'right',
        instanceOverrides: { steps: { sign: { values: { quantity: 5 } } } },
      },
    ],
  });
  return { document, provider, sign: sign!, request: request! };
}

it('validates field ownership and exact occurrences for comments on a repeated journey step', () => {
  const { document, sign, request } = repeatedJourney();
  const target = {
    kind: 'comments' as const,
    comments: [
      {
        storyId: 'provider',
        stepId: 'sign',
        fieldName: 'quantity',
        comment: '先核对数量',
      },
    ],
  };
  const find = (stepRef: string | undefined, commentRef?: string) =>
    resolveReviewContext(
      '',
      document,
      {
        revision: 1,
        target: {
          ...target,
          comments: [{ ...target.comments[0]!, stepRef: commentRef }],
        },
      },
      { flowId: 'checkout', stepRef },
      'W',
      true,
    ).context;
  expect(() => find(undefined)).toThrow('review.target_stale');
  expect(() => find('right#sign', 'left#sign')).toThrow('review.target_stale');
  expect(find('right#sign', 'right#sign')).toMatchObject({
    selectedStep: { ref: 'right#sign' },
    review: {
      comments: [
        { step: { ref: 'right#sign' }, field: { name: 'quantity', value: 5 } },
      ],
    },
  });
  const field = (entityId: string) =>
    resolveReviewContext(
      '',
      document,
      {
        revision: 1,
        target: { kind: 'field', entityId, fieldName: 'asOf' },
      },
      { flowId: 'checkout', stepRef: 'right#sign' },
      'R',
      true,
    );
  expect(() => field(request.workObjectRef)).toThrow('review.target_stale');
  expect(field(sign.workObjectRef).context.review).toMatchObject({
    field: { name: 'asOf', value: sign.asOf },
  });
});

it('rejects a field dispute at flow scope when its authored step has different instances', () => {
  const { document, provider } = repeatedJourney();
  const step = { storyId: provider.id, stepId: 'sign' };
  document.disputes = [
    {
      type: 'dispute_playback',
      id: 'quantity-dispute',
      title: '数量争议',
      challengerRole: '买方',
      claim: '核对采购数量',
      fieldTarget: { targetStepRef: step, fieldName: 'quantity' },
      evidenceChain: [
        {
          stepRef: step,
          proofField: 'quantity',
          evidenceLabel: '采购合同',
          explanation: '核对数量',
        },
      ],
      verdict: '等待复核',
      status: 'pending_review',
    },
  ];
  const review = (stepRef?: string) =>
    resolveReviewContext(
      '',
      document,
      { revision: 1, target: { kind: 'dispute', id: 'quantity-dispute' } },
      { flowId: 'checkout', stepRef },
      'R',
      true,
    ).context;
  expect(() => review()).toThrow('review.target_stale');
  expect(review('left#sign').review).toMatchObject({ field: { value: 2 } });
  expect(review('right#sign').review).toMatchObject({ field: { value: 5 } });
});

it('does not publish a shared template edit in response to a review of one journey instance', async () => {
  const { document, provider } = repeatedJourney();
  let receipt: unknown;
  const { workbench, editor, events } = await openReview(
    ({ port }) => ({
      async run({ signal }) {
        const state = ModelingGetStateResponseSchema.parse(
          await port.call('get_state', {}),
        );
        if (state.status !== 'ok') throw Error(state.status);
        receipt = await port.call(
          'execute',
          {
            base: state.base,
            operationId: randomUUID(),
            description: '修正右侧实例的示例数量',
            intent: 'apply',
            program: `ChangeStep(Step(FindStory(${JSON.stringify(provider.title)}), "sign"), {values:{quantity:6}})`,
          },
          signal,
        );
        return { status: 'completed', answer: '已修改。' };
      },
    }),
    false,
    document,
    { flowId: 'checkout', stepRef: 'right#sign' },
  );
  const baseline = editor.snapshot();
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '只修改右侧实例的采购数量',
      review: {
        revision: baseline.revision,
        target: {
          kind: 'comments',
          comments: [
            {
              storyId: provider.id,
              stepId: 'sign',
              stepRef: 'right#sign',
              fieldName: 'quantity',
              comment: '把这个实例的数量改成 6',
            },
          ],
        },
      },
    },
    { trustedUserInput: true },
  );
  expect(receipt).toMatchObject({
    status: 'denied',
    reason: 'review.instance_shared',
  });
  expect(events.at(-1)).toMatchObject({
    kind: 'task.finished',
    status: 'blocked',
    saved: false,
    answer: expect.stringContaining('其他实例'),
  });
  expect(editor.snapshot().document).toEqual(baseline.document);
  expect(editor.snapshot().checkpoints).toEqual([]);
});

it('requires exact field evidence and accepts an exact verified simulation citation on follow-up', async () => {
  const { document, sign } = repeatedJourney();
  sign.provenance = 'simulation';
  let generation = 0;
  const { workbench, events, editor } = await openReview(
    ({ port, taskId }) => {
      const task = createModelingTask({
        port,
        taskId,
        pi: {
          async run(turn) {
            generation++;
            if (generation === 1)
              return {
                stopReason: 'end_turn',
                text: JSON.stringify({
                  answer: '实际采购了五件。',
                  citations: [],
                  unresolved: [],
                }),
              };
            const sources = (
              generation === 4
                ? turn.input.carriedSources
                : turn.input.currentSlice
            ) as { field: string; citation: string }[];
            const quantity = sources.find(
              ({ field }) => field === 'values.quantity',
            )!;
            if (generation === 2) {
              const { flow } = turn.input.currentFocus as { flow: ModelingRef };
              const response = (await turn.call(
                'inspect',
                {
                  view: 'sources',
                  ref: flow,
                  fields: ['quantity'],
                  limit: 12,
                },
                'sibling-quantity',
                turn.signal,
              )) as {
                data: { items: { value: number; citation: string }[] };
              };
              const other = response.data.items.find(
                ({ value }) => value === 2,
              )!;
              return {
                stopReason: 'end_turn',
                text: JSON.stringify({
                  answer: `右侧采购例子的数量是 {{${other.citation}}}。`,
                  citations: [other.citation],
                  unresolved: [],
                }),
              };
            }
            return {
              stopReason: 'end_turn',
              text: JSON.stringify({
                answer: `右侧采购例子的数量是 {{${quantity.citation}}}。`,
                citations: [quantity.citation],
                unresolved: [],
              }),
            };
          },
          dispose: async () => undefined,
        },
      });
      return {
        async run(input) {
          const result = await task.run(input);
          return result.status === 'completed'
            ? {
                status: 'completed',
                answer: result.answer.answer,
                sources: result.answer.citations,
              }
            : {
                status: 'failed',
                blocked: 'failed',
                code: 'reason' in result ? result.reason : undefined,
              };
        },
      };
    },
    false,
    document,
    { flowId: 'checkout', stepRef: 'right#sign' },
    'R',
  );
  const action = {
    kind: 'prompt',
    text: '这个实例的采购数量是多少？',
    review: {
      revision: editor.state().revision,
      target: {
        kind: 'field',
        entityId: sign.workObjectRef,
        fieldName: 'quantity',
      },
    },
  } as const;
  await workbench.run(randomUUID(), action);
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    code: 'unsupported',
  });
  expect(events.at(-1)).not.toHaveProperty('answer');
  await workbench.run(randomUUID(), action);
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    code: 'unsupported',
  });
  expect(events.at(-1)).not.toHaveProperty('answer');
  await workbench.run(randomUUID(), action);
  expect(events.at(-1)).toMatchObject({
    kind: 'task.finished',
    status: 'completed',
    saved: false,
    answer: expect.stringContaining('数量是 5（模拟样例）'),
  });
  await workbench.run(randomUUID(), {
    ...action,
    text: '再说一遍这个实例的数量。',
  });
  expect(events.at(-1)).toMatchObject({
    kind: 'task.finished',
    status: 'completed',
    saved: false,
    answer: expect.stringContaining('数量是 5（模拟样例）'),
  });
});
