import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { gunzipSync } from 'node:zlib';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createStoryIndex } from '@evidence/model-core';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import { ModelTransactionUnknownError } from '@evidence/model-io';
import { createHarnessTelemetry } from '@evidence/agent';
import {
  createEmptyDomainModel,
  digestCanonicalJson,
  type DomainModelDocument,
} from '@evidence/schema';
import { parseRequest, parseResult, type Method } from '@evidence/protocol';
import {
  MODELING_WORKBENCH_VERSION,
  ModelingBaseSchema,
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  ModelingWorkbenchSnapshotSchema,
  type ModelingBase,
  type ModelingExecuteResponse,
  type ModelingRef,
  type ModelingWorkbenchAction,
  type ModelingWorkbenchEvent,
} from '@evidence/protocol/modeling';
import { openEditor } from '../editor.js';
import { createRuntimeHost } from '../host.js';
import {
  createWorkspace,
  readWorkspaceSnapshot,
  workspaceFingerprint,
} from '../workspaces.js';
import { createModelingTask, type ModelingTaskResult } from './agent.js';
import { openModelingWorkbench, type ModelingWorkbench } from './workbench.js';
import { recordActivity, withToolActivity } from './workbenchActivity.js';

const roots = new Set<string>();
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
  await Promise.all(
    [...roots].map((root) => rm(root, { recursive: true, force: true })),
  );
  roots.clear();
});
async function workspace(procurement = false) {
  const root = await mkdtemp(join(tmpdir(), 'evidence-workbench-'));
  roots.add(root);
  const document = procurement
    ? (
        await readWorkspaceSnapshot(
          resolve(
            import.meta.dirname,
            '../../../evidence-model-core/tests/fixtures/acceptance/procurement',
          ),
        )
      ).document
    : createEmptyDomainModel({ name: '专栏工作台' });
  await createWorkspace(root, document, { githubWorkflows: false });
  return { root, document };
}
const seed = `const domain = Context("课程业务", {kind:"domain"})
Party("溪桥课堂", {domain:domain})`;
const assignments = `const domain = FindContext("课程业务")
const author = Person("陈老师", {domain:domain})
const writing = Context("课程创作", {kind:"pre_contract"})
const first = Role(writing, "约稿方", {kind:"party"})
Role(writing, "试写作者", {kind:"party"})
Assign(FindParty("溪桥课堂"), first)
Assign(author, FindRole(writing,"试写作者"))`;
const rename = 'Change(FindParty("溪桥课堂"),{label:"溪桥学院"})';
it('rejects a confirmed W prompt when its reviewed baseline is stale', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  let called = false;
  const workbench = await openModelingWorkbench(editor, {
    taskId,
    notify: (event) => events.push(event),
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
    prompt: () => ({
      async run() {
        called = true;
        return { status: 'completed' as const, answer: '不应执行' };
      },
    }),
  });
  cleanups.push(() => workbench.close());
  const snapshot = editor.snapshot();
  const expectedBase = {
    revision: snapshot.revision,
    digest: digestCanonicalJson(snapshot.document),
  };
  editor.edit({
    method: 'model.apply',
    params: {
      sessionId: editor.state().sessionId,
      expectedRevision: snapshot.revision,
      operationId: randomUUID(),
      operator: 'update_model_manifest',
      input: { name: '已变化的工作区' },
    },
  });
  await editor.flush();
  await workbench.run(randomUUID(), {
    kind: 'prompt',
    text: '确认这项故事修改',
    expectedBase,
  });
  expect(called).toBe(false);
  expect(
    events.findLast((event) => event.kind === 'task.blocked'),
  ).toMatchObject({
    reason: 'stale',
    code: 'selection.stale',
  });
});

it('publishes preserved invalid-answer gap and candidates without marking success', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root, { readOnly: true });
  cleanups.push(() => editor.close());
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const workbench = await openModelingWorkbench(editor, {
    taskId,
    notify: (event) => events.push(event),
    authorize: () => ({
      task: taskId,
      client: 'desktop',
      subject: 'owner',
      mode: 'R',
      contexts: 'all',
      createContexts: false,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    prompt: () => ({
      async run() {
        return {
          status: 'failed' as const,
          blocked: 'failed' as const,
          code: 'invalid_answer',
          answer: '缺付款日期',
          unresolved: ['缺付款日期'],
          candidates: ['按合同日期核对'],
        };
      },
    }),
  });
  cleanups.push(() => workbench.close());
  await workbench.run(randomUUID(), {
    kind: 'prompt',
    text: '核对付款日期',
  });
  expect(
    events.findLast((event) => event.kind === 'task.finished'),
  ).toMatchObject({
    status: 'failed',
    answer: '缺付款日期',
    unresolved: ['缺付款日期'],
    candidates: ['按合同日期核对'],
  });
});

const firstDraft = `${seed}
const sales = Context("购课", {kind:"contract"})
const buyer = Role(sales,"买方",{kind:"party"})
const seller = Role(sales,"卖方",{kind:"party"})
Assign(FindParty("溪桥课堂"),seller)
Assign(Person("小林",{domain:domain}),buyer)
const agreement = Contract(sales,"购课协议",{buyer:buyer,seller:seller,subject:Product("教材",{domain:domain}),amount:Integer()})
Require("金额为正", {kind:"precondition",event:"before_write",subject:agreement}, GreaterThan(agreement.amount, 0))
const flow = Story("签约",{context:sales,provenance:"simulation"})
const signed = Create(flow,agreement,{id:"signed",actor:buyer,target:seller,activity:"签约",asOf:"2026-08-10T09:00:00+08:00",values:{amount:50}})
Assume(signed,{impact:"high",category:"pricing_and_derivation",summary:"暂按场次计费",rationale:"以单次签约为示例",currentChoice:"场次计费",alternatives:[{id:"membership",label:"会员制",businessEffect:"改为周期结算"}]})
Dispute(signed,{title:"购课费用争议",challengerRole:"买方",claim:"核对应付费用",field:"amount",evidence:[{step:signed,evidenceLabel:"购课协议",field:"amount",explanation:"核对协议金额"}],verdict:"待核对"})`;

