import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  queryPrograms,
  applyStoryCatalog,
  authoredStories,
  createDomainGraph,
  deriveBusinessQuestions,
  coveredFulfillmentException,
  indexStoryReview,
  inspectModelHealth,
  projectDisputeEvidenceChain,
  resolveStoryTraces,
  strictValidateDomainModel,
  upsertStoryComposition,
} from '@evidence/model-core';
import {
  evidenceScene,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import {
  buildDeterministicWhatIfTriggers,
  evaluateWhatIfTrigger,
  rehearseStory,
} from '@evidence/fulfillment';
import {
  MODELING_WORKBENCH_VERSION,
  ModelingGetStateResponseSchema,
  ModelingWorkbenchEventSchema,
  ModelingWorkbenchReviewSchema,
  type ModelingRef,
  type ModelingWorkbenchAction,
  type ModelingWorkbenchEvent,
  type ModelingWorkbenchSelection,
} from '@evidence/protocol/modeling';
import { parseRequest, parseResult, type Method } from '@evidence/protocol';
import type {
  Assumption,
  DisputePlayback,
  DomainModelDocument,
} from '@evidence/schema';
import { afterEach, expect, it } from 'vitest';
import { openEditor } from '../editor.js';
import { createRuntimeHost } from '../host.js';
import { createWorkspace, readWorkspaceSnapshot } from '../workspaces.js';
import { createModelingTask } from './agent.js';
import { resolveReviewContext } from './reviewContext.js';
import { preservesFulfillmentScope } from './reviewFulfillment.js';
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
  const [sign, request] = evidenceScene(story!).steps;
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
  selection: ModelingWorkbenchSelection | undefined,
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
  selection: ModelingWorkbenchSelection | null = {
    flowId: 'payment',
    stepRef: 'payment#sign',
  },
  mode: 'R' | 'W' = 'W',
) {
  const { root } = await persistReview(document, selection ?? undefined);
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const workbench = await openModelingWorkbench(editor, {
    taskId,
    selection: selection ?? undefined,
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
  return { root, workbench, editor, events };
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
  const context = document.entities.find(({ id }) => id === story.contextRef)!;
  const contract = document.entities.find(({ id }) => id === sign.objectRef)!;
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
          entityId: reviewFixture().sign.objectRef,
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

it('Q04 binds a remedy to an existing breach rule without granting authority to rewrite the rule', () => {
  const before = createRehearsablePaymentModel();
  const requestId = evidenceScene(before.stories[0]!).steps[1]!.objectRef;
  const definition =
    createDomainGraph(before).fulfillmentDefinition(requestId)!;
  const completion = definition.completionRules[0];
  if (completion?.kind !== 'completion') throw Error('Missing completion rule');
  const rule = {
    ...completion,
    kind: 'breach' as const,
    id: 'rule.unpaid',
  };
  before.rules.push(rule);
  const edge = {
    type: 'relationship' as const,
    id: 'relation.remedy',
    kind: 'references' as const,
    flowKind: 'automatic_expiry' as const,
    sourceRef: definition.confirmations[0]!.id,
    targetRef: requestId,
    label: '到期失效',
  };
  before.relationships.push(edge);
  const after = structuredClone(before);
  after.relationships.at(-1)!.breachRuleRef = rule.id;
  const scope = {
    requestId,
    exception: { kind: 'trigger' as const, fields: [] },
  };
  expect(preservesFulfillmentScope(before, after, scope)).toBe(true);
  after.rules.at(-1)!.expression = 'false';
  expect(preservesFulfillmentScope(before, after, scope)).toBe(false);
});

it.each(['read', 'reject', 'approve', 'outside', 'outside_rule'] as const)(
  'EX09/10 %s: only an approved exception revision changes the saved request',
  async (decision) => {
    const document = createRehearsablePaymentModel();
    const request = evidenceScene(document.stories[0]!).steps[1]!.objectRef;
    const id = `dead_end_request:${request}`;
    if (decision === 'outside_rule') {
      const completion = document.rules.find(
        (rule) =>
          rule.kind === 'completion' && rule.trigger?.requestRef === request,
      );
      if (completion?.kind !== 'completion')
        throw Error('Missing completion rule');
      document.rules.push({
        ...completion,
        kind: 'breach',
        id: 'rule.unrelated-breach',
        label: '另有违约条件',
        expression: 'true',
      });
    }
    const outside = decision === 'outside' || decision === 'outside_rule';
    const beforeGraph = createDomainGraph(document);
    const before = deriveBusinessQuestions(beforeGraph);
    const amount = before.find((item) => item.question.includes('金额不足'))!;
    const exceptions = inspectModelHealth(beforeGraph).issues;
    const deadline = exceptions.find((issue) => issue.id === id)!.exception!;
    const insufficient = exceptions.find(
      (issue) => issue.id === amount.id,
    )!.exception!;
    let execution: unknown;
    const { root, workbench, editor, events } = await openReview(
      ({ port }) => ({
        async run() {
          const state = ModelingGetStateResponseSchema.parse(
            await port.call('get_state', {}),
          );
          if (state.status !== 'ok') throw Error(state.status);
          execution = await port.call('execute', {
            operationId: randomUUID(),
            base: state.base,
            intent: 'apply',
            requireRehearsal: true,
            description: '付款请求到期未付时自动失效',
            program:
              decision === 'outside'
                ? 'ChangeStep(Step(FindStory("正常付款"), "sign"), {narration:"越界改合同说明"})'
                : decision === 'outside_rule'
                  ? `const context = FindContext("采购合同上下文")
const request = FindEvidence(context,"付款请求")
const receipt = FindEvidence(context,"付款确认")
ChangeRule(FindRule(context, "另有违约条件"), LessThan(receipt.paid_minor_units, request.requested_minor_units))`
                  : `const request = FindEvidence(FindContext("采购合同上下文"), "付款请求")
const receipt = FindEvidence(FindContext("采购合同上下文"), "付款确认")
Require("到期未付",{kind:"breach",event:"on_deadline",subject:request},And(GreaterOrEqual(Clock(),request.expiredAt),Not(HasAny(Collection(receipt)))))
Reference("自动失效记录",request,{flowKind:"automatic_expiry",breachRule:"到期未付",notes:"到期未付自动失效"})`,
          });
          return {
            status: 'blocked',
            blocked: decision === 'read' || outside ? 'denied' : 'approval',
          };
        },
      }),
      true,
      document,
      { flowId: 'payment', stepRef: 'payment#request' },
      decision === 'read' ? 'R' : 'W',
    );
    const revision = editor.state().revision;
    const original = await readWorkspaceSnapshot(root);
    await workbench.run(
      randomUUID(),
      {
        kind: 'prompt',
        text: '付款请求到期未付时自动失效',
        review: { revision, target: { kind: 'gap', id, entityIds: [request] } },
      },
      { trustedUserInput: true },
    );
    expect(execution, JSON.stringify(execution)).toMatchObject({
      status: decision === 'read' || outside ? 'denied' : 'needs_approval',
      ...(outside && {
        reason: 'review.fulfillment_outside_scope',
      }),
    });
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
      original.sourceDigest,
    );
    if (decision === 'reject' || decision === 'approve') {
      const blocked = events.find(
        (event) => event.kind === 'task.blocked' && event.proposal,
      );
      if (blocked?.kind !== 'task.blocked' || !blocked.proposal)
        throw Error(JSON.stringify(events));
      await workbench.decide({
        ...blocked.proposal,
        approved: decision === 'approve',
      });
    }
    const after = await readWorkspaceSnapshot(root);
    const graph = createDomainGraph(after.document);
    if (decision !== 'approve') {
      expect(events.some((event) => event.kind === 'model.committed')).toBe(
        false,
      );
      expect(after.sourceDigest).toBe(original.sourceDigest);
      expect(deriveBusinessQuestions(graph)).toContainEqual(
        expect.objectContaining({ id }),
      );
      return;
    }
    expect(events.at(-1)).toMatchObject({ kind: 'task.finished', saved: true });
    expect(strictValidateDomainModel(after.document).issues).toEqual([]);
    expect(graph.automaticExpirationsOf(request)).toMatchObject([
      {
        edge: {
          breachRuleRef: after.document.rules.find(
            (rule) => rule.label === '到期未付',
          )!.id,
        },
      },
    ]);
    expect(deriveBusinessQuestions(graph)).toMatchObject([
      { id: amount.id, fingerprint: amount.fingerprint },
    ]);
    expect(coveredFulfillmentException(graph, request, deadline)).toBe(true);
    expect(coveredFulfillmentException(graph, request, insufficient)).toBe(
      false,
    );
    const extra = structuredClone(after.document);
    const expiry = extra.relationships.find(
      ({ flowKind }) => flowKind === 'automatic_expiry',
    )!;
    extra.relationships.push({
      ...expiry,
      id: 'relation.unauthorized-expiry',
      targetRef: graph.fulfillmentDefinition(request)!.contract!.id,
    });
    expect(
      preservesFulfillmentScope(original.document, extra, {
        requestId: request,
        exception: deadline,
      }),
    ).toBe(false);
    expect(rehearseStory(after.document, { storyId: 'payment' })).toMatchObject(
      { passed: true },
    );
    const [flow] = resolveStoryTraces(after.document);
    const requestStep = flow.steps.find(
      ({ objectRef: entityId }) => entityId === request,
    )!;
    const [late] = buildDeterministicWhatIfTriggers(graph, flow, requestStep);
    const simulation = evaluateWhatIfTrigger(graph, flow, requestStep, late);
    expect(simulation.breached).toBe(true);
    expect(simulation.ruleOutcomes).toContainEqual(
      expect.objectContaining({
        kind: 'breach',
        label: '到期未付',
        result: true,
      }),
    );
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
      after.sourceDigest,
    );
  },
);

it('provides a scoped first occurrence when a composition is added around an existing story', async () => {
  const { workbench, events } = await openReview(() => ({
    async run() {
      throw Error('No provider expected for EML');
    },
  }));
  await workbench.run(randomUUID(), {
    kind: 'eml',
    intent: 'apply',
    program: 'Story("结算复核", {rootStory:FindStory("正常付款")})',
  });
  const commit = events.find((event) => event.kind === 'model.committed');
  if (!commit) throw Error('Story did not commit');
  const flow = Object.values(commit.locations ?? {}).find(
    (location) => location.kind === 'flow' && location.title === '结算复核',
  );
  if (flow?.kind !== 'flow') throw Error('Missing composition location');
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

it('limits the selected comparison to sample changes without suggesting abstraction', () => {
  const { document, story } = reviewFixture();
  const variant = structuredClone(story);
  variant.id = 'variant';
  variant.title = '三件货品的付款演练';
  variant.provenance = 'simulation';
  evidenceScene(variant).steps[0]!.values.quantity = 3;
  evidenceScene(variant).steps[1]!.values.requested_minor_units = 300;
  evidenceScene(variant).steps[2]!.values.paid_minor_units = 300;
  document.stories.push(variant);

  const { context, evolution } = resolveReviewContext(
    '',
    document,
    {
      revision: 1,
      target: { kind: 'comparison', comparisonFlowId: variant.id },
    },
    { flowId: story.id },
    'W',
    true,
  );
  expect(evolution).toBeUndefined();
  expect(context.intent).toBe('discussion');
  const { findings } = context.review;
  expect(findings).toContainEqual(
    expect.objectContaining({
      kind: 'data',
      recommendation: 'retain',
      basis: 'simulated',
      baseline: expect.objectContaining({
        flowId: story.id,
        stepId: 'sign',
        attribute: 'quantity',
      }),
      comparison: expect.objectContaining({
        flowId: variant.id,
        stepId: 'sign',
        attribute: 'quantity',
      }),
    }),
  );
  expect(findings).not.toContainEqual(
    expect.objectContaining({ recommendation: 'potential_abstraction' }),
  );
  expect(findings).not.toContainEqual(
    expect.objectContaining({ recommendation: 'separate_contract' }),
  );

  const variation = resolveReviewContext(
    '',
    document,
    { revision: 1, target: { kind: 'variation' } },
    { flowId: story.id },
    'W',
    true,
  );
  expect(variation.context.review).not.toHaveProperty('findings');
});

function repeatedComposition() {
  const document = createRehearsablePaymentModel();
  const [story] = document.stories;
  const [sign, request] = evidenceScene(story!).steps;
  const provider = {
    ...story!,
    id: 'provider',
    title: '采购签署模板',
    scenes: [{ ...evidenceScene(story!), steps: [sign!] }],
  };
  evidenceScene(story!).steps = evidenceScene(story!)
    .steps.slice(1)
    .map((step, index) => ({ ...step, sequence: index + 1 }));
  evidenceScene(story!).steps[0]!.basedOn = ['left#sign'];
  story!.prerequisites = [
    { storyId: provider.id, alias: 'left' },
    { storyId: provider.id, alias: 'right' },
  ];
  document.stories.push(provider);
  upsertStoryComposition(document, {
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

it('validates field ownership and exact occurrences for comments on a repeated composition step', () => {
  const { document, sign, request } = repeatedComposition();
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
  expect(() => field(request.objectRef)).toThrow('review.target_stale');
  expect(field(sign.objectRef).context.review).toMatchObject({
    field: { name: 'asOf', value: sign.asOf },
  });
});

it('rejects a field dispute at flow scope when its authored step has different instances', () => {
  const { document, provider } = repeatedComposition();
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
  expect(review('checkout/right#sign').review).toMatchObject({
    field: { value: 5 },
  });
  expect(() => review('sign')).toThrow('review.target_stale');

  step.storyId = 'checkout';
  step.stepId = 'right#sign';
  expect(review().review).toMatchObject({ field: { value: 5 } });
  expect(
    projectDisputeEvidenceChain(
      indexStoryReview(document),
      document.disputes[0]!,
    ),
  ).toMatchObject([{ status: 'supported', value: 5 }]);
  expect(() => review('left#sign')).toThrow('review.target_stale');
  step.stepId = 'sign';
  expect(() => review('right#sign')).toThrow('review.target_stale');
});

it('does not publish a shared template edit in response to a review of one composition instance', async () => {
  const { document, provider } = repeatedComposition();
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

function reviewSubmission(afterExecute?: () => Promise<void>) {
  let program = '';
  const receipts: unknown[] = [];
  const prompt: WorkbenchPromptFactory = ({ port }) => ({
    async run({ signal }) {
      const state = ModelingGetStateResponseSchema.parse(
        await port.call('get_state', {}),
      );
      if (state.status !== 'ok') throw Error(state.status);
      receipts.push(
        await port.call(
          'execute',
          {
            base: state.base,
            operationId: randomUUID(),
            intent: 'apply',
            description: '处理当前审阅对象',
            program,
          },
          signal,
        ),
      );
      await afterExecute?.();
      return { status: 'completed' };
    },
  });
  return {
    prompt,
    receipts,
    setProgram(value: string) {
      program = value;
    },
  };
}

function paymentVariation(options: { time?: string; amount?: number } = {}) {
  const { time = '2026-01-01T00:30:00Z', amount = 100 } = options;
  const suffix = amount === 200 ? '17' : '18';
  return `const c = FindContext("采购合同上下文")
const buyer = FindRole(c, "买方")
const seller = FindRole(c, "卖方")
const base = FindStory("正常付款")
const second = Story("第二例付款", {context:c,provenance:"simulation"})
const ordered = Create(second, FindEvidence(c,"采购合同"), {id:"sign",actor:buyer,target:seller,activity:"签署",asOf:"2026-01-01T00:00:00Z",values:{id:"contract-${suffix}",quantity:${amount / 100}}})
const billed = Create(second, FindEvidence(c,"付款请求"), {id:"request",actor:seller,target:buyer,activity:"发起",asOf:"2026-01-01T00:00:00Z",values:{id:"request-${suffix}",expiredAt:"2026-01-01T01:00:00Z",requestedMinorUnits:${amount}},basedOn:[ordered]})
Create(second, FindEvidence(c,"付款确认"), {id:"confirm",actor:buyer,target:seller,activity:"确认",${time ? `asOf:${JSON.stringify(time)},` : ''}values:{paidMinorUnits:${amount}},basedOn:[billed]})
Variation(base,second,{})`;
}

it.each(['comparison', 'variation'] as const)(
  'binds a variant-only occurrence to its actual flow during %s',
  async (kind) => {
    const { document, story } = reviewFixture();
    document.stories.push({
      ...story,
      id: 'existing-example',
      title: '既有第二例',
      tags: ['variation:payment'],
    });
    let context: unknown;
    let focused: unknown;
    const { workbench, editor, events } = await openReview(
      ({ port }) => ({
        async run(input) {
          context = input.review?.context;
          focused = await port.call(
            'inspect',
            { view: 'sources', ref: input.focus?.ref, limit: 1 },
            input.signal,
          );
          return { status: 'completed', answer: '所选变化点。' };
        },
      }),
      false,
      document,
      { flowId: 'payment' },
    );
    const revision = editor.snapshot().revision;
    const ask = (comparisonStepRef: string) =>
      workbench.run(
        randomUUID(),
        {
          kind: 'prompt',
          text: '请按选中的变化点处理。',
          review: ModelingWorkbenchReviewSchema.parse({
            revision,
            target: {
              kind,
              comparisonFlowId: 'existing-example',
              comparisonStepRef,
            },
          }),
        },
        { trustedUserInput: true },
      );
    await ask('payment#request');
    expect(events.at(-2)).toMatchObject({
      kind: 'task.blocked',
      code: 'review.target_stale',
    });
    expect(focused).toBeUndefined();

    await ask('existing-example#request');
    expect(context).toMatchObject({
      intent: kind === 'comparison' ? 'discussion' : 'draft',
      flow: { id: 'payment' },
      selectedStep: { ref: 'existing-example#request' },
      review: { comparisonStep: { ref: 'existing-example#request' } },
    });
    expect(context).not.toHaveProperty('review.baselineStep');
    expect(focused).toMatchObject({
      status: 'ok',
      data: { focus: { flowTitle: '既有第二例', stepId: 'request' } },
    });
    await ask('existing-example#confirm');
    expect(events.at(-2)).toMatchObject({
      kind: 'task.blocked',
      code: 'review.scope_changed',
    });
  },
);

it('grounds the selected payment comparison in both receipts, not unrelated sample changes', () => {
  const { document, story } = reviewFixture();
  document.stories.push({
    ...story,
    id: 'existing-example',
    title: '既有第二例',
    tags: ['variation:payment'],
    scenes: [
      {
        ...evidenceScene(story),
        steps: evidenceScene(story).steps.map((step) =>
          step.id === 'confirm'
            ? {
                ...step,
                provenance: 'simulation',
                values: { ...step.values, paid_minor_units: 100 },
              }
            : step.id === 'request'
              ? { ...step, values: { ...step.values, id: 'another-request' } }
              : step,
        ),
      },
    ],
  });
  const { context } = resolveReviewContext(
    '.',
    document,
    {
      revision: 1,
      target: {
        kind: 'comparison',
        comparisonFlowId: 'existing-example',
        comparisonStepRef: 'existing-example#confirm',
      },
    },
    { flowId: 'payment', stepRef: 'payment#confirm' },
    'W',
    true,
  );
  const receipt = {
    title: '付款确认',
    actor: '买方',
    recipient: '卖方',
    responsibleRole: '买方',
    completionCriteria: [
      {
        request: '付款请求',
        confirmation: '付款确认',
        description:
          '同一付款请求存在有效期内的付款确认，且确认金额与请求金额一致时，付款履约完成。',
      },
    ],
  };
  expect(context).toMatchObject({
    intent: 'discussion',
    review: {
      baselineStep: {
        ...receipt,
        ref: 'payment#confirm',
        sampleFields: [{ label: '确认金额', value: 200 }],
      },
      comparisonStep: {
        ...receipt,
        ref: 'existing-example#confirm',
        provenance: 'simulation',
        sampleFields: [{ label: '确认金额', value: 100 }],
      },
      findings: [
        {
          basis: 'simulated',
          baseline: {
            stepRef: 'payment#confirm',
            attribute: 'paid_minor_units',
          },
          comparison: {
            stepRef: 'existing-example#confirm',
            attribute: 'paid_minor_units',
          },
        },
      ],
    },
  });
});

it('shows only the receipt connected to each selected request occurrence', () => {
  const { document, story, request, sign } = reviewFixture();
  const receipt = evidenceScene(story).steps[2]!;
  const receiptEntity = document.entities.find(
    ({ id }) => id === receipt.objectRef,
  )!;
  const completion = document.rules.find(({ kind }) => kind === 'completion');
  if (!completion?.trigger)
    throw Error('Payment fixture has no completion trigger');
  const association = document.relationships.find(
    ({ id }) => id === 'relation.confirmation-references-request',
  )!;
  const alternateId = '73d0b59e-ff3c-4865-8932-60435837dd2a';
  document.entities.push({
    ...receiptEntity,
    id: alternateId,
    name: 'Transfer Confirmation',
    key: 'confirmation.transfer',
    label: '转账确认',
  });
  document.relationships.push({
    ...association,
    id: 'relation.transfer-references-request',
    sourceRef: alternateId,
  });
  document.rules.push({
    ...completion,
    id: 'rule.transfer-completed',
    label: '转账履约完成判断',
    trigger: { ...completion.trigger, subjectRef: alternateId },
    bindings: {
      ...completion.bindings,
      confirmations: { ref: alternateId, cardinality: 'many' },
    },
  });
  document.stories.push({
    ...story,
    id: 'transfer-example',
    title: '转账付款',
    tags: ['variation:payment'],
    scenes: [
      {
        ...evidenceScene(story),
        steps: [
          sign,
          request,
          {
            ...request,
            id: 'other-request',
            sequence: 3,
            values: { ...request.values, id: 'another-request' },
          },
          {
            ...receipt,
            id: 'transfer',
            sequence: 4,
            objectRef: alternateId,
            provenance: 'simulation',
          },
        ],
      },
    ],
  });

  const compareRequest = (comparisonStepRef: string) =>
    resolveReviewContext(
      '.',
      document,
      {
        revision: 1,
        target: {
          kind: 'comparison',
          comparisonFlowId: 'transfer-example',
          comparisonStepRef,
        },
      },
      { flowId: 'payment', stepRef: 'payment#request' },
      'R',
      true,
    ).context.review;

  expect(compareRequest('transfer-example#request')).toMatchObject({
    baselineStep: {
      completionCriteria: [
        {
          requestStepRef: 'payment#request',
          confirmationStepRef: 'payment#confirm',
          confirmation: '付款确认',
          label: '付款履约完成判断',
        },
      ],
    },
    comparisonStep: {
      completionCriteria: [
        {
          requestStepRef: 'transfer-example#request',
          confirmationStepRef: 'transfer-example#transfer',
          confirmation: '转账确认',
          confirmationProvenance: 'simulation',
          label: '转账履约完成判断',
        },
      ],
    },
  });
  expect(compareRequest('transfer-example#other-request')).not.toHaveProperty(
    'comparisonStep.completionCriteria',
  );
});

it('keeps plain comparison questions read-only despite a write-capable grant', async () => {
  const { document, story } = reviewFixture();
  document.stories.push({
    ...story,
    id: 'existing-example',
    title: '既有第二例',
    tags: ['variation:payment'],
  });
  const submission = reviewSubmission();
  const { workbench, editor } = await openReview(
    submission.prompt,
    false,
    document,
  );
  const before = editor.snapshot();
  submission.setProgram(paymentVariation());
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '两例的付款条件有什么不同？',
      review: {
        revision: before.revision,
        target: { kind: 'comparison', comparisonFlowId: 'existing-example' },
      },
    },
    { trustedUserInput: true },
  );
  expect(submission.receipts.at(-1)).toMatchObject({
    status: 'denied',
    reason: 'review.discussion_only',
  });
  expect(editor.snapshot().document).toEqual(before.document);
});

it('validates manually registered variations without a selection', async () => {
  const { document } = reviewFixture();
  const { workbench, editor, events } = await openReview(
    reviewSubmission().prompt,
    false,
    document,
    null,
  );
  const before = editor.snapshot();
  for (const [program, code] of [
    [
      `${paymentVariation()}\nChangeStep(base.confirm,{narration:"覆写原例说明"})`,
      'review.evolution_baseline_changed',
    ],
    [
      paymentVariation({ amount: 200 }),
      'review.evolution_distinct_example_required',
    ],
  ] as const) {
    await workbench.run(randomUUID(), {
      kind: 'eml',
      intent: 'apply',
      program,
    });
    expect(events.at(-2)).toMatchObject({ kind: 'task.blocked', code });
    expect(editor.snapshot().document).toEqual(before.document);
  }
  await workbench.run(randomUUID(), {
    kind: 'eml',
    intent: 'apply',
    program: paymentVariation(),
  });
  expect(events.at(-1), JSON.stringify(events.at(-2))).toMatchObject({
    kind: 'task.finished',
    saved: true,
  });
  const saved = editor.snapshot();
  expect(saved.document.stories).toEqual([
    ...before.document.stories,
    expect.objectContaining({
      title: '第二例付款',
      tags: ['variation:payment'],
    }),
  ]);
  expect(saved.checkpoints).toHaveLength(1);
});

it.each(['base', 'variant'] as const)(
  'does not register a variation while its %s cannot replay',
  async (unplayable) => {
    const { document, story } = reviewFixture();
    if (unplayable === 'base') delete evidenceScene(story).steps[2]!.asOf;
    const { workbench, editor, events } = await openReview(
      reviewSubmission().prompt,
      false,
      document,
      null,
    );
    const before = editor.snapshot();
    await workbench.run(randomUUID(), {
      kind: 'eml',
      intent: 'apply',
      program: paymentVariation(unplayable === 'variant' ? { time: '' } : {}),
    });
    expect(events.at(-2)).toMatchObject({
      kind: 'task.blocked',
      ...(unplayable === 'base'
        ? { code: 'review.evolution_replay_failed' }
        : {
            reason: 'invalid',
            diagnostics: expect.arrayContaining([
              expect.objectContaining({
                code: 'rehearsal.missing_as_of',
                message: expect.stringContaining('asOf'),
              }),
            ]),
          }),
    });
    expect(editor.snapshot().document).toEqual(before.document);
  },
);

it('does not propagate local step commentary into another flow using that step', async () => {
  const { document, provider } = repeatedComposition();
  const submission = reviewSubmission();
  const { workbench, editor } = await openReview(
    submission.prompt,
    false,
    document,
    {
      flowId: provider.id,
      stepRef: 'provider#sign',
    },
  );
  const initial = editor.snapshot();
  submission.setProgram(
    `ChangeStep(Step(FindStory(${JSON.stringify(provider.title)}), "sign"), {narration:"这是本例的说明。"})`,
  );
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '只补本例的说明',
      review: {
        revision: initial.revision,
        target: {
          kind: 'comments',
          comments: [
            { storyId: provider.id, stepId: 'sign', comment: '只说明本例' },
          ],
        },
      },
    },
    { trustedUserInput: true },
  );
  expect(submission.receipts.at(-1)).toMatchObject({
    status: 'denied',
    reason: 'review.instance_shared',
  });
  expect(editor.snapshot().document).toEqual(initial.document);
});

it('applies a versioned batch to the named sample and commentary only, with one undo', async () => {
  const submission = reviewSubmission();
  const { workbench, editor, events } = await openReview(
    submission.prompt,
    false,
    undefined,
    { flowId: 'payment' },
  );
  const initial = editor.snapshot();
  expect(queryPrograms(initial.document)).toEqual([]);
  const [story] = initial.document.stories;
  const [sign] = evidenceScene(story!).steps;
  const time = '2025-12-31T23:59:00Z';
  const narration = '确认协议后，卖方向买方提出付款申请。';
  const action: ModelingWorkbenchAction = {
    kind: 'prompt',
    text: '处理三条修改意见',
    review: {
      revision: initial.revision,
      target: {
        kind: 'comments',
        comments: [
          {
            storyId: 'payment',
            stepId: 'sign',
            stepRef: 'payment#sign',
            fieldName: 'asOf',
            comment: '更新签署时间',
          },
          {
            storyId: 'payment',
            stepId: 'sign',
            stepRef: 'payment#sign',
            fieldName: 'id',
            comment: '更正签约凭证编号',
          },
          {
            storyId: 'payment',
            stepId: 'request',
            stepRef: 'payment#request',
            comment: '说明付款申请的当事人',
          },
        ],
      },
    },
  };
  const signTimeOnly = `const flow = FindStory("正常付款")
ChangeStep(Step(flow, "sign"), {asOf:${JSON.stringify(time)}})`;
  const requestNote = `ChangeStep(Step(flow, "request"), {narration:${JSON.stringify(narration)}})`;
  const good = `${signTimeOnly}\n${requestNote}\nChangeStep(Step(flow, "sign"), {values:{id:"contract-corrected"}})`;
  for (const partial of [signTimeOnly, `${signTimeOnly}\n${requestNote}`]) {
    submission.setProgram(partial);
    await workbench.run(randomUUID(), action, { trustedUserInput: true });
    expect(submission.receipts.at(-1)).toMatchObject({
      status: 'denied',
      reason: 'review.comments_incomplete',
    });
    expect(editor.snapshot().document).toEqual(initial.document);
  }
  submission.setProgram(
    `${good}\nChangeStep(Step(flow, "request"), {values:{id:"unrequested-new-id"}})`,
  );
  await workbench.run(randomUUID(), action, { trustedUserInput: true });
  expect(
    submission.receipts.at(-1),
    JSON.stringify(submission.receipts.at(-1)),
  ).toMatchObject({
    status: 'denied',
    reason: 'review.comments_outside_scope',
  });
  expect(editor.snapshot().document).toEqual(initial.document);

  const context = initial.document.entities.find(
    ({ id }) => id === story!.contextRef,
  )!;
  const contract = initial.document.entities.find(
    ({ id }) => id === sign!.objectRef,
  )!;
  submission.setProgram(
    `${good}\nconst context = FindContext(${JSON.stringify(context.label)})\nconst contract = FindEvidence(context, ${JSON.stringify(contract.label)})\nChangeRule(FindRule(context, "协议总金额派生"), contract.quantity)`,
  );
  await workbench.run(randomUUID(), action, { trustedUserInput: true });
  expect(
    submission.receipts.at(-1),
    JSON.stringify(submission.receipts.at(-1)),
  ).toMatchObject({
    status: 'denied',
    reason: 'review.comments_outside_scope',
  });
  expect(editor.snapshot().checkpoints).toEqual([]);

  submission.setProgram(good);
  await workbench.run(randomUUID(), action, { trustedUserInput: true });
  const { document, checkpoints } = editor.snapshot();
  const expected = { ...initial.document };
  const originals = authoredStories(expected);
  const steps = originals.find((s) => s.id === story!.id)!.scenes[0]!.steps;
  Object.assign(steps[0]!, {
    asOf: time,
    values: { ...sign!.values, id: 'contract-corrected' },
  });
  Object.assign(steps[1]!, { narration });
  applyStoryCatalog(expected, originals);
  expect(document).toEqual(expected);
  expect(checkpoints).toHaveLength(1);
  const commit = events.find((event) => event.kind === 'model.committed');
  if (!commit) throw Error('No scoped comment commit');
  await workbench.run(randomUUID(), action, { trustedUserInput: true });
  expect(submission.receipts).toHaveLength(5);
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    code: 'review.revision_stale',
  });
  await workbench.run(randomUUID(), {
    kind: 'undo',
    base: commit.base,
    checkpoint: { kind: 'checkpoint', id: commit.checkpoint.id },
  });
  expect(editor.snapshot().document).toEqual(initial.document);
});

it.each(['edit_derivation', 'set_derived', 'restore_derivation'] as const)(
  'authorizes only the selected engineering operation: %s',
  async (engineering) => {
    const { document, story, sign } = reviewFixture();
    const context = document.entities.find(
      ({ id }) => id === story.contextRef,
    )!;
    const contract = document.entities.find(({ id }) => id === sign.objectRef)!;
    const existing = engineering === 'edit_derivation';
    const fieldName = existing ? 'total_minor_units' : 'quantity_check';
    if (!existing) {
      contract.attributes!.push({
        name: fieldName,
        label: '订单数量校对',
        meaning: '校对采购的数量',
        valueType: 'int',
        required: false,
        ...(engineering === 'restore_derivation' && {
          source: { kind: 'fact' as const },
        }),
      });
      sign.values[fieldName] = 2;
    }
    const prefix = `const context = FindContext(${JSON.stringify(context.label)})
const contract = FindEvidence(context, ${JSON.stringify(contract.label)})`;
    const formula = `${prefix}\n${
      existing
        ? 'ChangeRule(FindRule(context, "协议总金额派生"), contract.quantity)'
        : 'Derive(contract.quantityCheck, contract.quantity)'
    }`;
    const submission = reviewSubmission();
    const { workbench, editor, events } = await openReview(
      submission.prompt,
      false,
      document,
    );
    const before = editor.snapshot();
    const action: ModelingWorkbenchAction = {
      kind: 'prompt',
      text: '应用这条派生规则',
      review: ModelingWorkbenchReviewSchema.parse({
        revision: before.revision,
        target: {
          kind: 'field',
          entityId: contract.id,
          fieldName,
          engineering,
        },
      }),
    };
    submission.setProgram(
      `${formula}\nChangeStep(Step(FindStory("正常付款"), "request"), {narration:"不修改这一步。"})`,
    );
    await workbench.run(randomUUID(), action, { trustedUserInput: true });
    expect(submission.receipts.at(-1)).toMatchObject({
      status: 'denied',
      reason: 'review.engineering_outside_scope',
    });
    expect(editor.snapshot().document).toEqual(before.document);

    submission.setProgram(formula);
    await workbench.run(randomUUID(), action, { trustedUserInput: true });
    if (!existing) {
      expect(editor.snapshot().document).toEqual(before.document);
      const approval = events.find(
        (event) => event.kind === 'task.blocked' && event.reason === 'approval',
      );
      if (approval?.kind !== 'task.blocked' || !approval.proposal)
        throw Error(JSON.stringify(submission.receipts.at(-1)));
      await workbench.decide({ ...approval.proposal, approved: true });
    }
    const saved = editor.snapshot();
    const rule = createDomainGraph(saved.document).derivationRule(
      contract.id,
      fieldName,
    );
    expect(rule, JSON.stringify(submission.receipts.at(-1))).toMatchObject({
      expression: expect.stringMatching(/\.quantity$/),
    });
    expect(saved.checkpoints).toHaveLength(1);
    expect(saved.document.stories[0]?.scenes[0]?.steps.slice(1)).toEqual(
      before.document.stories[0]?.scenes[0]?.steps.slice(1),
    );
  },
);

it('answers an engineering draft in read-only mode without granting a field edit', async () => {
  const { document, sign } = reviewFixture();
  let sources: unknown;
  let write: unknown;
  const { workbench, editor, events } = await openReview(
    ({ port }) => ({
      async run(input) {
        expect(input.discussionOnly).toBe(true);
        expect(input.review?.context).toMatchObject({
          intent: 'discussion',
          selectedStep: { ref: 'payment#sign' },
          review: { field: { name: 'quantity' } },
        });
        expect(input.review?.context.review).not.toHaveProperty('engineering');
        sources = await port.call(
          'inspect',
          {
            view: 'sources',
            ref: input.focus?.ref,
            fields: ['quantity'],
            limit: 1,
          },
          input.signal,
        );
        write = await port.call(
          'execute',
          {
            base: input.review?.base,
            operationId: randomUUID(),
            intent: 'apply',
            description: '改签约数量',
            program:
              'ChangeStep(Step(FindStory("正常付款"),"sign"),{values:{quantity:3}})',
          },
          input.signal,
        );
        return { status: 'completed', answer: '这份协议填写了采购数量。' };
      },
    }),
    false,
    document,
    { flowId: 'payment', stepRef: 'payment#sign' },
    'R',
  );
  const before = editor.snapshot();
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '这个字段当前的依据是什么？',
      review: {
        revision: before.revision,
        target: {
          kind: 'field',
          entityId: sign.objectRef,
          fieldName: 'quantity',
          engineering: 'set_derived',
        },
      },
    },
    { trustedUserInput: true },
  );
  expect(sources).toMatchObject({
    status: 'ok',
    data: { items: [{ value: 2 }] },
  });
  expect(write).toMatchObject({ status: 'denied' });
  expect(events.at(-1)).toMatchObject({
    kind: 'task.finished',
    saved: false,
    answer: '这份协议填写了采购数量。',
  });
  expect(editor.snapshot().document).toEqual(before.document);
});

