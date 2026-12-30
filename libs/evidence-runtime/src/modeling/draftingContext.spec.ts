import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PiModelingTurn } from '@evidence/agent';
import { businessPresets } from '@evidence/model-core';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import {
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  ModelingReadGuideResponseSchema,
} from '@evidence/protocol/modeling';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createWorkspace } from '../workspaces.js';
import { createModelingTask } from './agent.js';
import {
  collectDraftReuse,
  type DraftContextResult,
} from './draftingContext.js';
import { openModelingWorkspace, type ModelingGrant } from './index.js';
import { References } from './inspect.js';

async function setup(access: Partial<ModelingGrant> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'evidence-draft-context-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const document = createRehearsablePaymentModel();
  await createWorkspace(root, document);
  const grant: ModelingGrant = {
    subject: 'editor',
    task: 'draft-context',
    client: 'local',
    mode: 'W',
    contexts: 'all',
    createContexts: true,
    expires: Date.now() + 60_000,
    ...access,
  };
  const host = await openModelingWorkspace(root, () => grant);
  onTestFinished(host.close);
  const readDraftContext = vi.fn(host.port.readDraftContext);
  const call = vi.fn(host.port.call);
  const runPi = vi.fn(async (_turn: PiModelingTurn) => ({
    stopReason: 'end_turn' as const,
    text: '{"answer":"好。","citations":[],"unresolved":[]}',
  }));
  const task = createModelingTask({
    port: { ...host.port, call, readDraftContext },
    taskId: grant.task,
    pi: {
      run: runPi,
      dispose: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    },
  });
  return { task, grant, runPi, host, readDraftContext, call, document };
}

it('adds grounded matcher hints and verifies reusable subjects, evidence, rules and stories in a first draft', async () => {
  const { task, runPi, host, readDraftContext } = await setup();
  await task.run({
    turnId: 'first',
    text: '请把这份合同落图：采购不用提交报价。',
    materials: ['沿用采购合同和 request.payment，不用出具银行回单。'],
  });
  const input = runPi.mock.calls[0]?.[0].input;
  expect(input?.draftingContext).toMatchObject({
    patternHints: { matches: [], patterns: [] },
    existing: {
      subjects: expect.arrayContaining([
        expect.objectContaining({ title: '商品', matchedBy: 'related' }),
      ]),
      evidence: expect.arrayContaining([
        expect.objectContaining({ title: '采购合同', matchedBy: 'mention' }),
        expect.objectContaining({ title: '付款请求', matchedBy: 'mention' }),
      ]),
      rules: expect.arrayContaining([
        expect.objectContaining({
          title: '协议总金额派生',
          matchedBy: 'related',
        }),
      ]),
      stories: [
        expect.objectContaining({ title: '正常付款', matchedBy: 'related' }),
      ],
    },
  });
  const draft: DraftContextResult | undefined =
    await readDraftContext.mock.results[0]?.value;
  if (draft?.status !== 'ok') throw Error('No port result.');
  expect(draft.reuse.evidence.map(({ title }) => title)).not.toContain(
    '银行回单',
  );
  const contract = draft.reuse.evidence.find(
    ({ title }) => title === '采购合同',
  )!;
  expect(
    await host.port.call('inspect', {
      view: 'detail',
      ref: contract.ref,
      fields: ['label'],
    }),
  ).toMatchObject({
    status: 'ok',
    data: { items: [{ name: 'label', value: '采购合同' }] },
  });
});