it('persists the repair-return intake as a simulated first story with the stated exclusions', async () => {
  const { root, document } = await workspace();
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const turnId = randomUUID();
  const operationId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const source =
    '客户送修两件器材，维修方在交接后 48 小时内返还已修器材。维修方不退备用机；缺件不签收。请用这个模拟样本生成第一版故事。';
  const intakeContext = '保留原文的否定和例外；演练标记 simulation。';
  let providerInput: { question: unknown; materials: unknown } | undefined;
  let proposal: unknown;
  let beforePublication: DomainModelDocument | undefined;
  const program = `const domain = Context("器材维修", {kind:"domain"})
const context = Context("维修返还", {kind:"contract"})
const customer = Role(context,"送修方",{kind:"party"})
const shop = Role(context,"维修方",{kind:"party"})
Assign(Party("演练客户",{domain:domain}),customer)
Assign(Party("演练维修店",{domain:domain}),shop)
const agreement = Contract(context,"器材维修协议",{buyer:customer,seller:shop,subject:Product("维修服务",{domain:domain}),id:{type:Id(),label:"维修协议编号"}})
const request = Request(agreement,"送修交接单",{responsible:customer,debtor:shop,id:{type:Id(),label:"交接单号"},units:{type:Integer(),label:"送修件数"}})
Deadline(request,{after:request.startedAt,within:Hours(48)})
const returned = Confirmation(request,"维修返还单",{responsible:shop,returnedUnits:{type:Integer(),label:"返还件数"}})
const signoff = Confirmation(returned,"客户签收单",{responsible:customer})
const flow = Story("维修返还",{context:context,provenance:"simulation"})
const signed = Create(flow,agreement,{id:"signed",actor:customer,target:shop,activity:"签约",asOf:"2026-08-10T09:00:00+08:00"})
const handed = Create(flow,request,{id:"handed",actor:customer,target:shop,activity:"送修",asOf:"2026-08-10T09:10:00+08:00",values:{units:2},basedOn:[signed]})
const receipt = Create(flow,returned,{id:"returned",actor:shop,target:customer,activity:"返还",narration:"维修方不退备用机；缺件不签收。",asOf:"2026-08-11T10:00:00+08:00",values:{returnedUnits:2},basedOn:[handed]})
Create(flow,signoff,{id:"accepted",actor:customer,target:shop,activity:"签收",asOf:"2026-08-11T10:15:00+08:00",basedOn:[receipt]})
const short = Counterexample(receipt,{id:"short-return",title:"缺件不签收",inputs:{returnedUnits:1}})
Require("齐件才能返还结单",{kind:"precondition",event:"before_write",subject:returned,counterexamples:[short]},Equal(returned.returnedUnits,request.units))`;
  const workbench = await openModelingWorkbench(editor, {
    taskId,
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
    prompt({ port }) {
      const agent = createModelingTask({
        port,
        taskId,
        pi: {
          async run({ input, call, signal }) {
            providerInput = {
              question: input.question,
              materials: input.materials,
            };
            const state = input.state;
            if (!state || typeof state !== 'object' || !('base' in state))
              throw Error('missing modeling base');
            proposal = await call(
              'execute',
              {
                operationId,
                program,
                base: ModelingBaseSchema.parse(state.base),
                description: '起草维修返还模拟故事',
                intent: 'apply',
              },
              operationId,
              signal,
            );
            beforePublication = (await readWorkspaceSnapshot(root)).document;
            return {
              stopReason: 'end_turn',
              text: JSON.stringify({
                answer: '首稿保留备用机与缺件例外。',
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
          const result = await agent.run(input);
          if (result.status !== 'completed') throw Error(result.status);
          return { status: 'completed', answer: result.answer.answer };
        },
      };
    },
  });
  cleanups.push(() => workbench.close());
  await workbench.run(turnId, { kind: 'prompt', text: source, intakeContext });
  expect(providerInput, JSON.stringify(events)).toEqual({
    question: source,
    materials: [intakeContext],
  });
  expect(proposal, JSON.stringify(proposal)).toMatchObject({
    status: 'previewed',
    committed: false,
  });
  expect(beforePublication).toEqual(document);
  const { document: saved } = await readWorkspaceSnapshot(root);
  expect(saved.stories).toMatchObject([
    { title: '维修返还', provenance: 'simulation' },
  ]);
  expect(saved.stories[0]?.scenes.flatMap(({ steps }) => steps)).toContainEqual(
    expect.objectContaining({ narration: '维修方不退备用机；缺件不签收。' }),
  );
  expect(
    saved.rules.find(({ label }) => label === '齐件才能返还结单'),
  ).toMatchObject({
    kind: 'precondition',
    trigger: { event: 'before_write' },
    counterexamples: [
      {
        title: '缺件不签收',
        atStepId: 'returned',
        inputs: { returned_units: 1 },
      },
    ],
  });
  expect(events.filter(({ kind }) => kind === 'model.committed')).toMatchObject(
    [
      {
        turnId,
        operationId,
        base: { revision: 1, digest: digestCanonicalJson(saved) },
      },
    ],
  );
  expect(events.at(-1)).toMatchObject({
    kind: 'task.finished',
    status: 'completed',
    saved: true,
  });
});

it('reports structured workspace uncertainty without inventing a write receipt for a read', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root, { readOnly: true });
  cleanups.push(() => editor.close());
  const taskId = randomUUID();
  const workbench = await openModelingWorkbench(editor, {
    taskId,
    notify: vi.fn(),
    authorize: () => ({
      task: taskId,
      client: 'desktop',
      subject: 'owner',
      mode: 'R',
      contexts: 'all',
      createContexts: false,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    prompt: () => ({
      async run() {
        throw new ModelTransactionUnknownError();
      },
    }),
  });
  cleanups.push(() => workbench.close());
  await workbench.run(randomUUID(), { kind: 'prompt', text: '核对业务模型' });
  const { events } = workbench.snapshot();
  const blocked = events.find((event) => event.kind === 'task.blocked');
  expect(blocked).toMatchObject({
    reason: 'failed',
    code: 'workspace.unknown',
  });
  expect(blocked).not.toHaveProperty('operationRef');
  expect(events.at(-1)).toMatchObject({
    kind: 'task.finished',
    status: 'failed',
    saved: false,
  });
});

it.each([undefined, 'new owner'])(
  'blocks a generation when the grant subject changes to %s',
  async (replacement) => {
    const { root } = await workspace();
    const editor = await openEditor(root, { readOnly: true });
    cleanups.push(() => editor.close());
    const taskId = randomUUID();
    const events: ModelingWorkbenchEvent[] = [];
    let subject: string | undefined = 'owner';
    const workbench = await openModelingWorkbench(editor, {
      taskId,
      authorize: () =>
        subject === undefined
          ? undefined
          : {
              task: taskId,
              client: 'desktop',
              subject,
              mode: 'R',
              contexts: 'all',
              createContexts: false,
              expires: Number.MAX_SAFE_INTEGER,
            },
      notify: (event) => events.push(event),
      prompt({ port }) {
        const task = createModelingTask({
          port,
          taskId,
          pi: {
            async run({ beforeGeneration }) {
              subject = replacement;
              expect(
                beforeGeneration({
                  attempt: 1,
                  modelId: 'fixture',
                  provider: 'fixture',
                  tools: [],
                  contextWindow: 16_000,
                  maxOutput: 512,
                  minOutput: 1,
                  input: {
                    instructions: 20,
                    tools: 10,
                    user: 5,
                    state: 5,
                    generation: 0,
                    model: 0,
                    guide: 0,
                  },
                }),
              ).toBe(0);
              return { stopReason: 'blocked' };
            },
            dispose: vi.fn().mockResolvedValue(undefined),
          },
        });
        return {
          async run(input) {
            const result = await task.run(input);
            if (result.status === 'failed' && result.reason === 'permission')
              return {
                status: 'failed',
                blocked: 'denied',
                code: result.reason,
              };
            throw Error(result.status);
          },
        };
      },
    });
    cleanups.push(() => workbench.close());
    await workbench.run(randomUUID(), { kind: 'prompt', text: '核对业务模型' });
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'task.blocked',
        reason: 'denied',
        code: 'permission',
      }),
    );
  },
);

it.each([
  'save',
  'save-replay-denied',
  'second-write',
  'parallel-write',
  'parallel-id-reuse',
  'invalid-answer',
  'cancel',
  'stale',
] as const)(
  'publishes a complete first draft at turn end only: %s',
  async (scenario) => {
    const { root, document } = await workspace();
    const editor = await openEditor(root);
    cleanups.push(() => editor.close(true));
    const before = await workspaceFingerprint(root);
    const taskId = randomUUID();
    const operationId = randomUUID();
    const cancel = new AbortController();
    const events: ModelingWorkbenchEvent[] = [];
    const outcomes: unknown[] = [];
    let savedReplay: ModelingTaskResult['replay'];
    let allowReplay = true;
    const workbench = await openModelingWorkbench(editor, {
      taskId,
      authorize: () => ({
        task: taskId,
        client: 'desktop',
        subject: 'owner',
        mode: 'W',
        contexts: allowReplay ? 'all' : [],
        createContexts: true,
        approver: 'owner',
        expires: Number.MAX_SAFE_INTEGER,
      }),
      notify(event) {
        events.push(event);
        if (
          scenario === 'save-replay-denied' &&
          event.kind === 'model.committed'
        )
          allowReplay = false;
      },
      prompt({ port }) {
        const agent = createModelingTask({
          port,
          taskId,
          pi: {
            async run(turn) {
              const { base } = turn.input.state as { base: ModelingBase };
              const execute = (id: string, program: string) =>
                turn.call(
                  'execute',
                  {
                    operationId: id,
                    program,
                    base,
                    description: '起草购课故事',
                    intent: 'apply',
                  },
                  id,
                  turn.signal,
                );
              const first = execute(operationId, firstDraft);
              const second = (id = randomUUID()) =>
                execute(id, 'Context("不得单独发布",{kind:"domain"})');
              const parallel =
                scenario === 'parallel-write'
                  ? second()
                  : scenario === 'parallel-id-reuse'
                    ? second(operationId)
                    : undefined;
              const staged = await first;
              outcomes.push(staged);
              outcomes.push(
                await workspaceFingerprint(root),
                editor.snapshot().checkpoints,
              );
              if (scenario === 'second-write') outcomes.push(await second());
              if (parallel) outcomes.push(await parallel);
              if (
                scenario.startsWith('save') ||
                scenario === 'invalid-answer'
              ) {
                const { replayTargets } = staged as {
                  replayTargets: { ref: ModelingRef }[];
                };
                outcomes.push(
                  await turn.call(
                    'rehearse',
                    {
                      mode: 'replay',
                      base,
                      ref: replayTargets[0]!.ref,
                    },
                    randomUUID(),
                    turn.signal,
                  ),
                );
              }
              if (scenario === 'cancel') cancel.abort();
              if (scenario === 'stale') {
                editor.edit({
                  method: 'model.apply',
                  params: {
                    sessionId: editor.state().sessionId,
                    expectedRevision: 0,
                    operationId: randomUUID(),
                    operator: 'update_model_manifest',
                    input: { name: '人工更新名称' },
                  },
                });
                await editor.flush();
              }
              return {
                stopReason: 'end_turn',
                text:
                  scenario === 'invalid-answer'
                    ? '{'
                    : JSON.stringify({
                        answer:
                          '购课协议示例包含金额规则，计费口径与争议仍待确认。',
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
            const result = await agent.run({
              ...input,
              signal: AbortSignal.any([input.signal, cancel.signal]),
            });
            savedReplay = result.replay;
            if (result.status === 'completed')
              return { status: 'completed', answer: result.answer.answer };
            if (result.status === 'paused' && result.reason === 'stale')
              return { status: 'blocked', blocked: 'stale' };
            return {
              status: result.status === 'cancelled' ? 'cancelled' : 'failed',
            };
          },
        };
      },
    });
    cleanups.push(() => workbench.close());
    await workbench.run(randomUUID(), {
      kind: 'prompt',
      text: scenario.startsWith('save')
        ? '起草购课业务并保存后正式回放'
        : '起草购课业务',
    });
    const commits = events.filter((event) => event.kind === 'model.committed');
    expect(outcomes.slice(0, 3)).toMatchObject([
      { status: 'previewed', committed: false },
      before,
      [],
    ]);
    if (scenario === 'second-write')
      expect(outcomes[3]).toMatchObject({
        status: 'denied',
        reason: 'turn.single_candidate',
      });
    if (scenario === 'parallel-write' || scenario === 'parallel-id-reuse')
      expect(outcomes[3]).toMatchObject({ status: 'write_in_progress' });
    if (scenario === 'stale') {
      expect(commits).toEqual([]);
      expect(
        events.findLast((event) => event.kind === 'task.blocked'),
      ).toMatchObject({ reason: 'stale' });
      expect((await readWorkspaceSnapshot(root)).document).toEqual({
        ...document,
        manifest: { ...document.manifest, name: '人工更新名称' },
      });
      return;
    }
    if (!scenario.startsWith('save')) {
      expect(commits).toEqual([]);
      if (scenario === 'invalid-answer') {
        expect(outcomes[3]).toMatchObject({ status: 'deferred' });
        expect(
          events.some((event) => event.kind === 'rehearsal.finished'),
        ).toBe(false);
      }
      expect(await workspaceFingerprint(root)).toBe(before);
      expect(editor.snapshot().checkpoints).toEqual([]);
      return;
    }
    expect(commits).toMatchObject([
      {
        operationId,
        base: { revision: 1 },
        storyChanges: {
          stories: 1,
          operations: 1,
        },
      },
    ]);
    expect(events.at(-1)).toMatchObject({
      kind: 'task.finished',
      status: 'completed',
      saved: true,
    });
    expect(events.filter((event) => event.kind === 'task.blocked')).toEqual([]);
    expect(editor.snapshot().checkpoints).toHaveLength(1);
    const commit = commits[0]!;
    expect(outcomes[3]).toMatchObject({ status: 'deferred' });
    const replay = events.findIndex(
      (event) => event.kind === 'rehearsal.finished',
    );
    if (scenario === 'save-replay-denied') {
      const scoped = ModelingWorkbenchSnapshotSchema.parse(
        workbench.snapshot(),
      );
      const retained = scoped.events.find(
        (event) => event.sequence === commit.sequence,
      );
      expect(retained).toMatchObject({
        kind: 'model.committed',
        checkpoint: commit.checkpoint,
      });
      expect(retained).not.toHaveProperty('storyChanges');
      expect(retained).not.toHaveProperty('rehearsals');
      allowReplay = true;
      expect(
        workbench
          .snapshot()
          .events.find((event) => event.sequence === commit.sequence),
      ).toEqual(commit);
      expect(savedReplay).toMatchObject({
        status: 'denied',
        reason: 'scope.denied',
      });
      expect(replay).toBeGreaterThan(events.indexOf(commit));
      const notRun = events[replay]!;
      expect(notRun).toMatchObject({
        mode: 'replay',
        verificationStatus: 'incomplete',
        passed: false,
        compiledCount: 0,
        totalCount: 0,
        gaps: [{ code: 'replay.denied', message: 'scope.denied' }],
      });
      expect(
        scoped.events.find(({ sequence }) => sequence === notRun.sequence),
      ).toEqual(notRun);
      expect(events.at(-1)).toMatchObject({
        kind: 'task.finished',
        saved: true,
        verified: false,
      });
      expect(
        (await readWorkspaceSnapshot(root)).document.stories,
      ).toMatchObject([{ title: '签约' }]);
      return;
    }
    expect(savedReplay).toMatchObject({
      status: 'ok',
      mode: 'replay',
      base: commit.base,
      provenance: 'simulation',
    });
    expect(replay).toBeGreaterThan(events.indexOf(commit));
    expect(events[replay]).toMatchObject({
      mode: 'replay',
      base: commit.base,
      verificationStatus: 'passed',
      passed: true,
      compiledCount: 1,
      totalCount: 1,
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'source.resolved',
        sources: expect.arrayContaining([
          expect.objectContaining({
            field: 'asOf',
            valueType: 'timestamp',
            value: '2026-08-10T09:00:00+08:00',
            provenance: 'simulation',
          }),
          expect.objectContaining({
            field: 'values.signed_at',
            fieldLabel: '发生时间',
            value: '2026-08-10T09:00:00+08:00',
            valueType: 'timestamp',
            provenance: 'simulation',
          }),
        ]),
      }),
    );
    expect(events.at(-1)).toMatchObject({
      kind: 'task.finished',
      saved: true,
      verified: true,
    });
    const savedDraft = (await readWorkspaceSnapshot(root)).document;
    expect(savedDraft).toMatchObject({
      stories: [{ title: '签约', provenance: 'simulation' }],
      rules: [{ label: '金额为正' }],
      assumptions: [{ status: 'ai_assumed', impact: 'high' }],
      disputes: [{ status: 'pending_review' }],
    });
    await workbench.run(randomUUID(), {
      kind: 'undo',
      checkpoint: { kind: 'checkpoint', id: commit.checkpoint.id },
      base: commit.base,
    });
    expect(events.at(-1)).toMatchObject({
      kind: 'task.finished',
      status: 'completed',
      saved: true,
    });
    const reopened = await openEditor(root, { readOnly: true });
    cleanups.push(() => reopened.close());
    expect(reopened.snapshot().document).toEqual(document);
    expect(reopened.snapshot()).toMatchObject({
      revision: 2,
      persistedRevision: 2,
    });
    editor.edit({
      method: 'checkpoint.restore',
      params: {
        checkpointId: commit.checkpoint.id,
        position: 'after',
        expectedRevision: 2,
        sessionId: editor.state().sessionId,
        operationId: randomUUID(),
      },
    });
    await editor.flush();
    expect((await readWorkspaceSnapshot(root)).document).toEqual(savedDraft);
  },
);

it('requires a separate decision to save a confirmed representation and never reuses it on a later edit', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const task = await openModelingWorkbench(editor, {
    taskId,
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
  });
  cleanups.push(() => task.close());
  const program = `${seed}\nconst editor = Person("小林", {domain:domain})\nconst c = Context("课程创作", {kind:"pre_contract"})\nconst role = Role(c,"约稿方",{kind:"party"})\nconst platform = FindParty("溪桥课堂")\nAssign(platform,role)\nRepresent(editor,platform,role)`;
  const submit = () =>
    task.run(randomUUID(), { kind: 'eml', program, intent: 'apply' });
  const card = () => {
    const event = events.findLast((event) => event.kind === 'task.blocked');
    if (!event?.proposal) throw Error(JSON.stringify(event));
    return event.proposal;
  };
  const original = await workspaceFingerprint(root);
  await submit();
  const facts = card();
  expect(facts.facts).toEqual([
    expect.stringMatching(/小林.*溪桥课堂.*课程创作.*约稿方/),
  ]);
  await task.decide({ ...facts, approved: true });
  const change = card();
  expect(change.facts).toBeUndefined();
  expect(change.proposalRef).not.toEqual(facts.proposalRef);
  expect(change.digest).not.toBe(facts.digest);
  expect(change.operationId).toBe(facts.operationId);
  await task.decide({ ...facts, approved: true });
  expect(await workspaceFingerprint(root)).toBe(original);
  expect(editor.snapshot().canUndo).toBe(false);
  await task.decide({ ...change, approved: false });
  expect(await workspaceFingerprint(root)).toBe(original);
  await submit();
  const retry = card();
  expect(retry.facts).toEqual(facts.facts);
  expect(retry.operationId).not.toBe(change.operationId);
  await task.decide({ ...retry, approved: true });
  await task.decide({ ...card(), approved: true });
  const { document } = await readWorkspaceSnapshot(root);
  expect(
    document.relationships.find((r) => r.kind === 'plays_role')
      ?.representativeRefs,
  ).toEqual([document.entities.find((e) => e.label === '小林')?.id]);
  expect(editor.snapshot().revision).toBe(1);
});

it('attributes a direct overlapping editor overwrite and saved checkpoint undo to their own modeling turns', async () => {
  const { root } = await workspace();
  const feedback: { kind: string; turnId: string }[] = [];
  const editor = await openEditor(root, {
    applied: (_state, event) => {
      if (event) feedback.push(event);
    },
  });
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const task = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'editor',
      mode: 'W',
      contexts: 'all',
      createContexts: true,
      approver: taskId,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify: (event) => events.push(event),
  });
  cleanups.push(() => task.close());
  async function apply(program: string) {
    const turnId = randomUUID();
    await task.run(turnId, { kind: 'eml', program, intent: 'apply' });
    const blocked = events.findLast(
      (event) => event.turnId === turnId && event.kind === 'task.blocked',
    );
    if (blocked?.kind === 'task.blocked' && blocked.proposal)
      await task.decide({ ...blocked.proposal, approved: true });
    const committed = events.findLast(
      (event) => event.turnId === turnId && event.kind === 'model.committed',
    );
    if (committed?.kind !== 'model.committed')
      throw Error('Expected an actual saved modeling checkpoint');
    return committed.checkpoint.id;
  }
  const mutation = () => ({
    sessionId: editor.state().sessionId,
    expectedRevision: editor.state().revision,
    operationId: randomUUID(),
  });
  const renameManually = (name: string) =>
    editor.edit({
      method: 'model.apply',
      params: {
        ...mutation(),
        operator: 'update_model_manifest',
        input: { name },
      },
    });
  await apply(seed);
  const overwritten = await apply(rename);
  const entity = editor
    .snapshot()
    .document.entities.find(({ label }) => label === '溪桥学院');
  if (!entity) throw Error('Expected the modeling change');
  editor.edit({
    method: 'model.apply',
    params: {
      ...mutation(),
      operator: 'upsert_entities',
      input: { entities: [{ ref: entity.id, label: '人工名称' }] },
    },
  });
  expect(feedback).toEqual([
    { kind: 'overwrite_ai_write', turnId: overwritten },
  ]);
  const untouched = await apply(
    'Change(FindParty("人工名称"),{label:"溪桥学堂"})',
  );
  renameManually('没有改动参与方');
  expect(feedback).toHaveLength(1);
  editor.edit({ method: 'model.undo', params: mutation() });
  editor.edit({ method: 'model.undo', params: mutation() });
  expect(feedback).toEqual([
    { kind: 'overwrite_ai_write', turnId: overwritten },
    { kind: 'undo_ai_write', turnId: untouched },
  ]);
});

it('counts a source operation once even when a scene is repeated', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const task = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'desktop-modeler',
      mode: 'W',
      contexts: 'all',
      approver: taskId,
      createContexts: true,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify: (event) => events.push(event),
  });
  cleanups.push(() => task.close());
  await task.run(randomUUID(), {
    kind: 'eml',
    intent: 'apply',
    program: `${firstDraft}
const visitor = Role(domain, "访客", {kind:"party"})
const course = Resource("课程", {domain:domain, access:[{operation:"list",scope:"public"}],fields:{name:Text()}})
const browse = Story("选课", {context:domain, root:course})
Read(browse, course, {cardinality:"many",id:"list", actor:visitor, activity:"浏览课程", scope:"public"})
const purchase = Story("小林购课", {provenance:"simulation"})
Call(purchase, browse, {id:"visit"})
Narrate(purchase, {id:"pause", text:"小林想再考虑一天。"})
Call(purchase, browse, {id:"return"})
Call(purchase, flow, {id:"buy"})`,
  });
  expect(
    events.find((event) => event.kind === 'model.committed'),
  ).toMatchObject({
    storyChanges: {
      stories: 3,
      operations: 2,
    },
    rehearsals: expect.arrayContaining([
      expect.objectContaining({
        title: '小林购课',
        verificationStatus: 'passed',
        totalCount: 3,
      }),
    ]),
  });
  expect(
    events.find((e) => e.kind === 'task.activity' && e.status === 'completed'),
  ).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({
        operator: 'author_sources',
        label: '编排故事',
        detail: '小林购课',
      }),
      expect.objectContaining({
        operator: 'author_sources',
        label: '编排故事',
        detail: '选课',
      }),
      expect.objectContaining({ label: '编排故事', detail: '签约' }),
    ]),
  });
});