it('does not silently replace a field proof that the user already accepted', async () => {
  const { document, sign } = reviewFixture();
  const targetStepRef = { storyId: 'payment', stepId: 'sign' };
  document.disputes = [
    {
      type: 'dispute_playback',
      id: 'existing-accepted-proof',
      title: '签约时间曾有争议',
      challengerRole: '买方',
      claim: '核对签约时间',
      status: 'accepted',
      fieldTarget: { targetStepRef, fieldName: 'asOf' },
      evidenceChain: [
        {
          stepRef: targetStepRef,
          proofField: 'asOf',
          evidenceLabel: '签约凭证',
          explanation: '签署时点',
          proofValue: sign.asOf,
        },
      ],
      verdict: '签约时间已核对',
    },
  ];
  const submission = reviewSubmission();
  const { workbench, editor, events } = await openReview(
    submission.prompt,
    false,
    document,
  );
  const baseline = editor.snapshot();
  submission.setProgram(
    'ChangeStep(Step(FindStory("正常付款"), "sign"), {asOf:"2025-12-31T23:59:00Z"})',
  );
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '修改签署时间',
      review: {
        revision: baseline.revision,
        target: {
          kind: 'field',
          entityId: sign.objectRef,
          fieldName: 'asOf',
        },
      },
    },
    { trustedUserInput: true },
  );
  expect(submission.receipts.at(-1)).toMatchObject({
    status: 'needs_approval',
  });
  expect(events.at(-1)).toMatchObject({ kind: 'task.finished', saved: false });
  expect(editor.snapshot().document).toEqual(baseline.document);
});