it.each([
  [
    'start',
    '想做一项设备租赁，客户先询价，按月结算用量，退租检查后退押金。',
    'request-quote',
  ],
  ['unknown', '我们准备做光谱校准，交接后保留一份仪器漂移记录。', undefined],
])(
  'uses matcher signals for %s without dropping a no-match draft',
  async (turnId, text, matched) => {
    const { task, runPi, grant, document, host } = await setup();
    if (matched)
      grant.selection = document.entities.find(
        ({ key }) => key === 'contract.procurement',
      )!.id;
    await task.run({ turnId, text });
    const turn = runPi.mock.calls[0]![0];
    // Even an unmatched brief must get the published method before any tool
    // call; sample prices and deadlines must not arrive as project context.
    for (const path of [
      'methods/first-draft',
      'methods/fulfillment',
      'methods/storytelling',
      'patterns/pricing',
    ]) {
      const page = ModelingReadGuideResponseSchema.parse(
        await host.port.call('read_guide', { path }),
      );
      if (page.status !== 'ok') throw Error(page.status);
      expect(turn.instructions).toContain(page.data.text);
      for (const example of page.data.examples ?? [])
        expect(turn.instructions).not.toContain(example);
    }
    const input = turn.input;
    expect(input?.draftingContext).toMatchObject({
      patternHints: matched
        ? {
            patterns: expect.arrayContaining([
              expect.objectContaining({
                patternId: matched,
                evidence: ['询价'],
              }),
            ]),
          }
        : { matches: [], patterns: [] },
      existing: { subjects: [], evidence: [], rules: [], stories: [] },
    });
  },
);

it.each(businessPresets)(
  'passes grounded drafting context for the verbatim $id desktop starter',
  async ({ id, content, patternIds }) => {
    const { task, runPi, readDraftContext } = await setup();
    await task.run({ turnId: id, text: content });
    expect(readDraftContext).toHaveBeenCalledTimes(1);
    expect(runPi.mock.calls[0]?.[0].input.draftingContext).toMatchObject({
      patternHints: {
        patterns: patternIds.length
          ? expect.arrayContaining(
              patternIds.map((patternId) =>
                expect.objectContaining({ patternId }),
              ),
            )
          : [],
      },
    });
  },
);

it.each([
  { text: '简短解释一下采购合同是什么。' },
  { text: '采购合同第一版是谁签发的？' },
  { text: '这是采购合同第一版。是谁签发的？' },
  { text: '这是采购合同的初稿。\n谁签发了这份合同？' },
  { text: '采购合同首稿是哪天写的' },
  { text: 'Does the procurement contract draft match the receipt?' },
  { text: `只总结，不要写入模型。\n${businessPresets[0]!.content}` },
  { text: '请解释这份采购合同如何建模，不需要举例。' },
  { text: '把采购合同的备注改为“本次仅备查”。', selected: true },
  { text: '帮我查采购合同有没有真实付款。', selected: true },
  { text: '补录过去实际发生的付款，采购合同已签。' },
  { text: '以采购合同起草第一版。\n先不保存，先讨论。' },
  { text: '请起草采购合同。', discussionOnly: true },
  { text: '请起草采购合同。', mode: 'R' as const },
])(
  'does not collect broad drafting context for $text',
  async ({ text, selected, discussionOnly, mode }) => {
    const { task, runPi, call, readDraftContext, grant, document } =
      await setup(mode ? { mode } : {});
    if (selected)
      grant.selection = document.entities.find(
        ({ key }) => key === 'contract.procurement',
      )!.id;
    await task.run({ turnId: 'ordinary', text, discussionOnly });
    expect(runPi.mock.calls[0]?.[0].input.draftingContext).toBeUndefined();
    expect(readDraftContext).not.toHaveBeenCalled();
    expect(call.mock.calls).not.toContainEqual([
      'inspect',
      expect.objectContaining({ view: 'outline' }),
      expect.anything(),
    ]);
  },
);

it('does not reuse rules that depend on a denied request, even if directly mentioned', () => {
  const document = createRehearsablePaymentModel();
  for (const prefix of ['起草采购合同', '起草采购合同，提到付款履约完成判断']) {
    const { evidence, stories, rules } = collectDraftReuse(
      document,
      'all',
      new References(),
      `${prefix}，不使用付款请求。`,
    );
    expect(evidence.map(({ title }) => title)).not.toContain('付款请求');
    expect(stories).toEqual([]);
    expect(rules.map(({ title }) => title)).toEqual(['协议总金额派生']);
  }
});