it('previews separately, repairs an actual invalid working draft and shares hand-edit history and durable undo', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const task = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'desktop-modeler',
      mode: 'W',
      contexts: 'all',
      approver: taskId,
      createContexts: true,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify: (event) => events.push(event),
  });
  cleanups.push(() => task.close());
  const apply = (program: string, intent: 'preview' | 'apply' = 'apply') =>
    task.run(randomUUID(), { kind: 'eml', program, intent });
  const before = await workspaceFingerprint(root);
  await apply(seed, 'preview');
  expect(
    events.find((e) => e.kind === 'task.activity' && e.status === 'completed'),
  ).toMatchObject({
    outcome: 'previewed',
    detail: '预检完成，未保存',
    items: [
      { category: 'write', operator: 'create', detail: '课程业务' },
      { category: 'write', detail: '溪桥课堂' },
    ],
  });
  expect(events.some((e) => e.kind === 'model.committed')).toBe(false);
  expect(await workspaceFingerprint(root)).toBe(before);
  expect(editor.snapshot().canUndo).toBe(false);

  await apply(seed);
  const seeded = await workspaceFingerprint(root);
  const published = events.find((event) => event.kind === 'model.committed');
  const entity = published?.changes.find(
    (ref) => published.locations?.[ref.id]?.title === '溪桥课堂',
  );
  if (!published || !entity) throw Error('Missing committed party');
  expect(await task.locate(published.base, entity, 'change')).toMatchObject({
    kind: 'entity',
    title: '溪桥课堂',
  });
  expect(await task.locate(published.base, entity, 'other')).toBeUndefined();
  expect(seeded).not.toBe(before);
  await apply(assignments.replace('writing,"试写作者"', 'writing,"失踪作者"'));
  const invalid = events.findLast((event) => event.kind === 'task.blocked');
  expect(invalid).toMatchObject({
    reason: 'invalid',
    diagnostics: [{ line: 7 }],
  });
  if (!invalid?.operationId) throw Error('missing rejected operation');
  expect(
    events.findLast((event) => event.kind === 'task.activity'),
  ).toMatchObject({
    outcome: 'invalid',
    operationId: invalid.operationId,
  });
  expect(await workspaceFingerprint(root)).toBe(seeded);
  await task.run(randomUUID(), {
    kind: 'repair',
    edits: [{ find: '失踪作者', replace: '试写作者' }],
  });
  const latest = events.at(-1);
  const repaired = events.filter((event) => event.turnId === latest?.turnId);
  const operations = repaired.find(
    (e) => e.kind === 'task.activity' && e.status === 'completed',
  );
  expect(operations).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ category: 'read', detail: '溪桥课堂' }),
      expect.objectContaining({
        category: 'write',
        operator: 'link',
        detail: '溪桥课堂 担任 约稿方',
      }),
      expect.objectContaining({
        category: 'write',
        detail: '陈老师 担任 试写作者',
      }),
    ]),
  });
  const highImpact = repaired.findLast(
    (event) => event.kind === 'task.blocked' && event.reason === 'approval',
  );
  if (highImpact?.kind === 'task.blocked' && highImpact.proposal) {
    await task.decide({ ...highImpact.proposal, approved: true });
  }
  expect(events.at(-1), JSON.stringify(repaired)).toMatchObject({
    status: 'completed',
    saved: true,
  });
  const commit = events.findLast((event) => event.kind === 'model.committed');
  if (!commit || commit.checkpoint.kind !== 'checkpoint')
    throw Error('missing checkpoint');
  expect(editor.snapshot()).toMatchObject({
    revision: 2,
    persistedRevision: 2,
    canUndo: true,
  });
  expect(
    (await readWorkspaceSnapshot(root)).document.relationships.filter(
      (edge) => edge.kind === 'plays_role',
    ),
  ).toHaveLength(2);
  const edit = (name: string) =>
    editor.edit({
      method: 'model.apply',
      params: {
        sessionId: editor.state().sessionId,
        operationId: randomUUID(),
        expectedRevision: editor.state().revision,
        operator: 'update_model_manifest',
        input: { name },
      },
    });
  edit('人工更新名称');
  await task.run(randomUUID(), {
    kind: 'undo',
    checkpoint: { kind: 'checkpoint', id: commit.checkpoint.id },
    base: commit.base,
  });
  expect(
    events.findLast((event) => event.kind === 'task.blocked'),
  ).toMatchObject({ reason: 'stale' });
  editor.edit({
    method: 'model.undo',
    params: {
      sessionId: editor.state().sessionId,
      operationId: randomUUID(),
      expectedRevision: 3,
    },
  });
  editor.edit({
    method: 'model.undo',
    params: {
      sessionId: editor.state().sessionId,
      operationId: randomUUID(),
      expectedRevision: 4,
    },
  });
  await editor.flush();
  expect(await workspaceFingerprint(root)).toBe(seeded);
  expect((await readWorkspaceSnapshot(root)).document.relationships).toEqual(
    [],
  );
  const reopened = await openEditor(root, { readOnly: true });
  cleanups.push(() => reopened.close());
  expect(reopened.snapshot()).toMatchObject({
    canUndo: false,
    revision: 3,
    persistedRevision: 3,
  });
  expect(
    await task.port.call('inspect', {
      view: 'operation',
      ref: { kind: 'operation', id: commit.operationId },
    }),
  ).toMatchObject({
    data: { receipt: { status: 'committed', base: commit.base } },
  });
  expect(task.snapshot().events.map(({ sequence }) => sequence)).toEqual(
    events.map((_, index) => index + 1),
  );
});