it('does not publish a scoped comment when the persisted base changes after preflight', async () => {
  const submission = reviewSubmission(async () => {
    editor.edit({
      method: 'model.apply',
      params: {
        operationId: randomUUID(),
        sessionId: editor.state().sessionId,
        expectedRevision: baseline.revision,
        operator: 'update_model_manifest',
        input: { name: '先保存的编辑' },
      },
    });
    await editor.flush();
  });
  const { workbench, editor, events } = await openReview(submission.prompt);
  const baseline = editor.snapshot();
  submission.setProgram(
    'ChangeStep(Step(FindStory("正常付款"), "sign"), {narration:"签订采购协议。"})',
  );
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '补充签署说明',
      review: {
        revision: baseline.revision,
        target: {
          kind: 'comments',
          comments: [
            { storyId: 'payment', stepId: 'sign', comment: '补签署说明' },
          ],
        },
      },
    },
    { trustedUserInput: true },
  );
  expect(submission.receipts.at(-1)).toMatchObject({ status: 'previewed' });
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    reason: 'stale',
  });
  expect(editor.snapshot().document).toEqual({
    ...baseline.document,
    manifest: { ...baseline.document.manifest, name: '先保存的编辑' },
  });
  expect(editor.snapshot().checkpoints).toEqual([]);
});