it('keeps direct mentions before bounded related objects and suppresses denied neighbours', () => {
  const document = createRehearsablePaymentModel();
  const product = document.entities.find(({ key }) => key === 'thing.product');
  const contract = document.entities.find(
    ({ key }) => key === 'contract.procurement',
  );
  if (!product || !contract)
    throw Error('Missing procurement fixture objects.');
  for (let i = 0; i < 10; i++) {
    const item = {
      ...product,
      id: randomUUID(),
      key: `thing.component-${i}`,
      label: `配件-${i}`,
    };
    document.entities.push(item);
    document.relationships.push({
      type: 'relationship',
      kind: 'references',
      id: `relation.component-${i}`,
      sourceRef: contract.id,
      targetRef: item.id,
      label: '相关配件',
    });
  }
  const { subjects } = collectDraftReuse(
    document,
    'all',
    new References(),
    '沿用采购合同和配件-9；配件-0 不使用。',
  );
  expect(subjects).toHaveLength(6);
  expect(subjects[0]).toMatchObject({ title: '配件-9', matchedBy: 'mention' });
  expect(subjects.map(({ title }) => title)).not.toContain('配件-0');
});

it('keeps the saved draft question and goal for a short follow-up at the new revision', async () => {
  const { task, runPi, host } = await setup();
  const state = ModelingGetStateResponseSchema.parse(
    await host.port.call('get_state', {}),
  );
  if (state.status !== 'ok') throw Error(state.status);
  const outline = ModelingInspectResponseSchema.parse(
    await host.port.call('inspect', {
      view: 'search',
      query: '付款请求',
    }),
  );
  if (outline.status !== 'ok' || outline.data.view !== 'search')
    throw Error('No focus.');
  const focus = outline.data.items[0]?.ref;
  if (!focus) throw Error('No payment request.');
  const question = '是以提交付款还是确认付款为准？';
  runPi.mockImplementationOnce(async (turn) => {
    await turn.call(
      'execute',
      {
        intent: 'apply',
        base: state.base,
        operationId: turn.input.operationId,
        description: '起草付款完成口径',
        program:
          'Assume(Step(FindFulfillmentStory("正常付款"), "confirm"), {impact:"high",category:"deadline_and_breach",summary:"付款完成时点",rationale:"样例需要核对完成口径",currentChoice:"以确认付款为准",alternatives:[{id:"submission",label:"以提交付款为准",businessEffect:"更早认定付款完成"}]})',
      },
      'apply-draft',
      turn.signal,
    );
    return {
      stopReason: 'end_turn',
      text: JSON.stringify({
        answer: question,
        citations: [],
        unresolved: [question],
      }),
    };
  });
  const goal = '请起草采购合同的付款口径。';
  const saved = await task.run({
    turnId: 'save',
    text: goal,
    focus: { ref: focus },
  });
  expect(saved).toMatchObject({
    status: 'completed',
    record: { target: null, goal, unresolved: [question] },
  });
  expect(saved.progress.at(-1)).toMatchObject({ status: 'committed' });

  await task.run({
    turnId: 'follow',
    text: '选第二种。',
    followPrevious: true,
  });
  const input = runPi.mock.calls[1]?.[0].input;
  expect(input).toMatchObject({
    unresolved: [question],
    state: { goal, target: null },
  });
  expect(saved.record?.base).not.toEqual(state.base);
  expect(saved.record?.model).not.toEqual(state.data.model);
  expect(input?.state).toMatchObject({
    base: saved.record?.base,
    model: saved.record?.model,
  });
});

it('only resolves currently granted contexts and rejects stale or read-only draft requests', async () => {
  const { grant, host, document, task, runPi } = await setup();
  const catalogue = document.entities.find(
    ({ key }) => key === 'context.catalogue',
  )!;
  const parsed = ModelingGetStateResponseSchema.parse(
    await host.port.call('get_state', {}),
  );
  if (parsed.status !== 'ok') throw Error(parsed.status);
  const brief =
    '起草首版，按商品、采购合同、付款请求、协议总金额派生和正常付款来做。';
  const request = { base: parsed.base, model: parsed.data.model, brief };
  grant.contexts = [catalogue.id];
  expect(await host.port.readDraftContext(request)).toEqual({
    status: 'stale',
  });
  await task.run({ turnId: 'limited-draft', text: brief });
  expect(runPi.mock.calls[0]?.[0].input.draftingContext).toMatchObject({
    existing: {
      subjects: expect.arrayContaining([
        expect.objectContaining({ title: '商品' }),
      ]),
      evidence: [],
      rules: [],
      stories: [],
    },
  });
  grant.mode = 'R';
  expect(await host.port.readDraftContext(request)).toEqual({
    status: 'denied',
  });
});