it.each([true, false])(
  'only a linked preview completes a failed draft (linked: %s)',
  async (linked) => {
    const { root } = await workspace();
    const editor = await openEditor(root);
    cleanups.push(() => editor.close(true));
    const taskId = randomUUID();
    const events: ModelingWorkbenchEvent[] = [];
    const attempt = randomUUID();
    const repair = randomUUID();
    const task = await openModelingWorkbench(editor, {
      taskId,
      authorize: () => ({
        task: taskId,
        client: taskId,
        subject: 'desktop-modeler',
        mode: 'W',
        contexts: 'all',
        createContexts: true,
        expires: Number.MAX_SAFE_INTEGER,
      }),
      notify: (event) => events.push(event),
      prompt: ({ port }) => ({
        async run({ signal }) {
          const state = ModelingGetStateResponseSchema.parse(
            await port.call('get_state', {}, signal),
          );
          if (state.status !== 'ok') throw Error('missing baseline');
          const request = {
            base: state.base,
            intent: 'preview',
            description: '预检课程业务',
          };
          const failed = ModelingExecuteResponseSchema.parse(
            await port.call(
              'execute',
              {
                ...request,
                operationId: attempt,
                program: seed.replace('domain:domain', 'domain:missingDomain'),
              },
              signal,
            ),
          );
          if (failed.status !== 'invalid')
            throw Error('expected a repairable draft');
          const preview = await port.call(
            'execute',
            {
              ...request,
              operationId: repair,
              ...(linked
                ? {
                    editId: failed.editId,
                    editVersion: failed.editVersion,
                    edits: [
                      {
                        find: 'domain:missingDomain',
                        replace: 'domain:domain',
                      },
                    ],
                  }
                : { program: seed }),
            },
            signal,
          );
          expect(preview).toMatchObject({
            status: 'previewed',
            operationId: repair,
          });
          return { status: 'completed', answer: '已核对课程业务。' };
        },
      }),
    });
    cleanups.push(() => task.close());
    const before = await workspaceFingerprint(root);
    await task.run(randomUUID(), { kind: 'prompt', text: '预检课程业务' });
    expect(events.filter(({ kind }) => kind !== 'task.activity')).toEqual([
      expect.objectContaining({ kind: 'task.started' }),
      expect.objectContaining({
        kind: 'task.blocked',
        reason: 'invalid',
        operationId: attempt,
      }),
      expect.objectContaining({ kind: 'draft.checked', operationId: repair }),
      expect.objectContaining({
        kind: 'task.finished',
        status: linked ? 'completed' : 'blocked',
        saved: false,
      }),
    ]);
    expect(await workspaceFingerprint(root)).toBe(before);
  },
);
it('keeps a failed EML precheck read-only through retries, recovery and approval', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const task = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'desktop-modeler',
      mode: 'W',
      contexts: 'all',
      approver: taskId,
      createContexts: true,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify: vi.fn(),
  });
  cleanups.push(() => task.close());
  async function run(action: ModelingWorkbenchAction) {
    const turnId = randomUUID();
    await task.run(turnId, action);
    return task.snapshot().events.filter((event) => event.turnId === turnId);
  }
  await run({
    kind: 'eml',
    program: `${seed}\nContext("闲置目录",{kind:"pre_contract"})`,
    intent: 'apply',
  });
  const before = await workspaceFingerprint(root);
  const preview = await run({
    kind: 'eml',
    program: 'Remove(FindContext("错误目录"))',
    intent: 'preview',
  });
  expect(preview.find((e) => e.kind === 'task.blocked')).toMatchObject({
    reason: 'invalid',
  });
  const edits = [{ find: '错误目录', replace: '闲置目录' }];
  const escalation = await run({ kind: 'repair', edits, intent: 'apply' });
  expect(escalation.find((e) => e.kind === 'task.blocked')).toMatchObject({
    reason: 'stale',
  });
  const missed = await run({
    kind: 'repair',
    intent: 'preview',
    edits: [{ find: '不存在', replace: '闲置目录' }],
  });
  expect(missed.find((e) => e.kind === 'task.blocked')).toMatchObject({
    diagnostics: [{ code: 'patch.matches' }],
  });
  const repaired = await run({ kind: 'repair', edits });
  expect(repaired[0]).toMatchObject({
    kind: 'task.started',
    emlIntent: 'preview',
  });
  const checked = repaired.find((e) => e.kind === 'draft.checked');
  if (!checked) throw Error('Expected a preview of the removal');
  expect(checked.diff).toContainEqual(
    expect.objectContaining({ kind: 'removed' }),
  );
  expect(repaired.findLast((e) => e.kind === 'task.activity')).toMatchObject({
    category: 'check',
    outcome: 'previewed',
  });
  expect(repaired.at(-1)).toMatchObject({ status: 'completed', saved: false });
  expect(
    repaired.some(
      (e) => e.kind === 'task.blocked' || e.kind === 'model.committed',
    ),
  ).toBe(false);
  expect(await workspaceFingerprint(root)).toBe(before);
  expect(editor.snapshot().revision).toBe(1);
  const apply = {
    kind: 'eml',
    program: 'Remove(FindContext("闲置目录"))',
    intent: 'apply',
  } as const;
  const stale = await run({
    ...apply,
    expectedBase: { ...checked.base, revision: 0 },
  });
  expect(stale.find((e) => e.kind === 'task.blocked')).toMatchObject({
    reason: 'stale',
    code: 'eml.baseline_changed',
  });
  const submitted = await run({ ...apply, expectedBase: checked.base });
  const proposal = submitted.find((e) => e.kind === 'task.blocked')?.proposal;
  if (!proposal) throw Error('Expected approval only after submission');
  expect(proposal.operationId).not.toBe(checked.operationId);
  expect(await workspaceFingerprint(root)).toBe(before);
  await task.decide({ ...proposal, approved: true });
  expect(task.snapshot().events.at(-1)).toMatchObject({
    status: 'completed',
    saved: true,
  });
  expect(editor.snapshot().revision).toBe(2);
});

it('keeps proposals read-only to tools and revokes an old version after concurrent manual editing', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const task = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'desktop-modeler',
      mode: 'W',
      contexts: 'all',
      approver: taskId,
      createContexts: true,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify: (event) => events.push(event),
  });
  cleanups.push(() => task.close());
  const apply = (program: string) =>
    task.run(randomUUID(), { kind: 'eml', program, intent: 'apply' });
  await apply(`${seed}\nContext("闲置目录",{kind:"pre_contract"})`);
  const removal = 'Remove(FindContext("闲置目录"))';
  await apply(removal);
  function card() {
    const event = events.findLast(
      (item) => item.kind === 'task.blocked' && item.reason === 'approval',
    );
    if (event?.kind !== 'task.blocked' || !event.proposal)
      throw Error('no proposal');
    return event.proposal;
  }
  const first = card();
  expect(first.diff).toContainEqual(
    expect.objectContaining({
      kind: 'removed',
      before: expect.objectContaining({ label: '闲置目录' }),
    }),
  );
  expect(await task.port.call('review', { view: 'pending' })).toMatchObject({
    data: { items: [{ ref: first.proposalRef }] },
  });
  expect(
    await task.port.call('review', { view: 'impact', ref: first.proposalRef }),
  ).toMatchObject({ status: 'ok', data: { items: first.impact } });
  await expect(
    task.port.call('review', {
      view: 'decision',
      ref: first.proposalRef,
      decision: 'approved',
    }),
  ).rejects.toThrow();
  await task.decide({ ...first, approved: false });
  expect(
    await task.port.call('review', {
      view: 'decision',
      ref: first.proposalRef,
    }),
  ).toMatchObject({ data: { decision: 'rejected' } });
  await apply(removal);
  const stale = card();
  editor.edit({
    method: 'model.apply',
    params: {
      sessionId: editor.state().sessionId,
      operationId: randomUUID(),
      expectedRevision: 1,
      operator: 'update_model_manifest',
      input: { name: '另一窗口人工编辑' },
    },
  });
  await task.decide({ ...stale, approved: true });
  expect(
    events.findLast((event) => event.kind === 'task.blocked'),
  ).toMatchObject({ reason: 'stale' });
  expect(
    (await readWorkspaceSnapshot(root)).document.entities.some(
      ({ label }) => label === '闲置目录',
    ),
  ).toBe(true);
  await apply(removal);
  const approved = card();
  await task.decide({ ...approved, approved: true });
  expect(
    await task.port.call('review', {
      view: 'decision',
      ref: approved.proposalRef,
    }),
  ).toMatchObject({ data: { decision: 'approved' } });
  expect(editor.snapshot().revision).toBe(3);
});