const disputeProgram = (
  claim: string,
  field: string,
  proof: string,
) => `const signed = Step(FindStory("正常付款"), "sign")
Dispute(signed, {title:"数量争议",challengerRole:"买方",claim:${JSON.stringify(claim)},field:${JSON.stringify(field)},evidence:[{step:signed,field:${JSON.stringify(proof)},evidenceLabel:"银行回执",explanation:"核对原件"}],verdict:"待用户核对"})`;

it('creates a pending challenge only for the exact selected field using saved proof', async () => {
  const submission = reviewSubmission();
  const { workbench, editor } = await openReview(submission.prompt);
  const baseline = editor.snapshot();
  const claim = '核对采购数量';
  const source = baseline.document.entities.find(
    ({ id }) =>
      id === evidenceScene(baseline.document.stories[0]!).steps[0]!.objectRef,
  )!;
  const action: ModelingWorkbenchAction = {
    kind: 'prompt',
    text: claim,
    review: {
      revision: baseline.revision,
      target: {
        kind: 'field',
        entityId: source.id,
        fieldName: 'quantity',
        challenge: true,
      },
    },
  };
  submission.setProgram(disputeProgram(claim, 'id', 'id'));
  await workbench.run(randomUUID(), action, { trustedUserInput: true });
  expect(submission.receipts.at(-1)).toMatchObject({
    status: 'denied',
    reason: 'review.dispute_outside_scope',
  });
  expect(editor.snapshot().document).toEqual(baseline.document);

  submission.setProgram(disputeProgram(claim, 'quantity', 'quantity'));
  await workbench.run(randomUUID(), action, { trustedUserInput: true });
  const { document, checkpoints } = editor.snapshot();
  expect(checkpoints).toHaveLength(1);
  expect(document).toEqual({
    ...baseline.document,
    disputes: [
      expect.objectContaining({
        status: 'pending_review',
        claim,
        fieldTarget: {
          targetStepRef: { storyId: 'payment', stepId: 'sign' },
          fieldName: 'quantity',
        },
        evidenceChain: [
          expect.objectContaining({
            proofField: 'quantity',
            evidenceLabel: source.label,
          }),
        ],
      }),
    ],
  });
});