it('exports one metadata-only trace per turn with discrete compile, preflight, approval wait and durable publication spans', async () => {
  const { root } = await workspace();
  const exported: {
    name: string;
    traceId: string;
    parentSpanId: string;
    spanId: string;
    startTimeUnixNano: string;
    endTimeUnixNano: string;
    attributes: {
      key: string;
      value: { stringValue?: string; intValue?: string; doubleValue?: number };
    }[];
  }[] = [];
  const server = createServer(async (request, response) => {
    const bytes = await buffer(request);
    const body = JSON.parse(
      (request.headers['content-encoding'] === 'gzip'
        ? gunzipSync(bytes)
        : bytes
      ).toString(),
    ) as {
      resourceSpans: { scopeSpans: { spans: typeof exported }[] }[];
    };
    for (const { scopeSpans } of body.resourceSpans)
      for (const { spans } of scopeSpans) exported.push(...spans);
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  cleanups.push(async () => {
    const closed = once(server, 'close');
    server.close();
    await closed;
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('no endpoint');
  const telemetry = await createHarnessTelemetry({
    LANGFUSE_BASE_URL: `http://127.0.0.1:${address.port}`,
    LANGFUSE_PUBLIC_KEY: 'pk-lf-workbench-test',
    LANGFUSE_SECRET_KEY: 'sk-lf-workbench-test',
    EVIDENCE_OTEL_CAPTURE_CONTENT: '1',
  });
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID(),
    turnId = randomUUID();
  let proposal: Extract<
    ModelingWorkbenchEvent,
    { kind: 'task.blocked' }
  >['proposal'];
  let approveEach = false;
  const task = await openModelingWorkbench(editor, {
    telemetry,
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'desktop-modeler',
      mode: 'W',
      contexts: 'all',
      approver: taskId,
      createContexts: true,
      approveEach,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify(event) {
      if (event.kind === 'task.blocked' && event.proposal)
        proposal = event.proposal;
    },
  });
  cleanups.push(() => task.close());
  try {
    await task.run(randomUUID(), {
      kind: 'eml',
      program: seed,
      intent: 'apply',
    });
    approveEach = true;
    await task.run(turnId, { kind: 'eml', program: rename, intent: 'apply' });
    if (!proposal) throw Error('missing proposal');
    await task.decide({ ...proposal, approved: true });
  } finally {
    await telemetry.shutdown();
  }
  expect(
    exported.filter(({ name }) => name === 'invoke_agent evidence-pi'),
  ).toHaveLength(2);
  const attribute = (span: (typeof exported)[number], key: string) =>
    span.attributes.find((attr) => attr.key === key)?.value;
  const traced = exported.find(
    (span) =>
      span.name === 'invoke_agent evidence-pi' &&
      attribute(span, 'evidence.turn.id')?.stringValue === turnId,
  );
  if (!traced)
    throw Error(
      JSON.stringify(
        exported.map(({ name, attributes }) => [
          name,
          attributes.map(({ key }) => key),
        ]),
      ),
    );
  const children = exported.filter(
    ({ parentSpanId, traceId }) =>
      parentSpanId === traced.spanId && traceId === traced.traceId,
  );
  expect(children.map(({ name }) => name)).toEqual([
    'compile',
    'preflight',
    'approval_wait',
    'commit',
  ]);
  for (const [index, span] of children.entries()) {
    expect(BigInt(span.endTimeUnixNano)).toBeGreaterThanOrEqual(
      BigInt(span.startTimeUnixNano),
    );
    if (index > 0)
      expect(BigInt(span.startTimeUnixNano)).toBeGreaterThanOrEqual(
        BigInt(children[index - 1]!.endTimeUnixNano),
      );
    expect(attribute(span, 'evidence.operation.id')?.stringValue).not.toBe(
      proposal.operationId,
    );
  }
  expect(
    attribute(traced, 'evidence.workbench.first_visible_ms'),
  ).toBeDefined();
  expect(attribute(traced, 'evidence.workbench.first_write_ms')).toBeDefined();
  expect(
    attribute(traced, 'evidence.workbench.approval_wait_ms'),
  ).toBeDefined();
  expect(JSON.stringify(exported)).not.toMatch(
    /溪桥课堂|溪桥学院|课程业务|workbench-/,
  );
});

it.each(['invalid', 'facts'] as const)(
  'lets Agent submit a fresh edit after a manual preview blocked on %s',
  async (reason) => {
    const needsFacts = reason === 'facts';
    const answer = '第二位叫小李。';
    const first = `const domain = FindContext("课程业务")\nPerson("小林", {domain:domain})`;
    const { root } = await workspace();
    const editor = await openEditor(root);
    cleanups.push(() => editor.close(true));
    const taskId = randomUUID();
    const events: ModelingWorkbenchEvent[] = [];
    const task = await openModelingWorkbench(editor, {
      taskId,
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
      prompt({ port }) {
        const agent = createModelingTask({
          port,
          taskId,
          pi: {
            async run({ input, call, toolAttempt, signal }) {
              expect(input.draft).toBeUndefined();
              expect(JSON.stringify(input)).not.toContain('缺失主体');
              if (needsFacts && input.question === answer)
                return { stopReason: 'blocked' };
              if (needsFacts) expect(input.userSupplement).toBe(answer);
              const { base } = input.state as { base: ModelingBase };
              const operationId = randomUUID();
              toolAttempt('execute', operationId);
              expect(
                await call(
                  'execute',
                  {
                    base,
                    operationId,
                    intent: 'apply',
                    description: '更新平台名称',
                    program: needsFacts
                      ? `${first}\nPerson("小李", {domain:domain})\n${rename}`
                      : rename,
                  },
                  operationId,
                  signal,
                ),
              ).toMatchObject({ status: 'previewed' });
              return {
                stopReason: 'end_turn',
                text: JSON.stringify({
                  answer: '拟更新平台名称。',
                  citations: [],
                  unresolved: [],
                }),
              };
            },
            dispose: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
          },
        });
        return {
          async run(input) {
            const result = await agent.run(input);
            return {
              status:
                result.status === 'completed'
                  ? 'completed'
                  : result.status === 'paused'
                    ? 'blocked'
                    : 'failed',
            };
          },
        };
      },
    });
    cleanups.push(() => task.close());
    await task.run(randomUUID(), {
      kind: 'eml',
      program: seed,
      intent: 'apply',
    });
    const before = await workspaceFingerprint(root);
    const manualTurn = randomUUID();
    await task.run(manualTurn, {
      kind: 'eml',
      program: needsFacts
        ? `${first}\nPerson("小林", {domain:domain})`
        : 'FindParty("缺失主体")',
      intent: 'preview',
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        turnId: manualTurn,
        kind: 'task.blocked',
        reason,
        ...(needsFacts
          ? { questions: [expect.stringContaining('小林')] }
          : {
              diagnostics: [
                expect.objectContaining({ code: 'participant.notFound' }),
              ],
            }),
      }),
    );
    if (needsFacts)
      await task.run(
        randomUUID(),
        { kind: 'prompt', text: answer },
        { trustedUserInput: true },
      );
    const promptTurn = randomUUID();
    await task.run(promptTurn, {
      kind: 'prompt',
      text: '把溪桥课堂改名为溪桥学院并保存。',
    });
    expect(
      events.findLast(({ turnId }) => turnId === promptTurn),
    ).toMatchObject({
      kind: 'task.finished',
      status: 'completed',
      saved: true,
    });
    expect(await workspaceFingerprint(root)).not.toBe(before);
    const saved = (await readWorkspaceSnapshot(root)).document.entities;
    expect(saved).toContainEqual(
      expect.objectContaining({ label: '溪桥学院' }),
    );
    if (needsFacts)
      expect(saved.map(({ label }) => label)).toEqual(
        expect.arrayContaining(['小林', '小李']),
      );
  },
);

it.each([
  'untrusted',
  'new diagnostic',
  'corrected patch',
  'manual patch',
  'resumed patch',
] as const)(
  'resumes an agent draft only on a trusted follow-up: %s',
  async (scenario) => {
    const trusted = scenario !== 'untrusted';
    const newDiagnostic = scenario === 'new diagnostic';
    const manual = scenario === 'manual patch';
    const resume = scenario === 'resumed patch';
    const ambiguousPatch = scenario === 'corrected patch' || manual || resume;
    const { root } = await workspace();
    const person = 'Person("小林", {domain:domain})';
    const otherPerson = 'Person("小李", {domain:domain})';
    const ambiguity = `${person}\n${person}`;
    const supplement = '第二位叫小李。';
    const continueText = '按刚才补充的信息继续。';
    const replacePlatform = `${rename}\nRemove(FindContext("闲置目录"))`;
    const retryText = '拒绝了上一版，按已确认的信息重新提交。';
    const edits = [
      {
        find: ambiguity,
        replace: `${person}\n${otherPerson}`,
      },
    ];
    const invalidRole = 'Role(domain,"外部机构",{kind:"third_party"})\n';
    let autoRetry: object | undefined;
    const runtime = createRuntimeHost(vi.fn(), {
      modelingApprovals: trusted,
      modelingPrompt({ port, taskId }) {
        const task = createModelingTask({
          port,
          taskId,
          pi: {
            async run({ input, call, signal, toolAttempt }) {
              const { base } = input.state as { base: ModelingBase };
              const execute = (change: object) => {
                const operationId = randomUUID();
                toolAttempt('execute', operationId);
                return call(
                  'execute',
                  {
                    base,
                    operationId,
                    intent: 'apply',
                    description: '登记经办人并修改平台名称',
                    ...change,
                  },
                  operationId,
                  signal,
                );
              };
              const draft = input.draft as
                | {
                    id: string;
                    version: number;
                    program: string;
                    userSupplement?: string;
                  }
                | undefined;
              if (input.question === supplement) {
                if (!draft) throw Error('Missing draft in Pi input');
                const target = { editId: draft.id, editVersion: draft.version };
                if (ambiguousPatch) {
                  for (let attempt = 0; attempt < (resume ? 2 : 1); attempt++) {
                    expect(
                      await execute({
                        ...target,
                        edits: [{ find: person, replace: otherPerson }],
                      }),
                    ).toMatchObject({
                      status: 'invalid',
                      ...target,
                      diagnostics: [{ code: 'patch.matches', matches: 2 }],
                    });
                  }
                  if (manual || resume) return { stopReason: 'blocked' };
                }
                const answer = (await execute({
                  ...target,
                  edits: newDiagnostic
                    ? [
                        ...edits,
                        { find: rename, replace: invalidRole + rename },
                      ]
                    : edits,
                })) as ModelingExecuteResponse;
                expect(answer).toMatchObject(
                  newDiagnostic
                    ? { status: 'invalid', editVersion: draft.version + 1 }
                    : { status: 'needs_approval' },
                );
              } else if (input.question === continueText) {
                if (!draft) throw Error('Missing draft in resumed Pi input');
                const target = { editId: draft.id, editVersion: draft.version };
                if (resume) {
                  expect(draft.program).toContain(ambiguity);
                  const name = /^第二位叫(.+)。$/.exec(
                    draft.userSupplement ?? '',
                  )?.[1];
                  if (!name) throw Error('Missing user supplement in Pi input');
                  expect(
                    await execute({
                      ...target,
                      edits: [
                        {
                          find: ambiguity,
                          replace: `${person}\nPerson(${JSON.stringify(name)}, {domain:domain})`,
                        },
                      ],
                    }),
                  ).toMatchObject({ status: 'needs_approval' });
                } else {
                  expect(JSON.stringify(input)).not.toContain(supplement);
                  expect(draft.program).toContain(otherPerson);
                  expect(
                    await execute({
                      ...target,
                      edits: [{ find: invalidRole, replace: '' }],
                    }),
                  ).toMatchObject({ status: 'needs_approval' });
                }
              } else if (input.question === retryText) {
                expect(input.draft).toBeUndefined();
                expect(JSON.stringify(input)).not.toContain(supplement);
                expect(
                  await execute({
                    program: `const domain = FindContext("课程业务")\n${edits[0]!.replace}\n${replacePlatform}`,
                  }),
                ).toMatchObject({ status: 'needs_approval' });
              } else {
                const result = (await execute({
                  program: `const domain = FindContext("课程业务")\n${ambiguity}\n${replacePlatform}`,
                })) as ModelingExecuteResponse;
                if (result.status !== 'needs_facts') throw Error(result.status);
                autoRetry = await execute({
                  editId: result.editId,
                  editVersion: result.editVersion,
                  edits,
                });
              }
              return { stopReason: 'blocked' };
            },
            dispose: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
          },
        });
        return {
          async run(input) {
            const result = await task.run(input);
            return {
              status: result.status === 'paused' ? 'blocked' : 'failed',
            };
          },
        };
      },
    });
    cleanups.push(() => runtime.shutdown(true));
    const request = async (method: Method, params: Record<string, unknown>) => {
      const parsed = parseRequest(method, params);
      return parseResult(await runtime.handle(parsed), parsed);
    };
    const { sessionId } = await request('workspace.open', { root });
    const scope = { sessionId, clientId: randomUUID(), taskId: randomUUID() };
    const snapshot = async () =>
      ModelingWorkbenchSnapshotSchema.parse(
        (await request('modeling.snapshot', scope)).data,
      );
    async function start(action: ModelingWorkbenchAction) {
      const turnId = randomUUID();
      await request('modeling.start', {
        ...scope,
        version: MODELING_WORKBENCH_VERSION,
        mode: 'W',
        turnId,
        action,
      });
      return vi.waitFor(async () => {
        const current = await snapshot();
        const events = current.events.filter(
          (event) => event.turnId === turnId,
        );
        expect(current.active).toBe(false);
        expect(events.at(-1)?.kind).toBe('task.finished');
        return events;
      });
    }
    const saved = (events: readonly ModelingWorkbenchEvent[]) => {
      const commit = events.findLast(
        (event) => event.kind === 'model.committed',
      );
      if (!commit) throw Error('Missing saved workbench checkpoint');
      return commit;
    };
    const seeded = saved(
      await start({
        kind: 'eml',
        program: `${seed}\nContext("闲置目录", {kind:"pre_contract"})`,
        intent: 'apply',
      }),
    );
    const before = await workspaceFingerprint(root);
    const initial = await start({
      kind: 'prompt',
      text: '登记两位经办人并更新平台名称。',
    });
    expect(
      initial.findLast((event) => event.kind === 'task.blocked'),
    ).toMatchObject({
      reason: 'facts',
      questions: [expect.stringContaining('小林')],
    });
    expect(autoRetry).toEqual({ status: 'stopped' });
    if (trusted) await start({ kind: 'prompt', text: ' ' });
    const retry = await start({ kind: 'repair', edits });
    expect(
      retry.findLast((event) => event.kind === 'task.blocked'),
    ).toMatchObject({
      reason: 'facts',
    });
    let resumed = await start({ kind: 'prompt', text: supplement });
    if (manual) resumed = await start({ kind: 'repair', edits });
    if (resume || newDiagnostic) {
      const failures = resumed.filter((event) => event.kind === 'task.blocked');
      if (resume)
        expect(failures.map((event) => event.diagnostics?.[0]?.code)).toEqual([
          'patch.matches',
          'patch.matches',
        ]);
      else expect(failures).toMatchObject([{ reason: 'invalid' }]);
      resumed = await start({ kind: 'prompt', text: continueText });
    }
    const blocked = resumed.findLast((event) => event.kind === 'task.blocked');
    expect(await workspaceFingerprint(root)).toBe(before);
    if (!trusted) {
      expect(blocked).toMatchObject({ reason: 'facts' });
      return;
    }

    expect(blocked).toMatchObject({
      reason: 'approval',
      proposal: {
        diff: expect.arrayContaining([
          expect.objectContaining({ before: '溪桥课堂', after: '溪桥学院' }),
        ]),
      },
    });
    let proposal = blocked?.proposal;
    if (!proposal) throw Error('Missing approval after the supplement');
    if (ambiguousPatch) {
      const rejected = proposal;
      await request('modeling.decide', {
        ...scope,
        proposalRef: rejected.proposalRef,
        digest: rejected.digest,
        approved: false,
      });
      expect(await workspaceFingerprint(root)).toBe(before);
      const retired = await start({ kind: 'repair', edits });
      expect(
        retired.findLast((event) => event.kind === 'task.blocked'),
      ).toMatchObject({ code: 'selection.stale' });
      const retry = await start({ kind: 'prompt', text: retryText });
      proposal = retry.findLast(
        (event) => event.kind === 'task.blocked',
      )?.proposal;
      if (!proposal) throw Error('Missing approval after rejection');
      expect(proposal.operationId).not.toBe(rejected.operationId);
      expect(await workspaceFingerprint(root)).toBe(before);
    }
    await request('modeling.decide', {
      ...scope,
      proposalRef: proposal.proposalRef,
      digest: proposal.digest,
      approved: true,
    });
    const committed = saved((await snapshot()).events);
    expect(committed.operationId).toBe(proposal.operationId);
    expect(
      (await readWorkspaceSnapshot(root)).document.entities.map(
        ({ label }) => label,
      ),
    ).toEqual(expect.arrayContaining(['小林', '小李', '溪桥学院']));

    const undone = saved(
      await start({
        kind: 'undo',
        checkpoint: { kind: 'checkpoint', id: committed.checkpoint.id },
        base: committed.base,
      }),
    );
    saved(
      await start({
        kind: 'undo',
        checkpoint: { kind: 'checkpoint', id: seeded.checkpoint.id },
        base: undone.base,
      }),
    );
    expect((await readWorkspaceSnapshot(root)).document.entities).toEqual([]);
  },
);

it('isolates host tasks by owner, replays a real story and rejects expired source navigation', async () => {
  const { root, document } = await workspace(true);
  const flow = createStoryIndex(document).flows.find(
    ({ flowId }) => flowId === 'payment',
  )!;
  let done = Promise.withResolvers<ModelingWorkbenchEvent>();
  const runtime = createRuntimeHost(({ params }) => {
    if (params.type !== 'modeling') return;
    const event = params.data.event as ModelingWorkbenchEvent;
    if (event.kind === 'task.finished') done.resolve(event);
  });
  cleanups.push(() => runtime.shutdown(true));
  const request = async (method: Method, params: Record<string, unknown>) => {
    const parsed = parseRequest(method, params);
    return parseResult(await runtime.handle(parsed), parsed);
  };
  const { sessionId } = await request('workspace.open', { root });
  const taskId = randomUUID(),
    clientId = randomUUID();
  const before = await workspaceFingerprint(root);
  const scope = {
    version: MODELING_WORKBENCH_VERSION,
    mode: 'R',
    selection: { flowId: flow.flowId },
    sessionId,
    taskId,
    clientId,
  };
  await request('modeling.start', {
    ...scope,
    turnId: randomUUID(),
    action: { kind: 'replay' },
  });
  await done.promise;
  const snapshot = ModelingWorkbenchSnapshotSchema.parse(
    (await request('modeling.snapshot', { sessionId, clientId, taskId })).data,
  );
  const rehearsal = snapshot.events.find(
    (event) => event.kind === 'rehearsal.finished',
  );
  expect(rehearsal).toMatchObject({
    passed: true,
    compiledCount: flow.steps.length,
    totalCount: flow.steps.length,
  });
  const sources = snapshot.events.find(
    (event) => event.kind === 'source.resolved',
  );
  if (sources?.kind !== 'source.resolved') throw Error('no source');
  const source = sources.sources.find((item) => item.jump)!;
  const locator = {
    sessionId,
    clientId,
    taskId,
    ref: source.ref,
    base: sources.base,
    field: source.field,
  };
  expect(await request('modeling.locate', locator)).toMatchObject({
    data: { location: { flowId: flow.flowId } },
  });
  await expect(
    request('modeling.snapshot', { sessionId, taskId, clientId: randomUUID() }),
  ).rejects.toThrow('MODELING_TASK_UNAVAILABLE');
  done = Promise.withResolvers<ModelingWorkbenchEvent>();
  await request('modeling.start', {
    ...scope,
    turnId: randomUUID(),
    action: { kind: 'what_if', omit: [flow.steps[0]!.ref] },
  });
  await done.promise;
  expect(await workspaceFingerprint(root)).toBe(before);
  const varied = ModelingWorkbenchSnapshotSchema.parse(
    (await request('modeling.snapshot', { sessionId, clientId, taskId })).data,
  );
  const simulation = varied.events.findLast(
    (event) => event.kind === 'rehearsal.finished',
  );
  expect(simulation).toMatchObject({ mode: 'what_if', passed: false });
  const omission = simulation?.differences?.find(
    (change) => change.field === 'evidence',
  );
  expect(simulation?.stepLocations?.[omission!.ref.id]).toMatchObject({
    kind: 'step',
    flowId: flow.flowId,
    stepRef: flow.steps[0]!.ref,
  });
  await request('model.apply', {
    sessionId,
    expectedRevision: 0,
    operationId: randomUUID(),
    operator: 'update_model_manifest',
    input: { name: '改版' },
  });
  expect(await request('modeling.locate', locator)).toMatchObject({
    data: { location: null },
  });
});

it('returns to the selected source scene and locates the actual missing-evidence block without saving', async () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  const [sign, request] = payment.scenes[0]!.steps;
  const flowId = 'recorded';
  model.stories.push({
    type: 'story',
    id: flowId,
    title: payment.title,
    provenance: 'record',
    inputs: {},
    scenes: [
      {
        id: 'sale',
        title: payment.title,
        steps: [
          { kind: 'reference', id: 'sale', storyRef: payment.id, bindings: {} },
        ],
      },
    ],
  });
  const root = await mkdtemp(join(tmpdir(), 'evidence-scenes-'));
  roots.add(root);
  await createWorkspace(root, model, { githubWorkflows: false });
  const before = await workspaceFingerprint(root);
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const selection = { flowId, stepRef: `sale#${request!.id}` };
  const grant = {
    task: taskId,
    client: editor.state().sessionId,
    subject: 'reader',
    mode: 'R' as const,
    contexts: 'all' as 'all' | string[],
    createContexts: false,
    expires: Number.MAX_SAFE_INTEGER,
  };
  const task = await openModelingWorkbench(editor, {
    taskId,
    selection,
    authorize: () => grant,
    notify: () => undefined,
  });
  cleanups.push(() => task.close());
  await task.run(randomUUID(), { kind: 'replay' });
  const { events } = ModelingWorkbenchSnapshotSchema.parse(task.snapshot());
  expect(
    events.find((event) => event.kind === 'rehearsal.finished'),
  ).toMatchObject({
    passed: true,
    totalCount: 2,
    compiledCount: 2,
  });
  const output = events.find((event) => event.kind === 'source.resolved')!;
  const source = output.sources.at(-1)!;
  expect(
    await task.locate(output.base, source.ref, source.field),
  ).toMatchObject(selection);
  const omitted = `sale#${sign!.id}`;
  await task.run(randomUUID(), { kind: 'what_if', omit: [omitted] });
  const simulation = task
    .snapshot()
    .events.findLast((event) => event.kind === 'rehearsal.finished')!;
  expect(simulation).toMatchObject({
    mode: 'what_if',
    passed: false,
    provenance: 'simulation',
  });
  expect(
    await task.locate(simulation.base, simulation.firstFailure!, 'rehearsal'),
  ).toMatchObject(selection);
  const diff = simulation.differences!.find(
    (item) => item.field === 'evidence',
  )!;
  expect(
    await task.locate(simulation.base, diff.ref, 'rehearsal'),
  ).toMatchObject({ flowId, stepRef: omitted });
  await task.run(randomUUID(), { kind: 'replay', wholeFlow: true });
  expect(
    task
      .snapshot()
      .events.findLast((event) => event.kind === 'rehearsal.finished'),
  ).toMatchObject({
    passed: true,
    totalCount: 3,
    compiledCount: 3,
  });
  expect(await workspaceFingerprint(root)).toBe(before);
  grant.contexts = [payment.contextRef!];
  expect(
    await task.locate(output.base, source.ref, source.field),
  ).toBeUndefined();
});

it('does not upgrade a discussion task when its writable editor switches to editing', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const grant = {
    task: taskId,
    client: editor.state().sessionId,
    subject: 'desktop-modeler',
    mode: 'R' as 'R' | 'W',
    contexts: 'all' as const,
    createContexts: false,
    expires: Number.MAX_SAFE_INTEGER,
  };
  let result: ModelingTaskResult | undefined;
  const task = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => grant,
    notify: () => undefined,
    prompt({ taskId, port }) {
      const model = createModelingTask({
        taskId,
        port,
        pi: {
          async run(turn) {
            const request = {
              attempt: 1,
              provider: 'fixture',
              modelId: 'fixture',
              tools: turn.tools.map(({ name }) => name),
              input: {
                instructions: 1,
                tools: 1,
                user: 1,
                state: 1,
                generation: 1,
                model: 1,
                guide: 0,
              },
              contextWindow: 64_000,
              maxOutput: 4_096,
              minOutput: 512,
            };
            expect(turn.beforeGeneration(request)).toBe(request.maxOutput);
            grant.mode = 'W';
            grant.createContexts = true;
            expect(turn.beforeGeneration({ ...request, attempt: 2 })).toBe(0);
            return { stopReason: 'blocked' };
          },
          dispose: async () => undefined,
        },
      });
      return {
        async run(input) {
          result = await model.run(input);
          return result.status === 'failed'
            ? { status: 'failed', blocked: 'denied', code: result.reason }
            : { status: 'completed' };
        },
      };
    },
  });
  cleanups.push(() => task.close());
  const before = editor.snapshot();
  const state = ModelingGetStateResponseSchema.parse(
    await task.port.call('get_state', {}),
  );
  if (state.status !== 'ok') throw Error(state.status);
  await task.run(randomUUID(), { kind: 'prompt', text: '核对现有课程业务' });
  expect(result).toMatchObject({ status: 'failed', reason: 'permission' });
  await expect(
    task.port.call('execute', {
      base: state.base,
      operationId: randomUUID(),
      description: '新建课程业务',
      intent: 'apply',
      program: seed,
    }),
  ).rejects.toThrow('grant.invalid');
  expect(task.port.listTools()).toEqual([]);
  expect(editor.snapshot()).toEqual(before);
  expect(await workspaceFingerprint(root)).toBe(before.sourceDigest);
});