it('retargets only the selected gap after new grounded proof and reopens it for review, not acceptance', async () => {
  const { document, sign } = reviewFixture();
  document.entities
    .find(({ id }) => id === sign.objectRef)!
    .attributes!.push({
      name: 'bank_confirmation',
      label: '银行确认编号',
      meaning: '银行出具的原件编号',
      valueType: 'string',
      required: false,
    });
  const stepRef = { storyId: 'payment', stepId: 'sign' };
  const disputed: DisputePlayback = {
    type: 'dispute_playback',
    id: 'chosen-gap',
    title: '已有争议',
    challengerRole: '买方',
    claim: '核对采购数量',
    status: 'gap_reported',
    fieldTarget: { targetStepRef: stepRef, fieldName: 'quantity' },
    evidenceChain: [
      {
        stepRef,
        proofField: 'id',
        evidenceLabel: '签约凭证',
        explanation: '定位业务原件',
      },
      {
        stepRef,
        proofField: 'quantity',
        proofValue: 5,
        evidenceLabel: '签约凭证',
        explanation: '原主张的数量与凭证不符',
      },
    ],
    verdict: '尚待举证',
  };
  document.disputes = [
    disputed,
    { ...disputed, id: 'other-gap', claim: '不同的原主张' },
  ];
  const submission = reviewSubmission();
  const { workbench, editor, events } = await openReview(
    submission.prompt,
    false,
    document,
  );
  const before = editor.snapshot();
  const action: Extract<ModelingWorkbenchAction, { kind: 'prompt' }> = {
    kind: 'prompt',
    text: '补齐对该数量的凭证',
    review: {
      revision: before.revision,
      target: { kind: 'dispute', id: disputed.id, supplement: true },
    },
  };
  submission.setProgram(disputeProgram(disputed.claim, 'quantity', 'quantity'));
  await workbench.run(randomUUID(), action);
  expect(events.at(-2)).toMatchObject({
    kind: 'task.blocked',
    code: 'review.write_not_authorized',
  });
  expect(submission.receipts).toEqual([]);

  submission.setProgram(disputeProgram('不同的原主张', 'quantity', 'quantity'));
  await workbench.run(randomUUID(), action, { trustedUserInput: true });
  expect(submission.receipts.at(-1)).toMatchObject({
    status: 'denied',
    reason: 'review.dispute_outside_scope',
  });
  for (const proof of ['id', 'quantity', 'bank_confirmation']) {
    submission.setProgram(disputeProgram(disputed.claim, 'quantity', proof));
    await workbench.run(randomUUID(), action, { trustedUserInput: true });
    expect(submission.receipts.at(-1)).toMatchObject({ status: 'needs_facts' });
  }
  expect(editor.snapshot().document).toEqual(before.document);
  expect(editor.snapshot().checkpoints).toEqual([]);

  submission.setProgram(disputeProgram(disputed.claim, 'quantity', 'asOf'));
  await workbench.run(randomUUID(), action, { trustedUserInput: true });
  const saved = editor.snapshot();
  expect(saved.document).toEqual({
    ...before.document,
    disputes: [
      {
        ...disputed,
        status: 'pending_review',
        verdict: '待用户核对',
        evidenceChain: [
          disputed.evidenceChain[0],
          expect.objectContaining({ proofField: 'asOf' }),
        ],
      },
      before.document.disputes![1],
    ],
  });
  expect(saved.checkpoints).toHaveLength(1);
  await workbench.run(
    randomUUID(),
    {
      ...action,
      text: '这些凭证说明什么？',
      review: {
        revision: saved.revision,
        target: { kind: 'dispute', id: disputed.id },
      },
    },
    { trustedUserInput: true },
  );
  expect(submission.receipts.at(-1)).toMatchObject({
    status: 'denied',
    reason: 'review.discussion_only',
  });
  expect(editor.snapshot().document).toEqual(saved.document);
});

it('supplements a legacy dispute using its original visible proof anchor, without moving or redrafting the dispute', async () => {
  const { document } = reviewFixture();
  const anchor = { storyId: 'payment', stepId: 'sign' };
  const legacy: DisputePlayback = {
    type: 'dispute_playback',
    id: 'legacy-gap',
    title: '既有争议',
    challengerRole: '买方',
    claim: '复核签约数量',
    status: 'gap_reported',
    evidenceChain: [
      {
        stepRef: anchor,
        proofField: 'quantity',
        proofValue: 5,
        evidenceLabel: '签约凭证',
        explanation: '原记数量需复核',
      },
    ],
    verdict: '尚待举证',
  };
  document.disputes = [legacy];
  const submission = reviewSubmission();
  const { workbench, editor } = await openReview(
    submission.prompt,
    false,
    document,
  );
  const before = editor.snapshot();
  const action: ModelingWorkbenchAction = {
    kind: 'prompt',
    text: '补充已保存的付款请求凭证',
    review: {
      revision: before.revision,
      target: { kind: 'dispute', id: legacy.id, supplement: true },
    },
  };
  submission.setProgram(disputeProgram(legacy.claim, 'id', 'id'));
  await workbench.run(randomUUID(), action, { trustedUserInput: true });
  expect(submission.receipts.at(-1)).toMatchObject({
    status: 'denied',
    reason: 'review.dispute_outside_scope',
  });
  expect(editor.snapshot().document).toEqual(before.document);

  submission.setProgram(`const story = FindStory("正常付款")
Dispute(Step(story,"sign"),{title:"不覆盖现有标题",challengerRole:"买方",claim:${JSON.stringify(legacy.claim)},field:"quantity",evidence:[{step:Step(story,"request"),field:"id",evidenceLabel:"付款请求",explanation:"定位关联付款请求"}],verdict:"等待用户核对"})`);
  await workbench.run(randomUUID(), action, { trustedUserInput: true });
  const saved = editor.snapshot();
  expect(saved.document).toEqual({
    ...before.document,
    disputes: [
      {
        ...legacy,
        status: 'pending_review',
        fieldTarget: { targetStepRef: anchor, fieldName: 'quantity' },
        evidenceChain: [
          expect.objectContaining({
            stepRef: { storyId: 'payment', stepId: 'request' },
            proofField: 'id',
          }),
        ],
        verdict: '等待用户核对',
      },
    ],
  });
  expect(saved.checkpoints).toHaveLength(1);
});