it('accepts more than 128 fresh turns while rejecting both old and recent duplicate IDs', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root, { readOnly: true });
  cleanups.push(() => editor.close());
  const taskId = randomUUID();
  const finished: string[] = [];
  const task = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'desktop-modeler',
      mode: 'R',
      contexts: 'all',
      createContexts: false,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify(event) {
      if (event.kind === 'task.finished' && event.status === 'completed')
        finished.push(event.turnId);
    },
    prompt: () => ({
      async run() {
        return { status: 'completed' };
      },
    }),
  });
  cleanups.push(() => task.close());
  const ids = Array.from(
    { length: 129 },
    (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
  const action = { kind: 'prompt', text: '核对业务资料' } as const;
  for (const id of ids) await task.run(id, action);
  expect(() => task.run(ids[0]!, action)).toThrow('TURN_ID_REUSED');
  expect(() => task.run(ids.at(-1)!, action)).toThrow('TURN_ID_REUSED');
  expect(finished).toEqual(ids);
});

it('aborts an in-flight turn without turning cancellation into a failed operation', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root, { readOnly: true });
  cleanups.push(() => editor.close());
  const started = Promise.withResolvers<void>();
  const events: ModelingWorkbenchEvent[] = [];
  const taskId = randomUUID();
  const task: ModelingWorkbench = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'desktop-modeler',
      mode: 'R',
      contexts: 'all',
      createContexts: false,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify: (event) => events.push(event),
    prompt: () => ({
      async run({ signal }) {
        started.resolve();
        const stopping = Promise.withResolvers<void>();
        signal.addEventListener('abort', () => stopping.reject(signal.reason), {
          once: true,
        });
        await stopping.promise;
        return { status: 'cancelled' };
      },
    }),
  });
  cleanups.push(() => task.close());
  const before = await workspaceFingerprint(root);
  const pending = task.run(randomUUID(), {
    kind: 'prompt',
    text: '核对已存凭证',
  });
  await started.promise;
  task.cancel();
  await pending;
  expect(events.map(({ kind }) => kind)).toEqual([
    'task.started',
    'task.finished',
  ]);
  expect(events.at(-1)).toMatchObject({ status: 'cancelled', saved: false });
  expect(await workspaceFingerprint(root)).toBe(before);
});