it('supplements a legacy dispute on the visible story step rather than an earlier prerequisite', async () => {
  const { document, provider } = repeatedComposition();
  const anchor = { storyId: 'payment', stepId: 'request' };
  const prerequisite = {
    stepRef: { storyId: provider.id, stepId: 'sign' },
    proofField: 'quantity',
    evidenceLabel: '采购合同',
    explanation: '前置签约数量',
  };
  const claim = '复核付款请求金额';
  document.disputes = [
    {
      type: 'dispute_playback',
      id: 'legacy-visible',
      title: '付款争议',
      challengerRole: '买方',
      claim,
      status: 'gap_reported',
      verdict: '尚待举证',
      evidenceChain: [
        prerequisite,
        {
          stepRef: anchor,
          proofField: 'requested_minor_units',
          proofValue: 999,
          evidenceLabel: '付款请求',
          explanation: '原记金额有出入',
        },
      ],
    },
  ];
  const submission = reviewSubmission();
  const { workbench, editor } = await openReview(
    submission.prompt,
    false,
    document,
    { flowId: 'payment', stepRef: 'payment#request' },
  );
  const before = editor.snapshot();
  submission.setProgram(`const request = Step(FindStory("正常付款"), "request")
Dispute(request,{title:"付款争议",challengerRole:"买方",claim:${JSON.stringify(claim)},field:"requestedMinorUnits",evidence:[{step:request,field:"id",evidenceLabel:"付款请求",explanation:"付款原件的编号"}],verdict:"等待用户核对"})`);
  await workbench.run(
    randomUUID(),
    {
      kind: 'prompt',
      text: '补付款请求的原件编号',
      review: {
        revision: before.revision,
        target: { kind: 'dispute', id: 'legacy-visible', supplement: true },
      },
    },
    { trustedUserInput: true },
  );
  expect(
    editor.snapshot().document.disputes,
    JSON.stringify(submission.receipts.at(-1)),
  ).toEqual([
    {
      ...before.document.disputes![0],
      status: 'pending_review',
      verdict: '等待用户核对',
      fieldTarget: {
        targetStepRef: anchor,
        fieldName: 'requested_minor_units',
      },
      evidenceChain: [
        prerequisite,
        expect.objectContaining({ stepRef: anchor, proofField: 'id' }),
      ],
    },
  ]);
});

it('requires exact field evidence and accepts an exact verified simulation citation on follow-up', async () => {
  const { document, sign } = repeatedComposition();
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
        entityId: sign.objectRef,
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
    answer: expect.stringMatching(
      /^本回答使用了模拟样例[^\n]+\n\n.*数量是 5。?$/,
    ),
  });
  await workbench.run(randomUUID(), {
    ...action,
    text: '再说一遍这个实例的数量。',
  });
  expect(events.at(-1)).toMatchObject({
    kind: 'task.finished',
    status: 'completed',
    saved: false,
    answer: expect.stringMatching(
      /^本回答使用了模拟样例[^\n]+\n\n.*数量是 5。?$/,
    ),
  });
});