it('retains only the checked operation identity when a write is cancelled', async () => {
  const operationId = randomUUID();
  const controller = new AbortController();
  const events: unknown[] = [];
  await withToolActivity(
    (e) => events.push(e),
    'execute',
    {},
    'call-1',
    controller.signal,
    async () => {
      recordActivity(() => ({
        operationId,
        label: 'unpublished details',
        items: [{ label: 'unpublished details', category: 'write' }],
      }));
      controller.abort();
      return { status: 'cancelled' };
    },
  );
  expect(events.at(-1)).toMatchObject({ operationId, outcome: 'cancelled' });
  expect(JSON.stringify(events)).not.toContain('unpublished details');
});

it.each([
  ['read_guide', { path: 'private guide' }, 'guide.not_found'],
  ['inspect', { view: 'search', cursor: 'private cursor' }, 'cursor.expired'],
] as const)(
  'projects %s rejection without exposing tool inputs',
  async (tool, args, reason) => {
    const events: unknown[] = [];
    await withToolActivity(
      (event) => events.push(event),
      tool,
      args,
      'call',
      undefined,
      async () => ({ status: 'invalid_arguments', reason }),
    );
    expect(events.at(-1)).toMatchObject({
      status: 'failed',
      outcome: 'invalid_arguments',
      detail: '系统请求格式不符',
    });
    expect(JSON.stringify(events)).not.toMatch(
      /private|guide\.not_found|cursor\.expired|已保存|未保存/,
    );
  },
);

it('redacts private source history and drafts after narrowing authority without losing save recovery', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  let contexts: 'all' | string[] = 'all';
  const shown = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let hold = false;
  const secretAnswer = '独家价格 8637 分，备选改为周期结算。';
  const task = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'desktop-modeler',
      mode: 'W',
      contexts,
      createContexts: true,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify: (event) => events.push(event),
    prompt: ({ port }) => ({
      async run({ onStream }) {
        const state = ModelingGetStateResponseSchema.parse(
          await port.call('get_state', {}),
        );
        if (state.status !== 'ok') throw Error(state.status);
        const results = ModelingInspectResponseSchema.parse(
          await port.call('inspect', {
            view: 'search',
            query: '独家产品',
          }),
        );
        if (results.status !== 'ok' || results.data.view !== 'search')
          throw Error('Missing product');
        const price = ModelingInspectResponseSchema.parse(
          await port.call('inspect', {
            view: 'sources',
            ref: results.data.items[0]!.ref,
            fields: ['values.price'],
          }),
        );
        const policy = ModelingInspectResponseSchema.parse(
          await port.call('inspect', {
            view: 'sources',
            ref: state.data.pending[0]!.ref,
            fields: ['alternatives.membership.businessEffect'],
          }),
        );
        if (
          price.status !== 'ok' ||
          price.data.view !== 'sources' ||
          policy.status !== 'ok' ||
          policy.data.view !== 'sources'
        )
          throw Error('Missing sources');
        onStream?.({
          kind: 'answer_delta',
          text: JSON.stringify({ answer: secretAnswer }),
          verified: false,
        });
        if (hold) {
          shown.resolve();
          await finish.promise;
        }
        return {
          status: 'completed',
          answer: secretAnswer,
          sources: [...price.data.items, ...policy.data.items].map((item) => ({
            ...item,
            base: state.base,
          })),
        };
      },
    }),
  });
  cleanups.push(() => task.close());
  await task.run(randomUUID(), {
    kind: 'eml',
    intent: 'apply',
    program: `${firstDraft}\nProduct("独家产品", {domain:domain,price:CNY(8637)})`,
  });
  await task.run(randomUUID(), {
    kind: 'prompt',
    text: '核对产品标价和备选政策',
  });
  const allowed = ModelingWorkbenchSnapshotSchema.parse(task.snapshot());
  const committed = allowed.events.find(
    (event) => event.kind === 'model.committed',
  );
  const source = allowed.events.find(
    (event) =>
      event.kind === 'source.resolved' &&
      event.sources.some(({ field }) => field === 'values.price'),
  );
  if (!committed || !source || source.kind !== 'source.resolved')
    throw Error('Missing receipts');
  expect(allowed.events.at(-1)).toMatchObject({ answer: secretAnswer });
  const activity = allowed.events.find(
    (event) =>
      event.kind === 'task.activity' &&
      event.view === 'sources' &&
      event.items?.some(({ label }) => label.includes('独家产品')),
  );
  expect(activity).toMatchObject({
    kind: 'task.activity',
    status: 'completed',
  });
  expect(allowed.events).toContainEqual(
    expect.objectContaining({
      kind: 'source.resolved',
      sources: [expect.objectContaining({ value: '改为周期结算' })],
    }),
  );
  const scope = editor
    .snapshot()
    .document.entities.find(({ label }) => label === '课程业务')!;
  contexts = [scope.id];
  const denied = ModelingWorkbenchSnapshotSchema.parse(task.snapshot());
  expect(denied.sequence).toBe(allowed.sequence);
  expect(denied.events.map(({ sequence }) => sequence)).toEqual(
    allowed.events.map(({ sequence }) => sequence),
  );
  expect(
    denied.events.find(({ sequence }) => sequence === source.sequence),
  ).toMatchObject({ kind: 'task.redacted' });
  expect(denied.events.at(-1)).toMatchObject({
    kind: 'task.finished',
    status: 'completed',
  });
  const hiddenActivity = denied.events.find(
    ({ sequence }) => sequence === activity?.sequence,
  );
  expect(hiddenActivity).toMatchObject({
    kind: 'task.activity',
    status: 'completed',
  });
  expect(hiddenActivity).not.toHaveProperty('detail');
  expect(hiddenActivity).not.toHaveProperty('items');
  expect(JSON.stringify(denied)).not.toMatch(
    /8637|改为周期结算|独家产品|values\.price/,
  );
  const price = source.sources[0]!;
  expect(
    await task.locate(source.base, price.ref, price.field),
  ).toBeUndefined();
  await task.verify({ kind: 'operation', id: committed.operationId });
  expect(task.snapshot().events).toContainEqual(
    expect.objectContaining({
      kind: 'model.committed',
      operationId: committed.operationId,
      checkpoint: committed.checkpoint,
    }),
  );
  expect(task.snapshot().events.at(-1)).toMatchObject({
    kind: 'task.finished',
    saved: true,
  });
  expect(JSON.stringify(task.snapshot())).not.toMatch(
    /8637|改为周期结算|独家产品|values\.price/,
  );

  contexts = 'all';
  hold = true;
  const running = task.run(randomUUID(), {
    kind: 'prompt',
    text: '再核对一次',
  });
  try {
    await Promise.race([
      shown.promise,
      running.then(() => {
        throw Error('Prompt never streamed');
      }),
    ]);
    const active = ModelingWorkbenchSnapshotSchema.parse(task.snapshot());
    expect(active.draft?.text).toBe(secretAnswer);
    contexts = [scope.id];
    const restored = ModelingWorkbenchSnapshotSchema.parse(task.snapshot());
    expect(restored.draft).toMatchObject({
      sequence: active.draft?.sequence,
      update: active.draft?.update,
      text: '',
    });
    expect(JSON.stringify(restored)).not.toMatch(
      /8637|改为周期结算|独家产品|values\.price/,
    );
  } finally {
    finish.resolve();
    await running;
  }
  expect(events.at(-1)).toMatchObject({ kind: 'task.finished' });
  expect(events.at(-1)).not.toHaveProperty('answer');
});

it('scopes verification and independent reads to the authority used for each request', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root);
  cleanups.push(() => editor.close(true));
  const taskId = randomUUID();
  let contexts: 'all' | string[] = 'all';
  const secret = '集团机密供应商';
  const task = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'desktop-modeler',
      mode: 'W',
      contexts,
      createContexts: true,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify: vi.fn(),
    prompt: ({ port }) => ({
      async run() {
        const result = ModelingInspectResponseSchema.parse(
          await port.call('inspect', { view: 'search', query: '溪桥课堂' }),
        );
        if (result.status !== 'ok' || result.data.view !== 'search')
          throw Error('Missing matching party');
        await port.call('inspect', {
          view: 'sources',
          ref: result.data.items[0]!.ref,
          fields: ['label'],
        });
        return { status: 'completed', answer: '业务主体是溪桥课堂。' };
      },
    }),
  });
  cleanups.push(() => task.close());
  await task.run(randomUUID(), {
    kind: 'eml',
    intent: 'apply',
    program: `${seed}\nconst privateDomain = Context("集团采购", {kind:"domain"})\nParty(${JSON.stringify(secret)}, {domain:privateDomain})`,
  });
  await task.run(randomUUID(), {
    kind: 'eml',
    intent: 'apply',
    program: 'FindParty("未录入的供应商")',
  });
  const invalid = task
    .snapshot()
    .events.findLast(
      (event) => event.kind === 'task.blocked' && event.reason === 'invalid',
    );
  if (invalid?.kind !== 'task.blocked' || !invalid.operationId)
    throw Error('Missing invalid operation');
  expect(JSON.stringify(invalid.diagnostics)).toContain(secret);
  const scope = editor
    .snapshot()
    .document.entities.find(({ label }) => label === '课程业务')!;
  const scopedTurn = randomUUID();
  contexts = [scope.id];
  await task.run(scopedTurn, {
    kind: 'prompt',
    text: '核对当前授权内业务主体',
  });
  const before = task
    .snapshot()
    .events.filter(({ turnId }) => turnId === scopedTurn);
  expect(before).toContainEqual(
    expect.objectContaining({
      kind: 'source.resolved',
      sources: [expect.objectContaining({ value: '溪桥课堂' })],
    }),
  );
  expect(before.at(-1)).toMatchObject({ answer: '业务主体是溪桥课堂。' });

  contexts = 'all';
  expect(await task.port.call('get_state', {})).toMatchObject({ status: 'ok' });
  contexts = [scope.id];
  expect(
    task.snapshot().events.filter(({ turnId }) => turnId === scopedTurn),
  ).toEqual(before);

  contexts = 'all';
  await task.verify({ kind: 'operation', id: invalid.operationId });
  const recovered = task
    .snapshot()
    .events.findLast(
      (event) =>
        event.kind === 'task.blocked' &&
        event.operationId === invalid.operationId,
    );
  expect(recovered?.sequence).toBeGreaterThan(invalid.sequence);
  expect(JSON.stringify(recovered)).toContain(secret);
  contexts = [scope.id];
  const narrowed = ModelingWorkbenchSnapshotSchema.parse(task.snapshot());
  const restricted = narrowed.events.find(
    ({ sequence }) => sequence === recovered?.sequence,
  );
  expect(restricted).toMatchObject({
    kind: 'task.blocked',
    reason: 'invalid',
    operationId: invalid.operationId,
  });
  expect(restricted).not.toHaveProperty('diagnostics');
  expect(JSON.stringify(narrowed)).not.toContain(secret);
  expect(
    narrowed.events.find(
      ({ sequence }) => sequence === before.at(-1)?.sequence,
    ),
  ).toEqual(before.at(-1));
});

it('coalesces long answers without losing tool results, citations or contiguous recovery', async () => {
  const { root } = await workspace();
  const editor = await openEditor(root, { readOnly: true });
  cleanups.push(() => editor.close());
  const taskId = randomUUID();
  const events: ModelingWorkbenchEvent[] = [];
  const task = await openModelingWorkbench(editor, {
    taskId,
    authorize: () => ({
      task: taskId,
      client: taskId,
      subject: 'desktop-modeler',
      mode: 'R',
      contexts: 'all',
      createContexts: false,
      expires: Number.MAX_SAFE_INTEGER,
    }),
    notify: (event) => events.push(event),
    prompt: ({ onActivity }) => ({
      async run({ onStream, onValidation, signal }) {
        await withToolActivity(
          onActivity,
          'inspect',
          { view: 'sources' },
          'call-1',
          signal,
          async () => ({
            status: 'ok',
            data: { items: [{ field: 'quantity' }] },
          }),
        );
        onStream?.({ kind: 'answer_start' });
        for (const text of JSON.stringify({
          answer: '订单'.repeat(1001),
          citations: [],
          unresolved: [],
        }))
          onStream?.({ kind: 'answer_delta', text, verified: false });
        onValidation?.('sources');
        const snapshot = ModelingWorkbenchSnapshotSchema.parse(task.snapshot());
        expect(snapshot.draft?.text).toBe('订单'.repeat(1001));
        expect(snapshot.events[0]?.kind).toBe('task.started');
        onValidation?.('revision');
        return { status: 'completed', answer: '已找到相关订单。' };
      },
    }),
  });
  cleanups.push(() => task.close());
  await task.run(randomUUID(), { kind: 'prompt', text: '查找订单' });
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'task.activity',
        phase: 'tool',
        status: 'started',
        toolName: 'inspect',
      }),
      expect.objectContaining({
        kind: 'task.activity',
        phase: 'tool',
        status: 'completed',
        toolName: 'inspect',
      }),
      expect.objectContaining({
        kind: 'assistant.draft',
        text: '订单'.repeat(1001),
      }),
    ]),
  );
  const snapshot = task.snapshot();
  expect(snapshot.draft).toBeUndefined();
  expect(snapshot.events.map((e) => e.sequence)).toEqual(
    snapshot.events.map((_, i) => i + 1),
  );
  expect(snapshot.events.at(-1)).toMatchObject({
    kind: 'task.finished',
    answer: '已找到相关订单。',
  });
});

it('completes a duplicate write activity without republishing the checked result', async () => {
  const events: unknown[] = [];
  await withToolActivity(
    (event) => events.push(event),
    'execute',
    { intent: 'preview', program: 'private program' },
    'call',
    undefined,
    async () => {
      recordActivity(() => ({
        label: '候选修改',
        detail: '预检完成，未保存',
        items: [{ label: 'private candidate', category: 'write' }],
        operationId: randomUUID(),
      }));
      return { status: 'duplicate_write' };
    },
  );
  expect(events.at(-1)).toMatchObject({
    status: 'completed',
    outcome: 'duplicate_write',
    label: '预检模型修改',
    detail: '已有相同的检查结果',
  });
  expect(events.at(-1)).not.toHaveProperty('operationId');
  expect(JSON.stringify(events)).not.toMatch(/private|已保存|未保存/);
});

it.each([
  'invalid_arguments',
  'denied',
  'stale',
  'unknown',
  'invalid',
  'needs_approval',
  'needs_facts',
  'unchanged',
])(
  'projects %s without echoing program text or inventing a commit',
  async (status) => {
    const events: unknown[] = [];
    const signal = new AbortController().signal;
    await withToolActivity(
      (event) => events.push(event),
      'execute',
      { intent: 'apply', program: 'private program' },
      'call',
      signal,
      async () => ({ status }),
    );
    expect(events.at(-1)).toMatchObject({
      outcome: status,
      label: '提交模型修改',
      status: ['needs_approval', 'needs_facts', 'unchanged'].includes(status)
        ? 'completed'
        : 'failed',
    });
    expect(JSON.stringify(events)).not.toMatch(/private program|已保存/);
  },
);
