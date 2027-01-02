import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { evidenceScene } from '@evidence/model-core/testing';
import { aiConfigStatus } from '@evidence/desktop-testing/desktopApi';
import { AiConfigurationProvider } from '../state/AiConfiguration';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import { previewDelivery as livePreviewOf } from '@evidence/runtime';
import { canonicalStepRef } from '@evidence/schema';
import {
  captureRuntimeEvents,
  spyModelingRequests,
  type ModelingRequestSpy,
} from '../../../tests/modelingFixture';
import {
  createReadyChainStoryFixture,
  readyCanvas,
  readyProject,
  selectStoryTool,
  showEngineering,
} from '../../../tests/editorScreenFixture';
import { EditorScreen } from './EditorScreen';
import { useModelingConversation } from './editor/useModelingConversation';
import type { ReviewPromptScope } from './editor/reviewRouting';

const firstId = 'review-choice-deadline';
const secondId = 'review-choice-quantity';
const firstName = '确认交付期限';
const secondName = '确认交付数量';
const currentChoice = '周五交付';
const alternative = '下周一交付';
const correction = '必须在实际收货后的两个工作日内付款。';

type LocalEvent = ModelingWorkbenchEvent extends infer Event
  ? Event extends ModelingWorkbenchEvent
    ? Omit<Event, 'version' | 'taskId' | 'turnId' | 'base' | 'sequence'>
    : never
  : never;

function publishEvents(
  emit: ReturnType<typeof captureRuntimeEvents>,
  { taskId, turnId, handle }: ModelingRequestSpy['starts'][number],
  revision: number,
  events: readonly LocalEvent[],
  offset = 0,
) {
  const base = { revision, digest: 'a'.repeat(64) };
  act(() =>
    events.forEach((event, index) =>
      emit({
        type: 'modeling',
        sessionId: handle,
        data: {
          event: {
            ...event,
            version: 1,
            taskId,
            turnId,
            base,
            sequence: offset + index + 1,
          },
        },
      }),
    ),
  );
}

async function selectReviewItem(name: string) {
  const inbox = within(await screen.findByRole('region', { name: '收件箱' }));
  const pending = inbox.getByRole('button', { name: /^待确认 / });
  if (pending.getAttribute('aria-expanded') === 'false')
    fireEvent.click(pending);
  fireEvent.click(await inbox.findByRole('button', { name: new RegExp(name) }));
}

async function selectStep(sequence: number) {
  const step = () =>
    screen
      .getByRole('region', { name: '业务故事' })
      .querySelector(`[data-story-step="${sequence}"]`);
  const toggle = step()?.querySelector('[data-story-step-toggle]');
  assert(toggle, `Expected a step toggle for step ${sequence}`);
  fireEvent.click(toggle);
  await waitFor(() => expect(step()).toHaveAttribute('aria-current', 'step'));
}

async function setup(model = createDesktopStoryFixture()) {
  const story = model.stories[0]!;
  const step = evidenceScene(story).steps[0]!;
  model.assumptions = [
    [firstId, firstName],
    [secondId, secondName],
  ].map(([id, summary]) => ({
    type: 'assumption',
    id: id!,
    category: 'deadline_and_breach',
    status: 'ai_assumed',
    impact: 'high',
    summary: summary!,
    currentChoice,
    rationale: '业务材料未明确给出此项条件。',
    alternatives: [
      { id: 'monday', label: alternative, businessEffect: '增加两个备货日。' },
    ],
    targetRefs: [{ storyId: story.id, stepId: step.id }],
  }));
  const api = readyProject(model);
  const emit = captureRuntimeEvents(api);
  const requests = spyModelingRequests(api);
  render(<EditorScreen rootPath="/models/procurement" />);
  await readyCanvas();
  await showEngineering();
  const card = async (name: string) =>
    within(await screen.findByRole('article', { name }));
  const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
  const input = composer.getByRole('textbox', { name: '业务场景' });
  const publish = (index: number, events: readonly LocalEvent[], offset = 0) =>
    publishEvents(
      emit,
      requests.starts[index]!,
      api.agentMock.liveModel()!.revision,
      events,
      offset,
    );
  const finish = (
    index: number,
    status: 'completed' | 'failed' = 'completed',
  ) =>
    publish(index, [
      { kind: 'task.started', mode: requests.starts[index]!.mode },
      { kind: 'task.finished', status, saved: false, verified: false },
    ]);
  return {
    api,
    requests,
    card,
    composer,
    input,
    finish,
    publish,
    selection: {
      flowId: story.id,
      stepRef: canonicalStepRef(story.id, step.id),
    },
    revision: api.agentMock.liveModel()!.revision,
  };
}

afterEach(() => sessionStorage.removeItem('modeling-task:editor'));

it('keeps the same story card and verification controls when reviewing a receipt or opening comments', async () => {
  const { api } = await setup();
  const timeline = await screen.findByRole('region', { name: '故事时间线' });
  const toggle = within(timeline).getByRole('button', {
    current: 'step',
    expanded: true,
  });
  const step = toggle.closest<HTMLElement>('[data-story-step]');
  assert(step);
  const scroll = step.closest('[data-story-scroll]');
  assert(scroll);
  await selectReviewItem(firstName);
  const assumption = await screen.findByRole('article', { name: firstName });
  await waitFor(() => expect(assumption).toHaveFocus());
  expect(step).toContainElement(assumption);
  for (const name of ['审阅此步', '这里不对', '还有其他情况'])
    expect(within(step).getByRole('button', { name })).toBeVisible();
  expect(
    within(timeline).getByRole('button', { name: '验证流程' }),
  ).toBeEnabled();
  await selectStoryTool('修改意见');
  const comments = await screen.findByRole('dialog', { name: '修改意见' });
  fireEvent.click(within(comments).getByRole('button', { name: '关闭' }));
  await waitFor(() => expect(comments).not.toBeInTheDocument());
  await showEngineering();
  expect(
    within(timeline)
      .getByRole('region', { name: '工程契约 X 光' })
      .closest('[data-story-step]'),
  ).toBe(step);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(step.closest('[data-story-scroll]')).toBe(scroll);
  expect(
    within(timeline).getByRole('button', { name: '查看依据' }),
  ).toBeVisible();
  expect(api.calls.persistence).toHaveLength(0);
});

it('sends questions read-only and applies an explicit natural-language correction in a distinct W task', async () => {
  const { api, requests, card, composer, input, finish, revision, selection } =
    await setup();
  await selectReviewItem(firstName);
  const assumption = await card(firstName);
  fireEvent.click(assumption.getByRole('button', { name: '继续讨论' }));
  expect(composer.getByText(`待确认 · ${firstName}`)).toBeVisible();
  const question = '周五之后交付会触发什么条件？';
  fireEvent.change(input, { target: { value: question } });
  fireEvent.click(composer.getByRole('button', { name: '仅发送问题' }));
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  expect(requests.starts[0]).toMatchObject({
    mode: 'R',
    selection,
    action: {
      kind: 'prompt',
      text: question,
      review: { revision, target: { kind: 'assumption', id: firstId } },
    },
  });
  const questionAction = requests.starts[0]?.action;
  expect(
    questionAction?.kind === 'prompt' && questionAction.review?.target,
  ).not.toHaveProperty('choice');
  finish(0);
  fireEvent.change(input, { target: { value: correction } });
  fireEvent.click(composer.getByRole('button', { name: '按此修订' }));
  await waitFor(() => expect(requests.starts).toHaveLength(2));
  expect(requests.starts[1]).toMatchObject({
    mode: 'W',
    selection,
    action: {
      kind: 'prompt',
      review: {
        revision,
        target: { kind: 'assumption', id: firstId, choice: correction },
      },
    },
  });
  expect(requests.starts[1]?.taskId).not.toBe(requests.starts[0]?.taskId);
  expect(assumption.getByText(`业务口径 · ${currentChoice}`)).toBeVisible();
  expect(api.calls.persistence).toHaveLength(0);
  finish(1, 'failed');
  expect(
    await composer.findByText('未能确认保存，请核对模型与对话。'),
  ).toBeVisible();
  expect(assumption.getByText('待确认（交付条件）')).toBeVisible();
});

it('isolates unsent corrections when switching assumptions and restores the original on return', async () => {
  const { requests, card, composer, input, selection, revision } =
    await setup();
  await selectReviewItem(firstName);
  fireEvent.click(
    (await card(firstName)).getByRole('button', { name: '继续讨论' }),
  );
  fireEvent.change(input, { target: { value: correction } });
  fireEvent.click(
    (await card(secondName)).getByRole('button', { name: '继续讨论' }),
  );
  expect(input).toHaveValue('');
  fireEvent.click(composer.getByRole('button', { name: '按此修订' }));
  expect(requests.starts).toHaveLength(0);
  fireEvent.click(
    (await card(firstName)).getByRole('button', { name: '继续讨论' }),
  );
  expect(input).toHaveValue(correction);
  fireEvent.click(
    (await card(secondName)).getByRole('button', { name: '继续讨论' }),
  );
  expect(input).toHaveValue('');
  fireEvent.click(
    (await card(secondName)).getByRole('button', {
      name: `采用「${alternative}」`,
    }),
  );
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  expect(requests.starts[0]).toMatchObject({
    mode: 'W',
    selection,
    action: {
      kind: 'prompt',
      review: {
        revision,
        target: { kind: 'assumption', id: secondId, choice: alternative },
      },
    },
  });
});

it('defers an item without removing its release block or making a model edit', async () => {
  const { api, card, requests } = await setup();
  await selectReviewItem(firstName);
  fireEvent.click(
    (await card(firstName)).getByRole('button', { name: '稍后处理' }),
  );
  expect(screen.getByRole('button', { name: '待确认 2' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '完整清单' }));
  const inbox = within(
    await screen.findByRole('dialog', { name: '审阅收件箱' }),
  );
  const pending = within(inbox.getByRole('region', { name: '待确认' }));
  const row = pending.getByText(firstName).closest('li')!;
  expect(within(row).getByRole('button', { name: '定位' })).toBeVisible();
  expect(api.calls.persistence).toHaveLength(0);
  expect(requests.starts).toHaveLength(0);
});

it.each(['询问此字段', '发起争议质询'])(
  'binds %s to the exact receipt and permission',
  async (command) => {
    const model = createReadyChainStoryFixture();
    const story = model.stories[0]!;
    const step = evidenceScene(story).steps[0]!;
    const api = readyProject(model);
    const requests = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    fireEvent.click(composer.getByRole('button', { name: '展开对话' }));
    fireEvent.click(await composer.findByRole('radio', { name: '编辑模型' }));
    await selectStoryTool('字段审阅');
    const fields = within(
      await screen.findByRole('dialog', { name: '字段审阅' }),
    );
    const field = fields
      .getAllByRole('button', { name: /^审阅字段 / })
      .find((button) => button.dataset.fieldReviewName)!;
    const fieldName = field.dataset.fieldReviewName!;
    fireEvent.keyDown(field, { key: 'Enter' });
    const challenge = command === '发起争议质询';
    fireEvent.click(await screen.findByRole('menuitem', { name: command }));
    if (!challenge) {
      const send = await composer.findByRole('button', { name: '仅发送问题' });
      fireEvent.change(composer.getByRole('textbox', { name: '业务场景' }), {
        target: { value: '这个字段来自哪张凭证？' },
      });
      fireEvent.click(send);
    }
    await waitFor(() => expect(requests.starts).toHaveLength(1));
    expect(requests.starts[0]).toMatchObject({
      mode: challenge ? 'W' : 'R',
      selection: {
        flowId: story.id,
        stepRef: canonicalStepRef(story.id, step.id),
      },
      action: {
        kind: 'prompt',
        review: {
          revision: api.agentMock.liveModel()!.revision,
          target: {
            kind: 'field',
            entityId: step.objectRef,
            fieldName,
            ...(challenge && { challenge: true }),
          },
        },
      },
    });
  },
);

it.each(['W', 'R'] as const)(
  'dispatches engineering field action in %s with only the requested authority',
  async (mode) => {
    const model = createReadyChainStoryFixture();
    const story = model.stories[0]!;
    const request = evidenceScene(story).steps[1]!;
    const entity = model.entities.find(({ id }) => id === request.objectRef)!;
    entity.attributes = [
      ...(entity.attributes ?? []),
      {
        name: 'quantity',
        label: '交付数量',
        meaning: '要求交付的数量',
        valueType: 'int',
        required: true,
        keyData: true,
      },
    ];
    request.values.quantity = 3;
    const api = readyProject(model);
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    const requests = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    const reading = await screen.findByRole('region', { name: '业务故事' });
    const stepRef = canonicalStepRef(story.id, request.id);
    const step = () =>
      reading.querySelector<HTMLElement>(`[data-story-step-key="${stepRef}"]`);
    const stepToggle = await waitFor(() => {
      const toggle = step()?.querySelector<HTMLButtonElement>(
        '[data-story-step-toggle]',
      );
      assert(toggle, 'Expected the delivery-request step to be rendered');
      return toggle;
    });
    fireEvent.click(stepToggle);
    const activeStep = await waitFor(() => {
      const current = step();
      assert(current, 'Expected the delivery-request step to remain rendered');
      expect(current).toHaveAttribute('aria-current', 'step');
      return current;
    });
    const contract = within(
      await within(activeStep).findByRole('region', { name: '工程契约 X 光' }),
    );
    fireEvent.mouseDown(contract.getByRole('tab', { name: '字段来源' }), {
      button: 0,
    });
    const fields = within(
      await contract.findByRole('region', { name: '字段契约与来源锁' }),
    );
    fireEvent.click(await fields.findByRole('button', { name: '交付数量' }));
    const derive = await fields.findByRole('button', { name: 'AI 设为派生' });
    await waitFor(() => expect(derive).toBeEnabled());
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    const original = '仍在确认是否需要派生';
    const input = composer.getByRole('textbox', { name: '业务场景' });
    if (mode === 'W') fireEvent.change(input, { target: { value: original } });
    fireEvent.click(derive);
    if (mode === 'W') {
      expect(input).toHaveValue(original);
      expect(composer.getByText('仅讨论，不修改模型')).toBeVisible();
      expect(composer.queryByRole('radio', { name: '编辑模型' })).toBeNull();
      fireEvent.click(composer.getByRole('button', { name: '保留原文' }));
      expect(composer.queryByRole('button', { name: '退出审阅' })).toBeNull();
      expect(input).toHaveValue(original);
      fireEvent.click(derive);
      fireEvent.click(composer.getByRole('button', { name: '替换原文' }));
      expect(input).not.toHaveValue(original);
    }
    if (mode === 'R')
      fireEvent.click(composer.getByRole('radio', { name: '仅讨论' }));
    fireEvent.click(composer.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(requests.starts).toHaveLength(1));
    expect(requests.starts[0]).toMatchObject({
      mode,
      selection: {
        flowId: story.id,
        stepRef,
      },
      action: {
        kind: 'prompt',
        review: {
          revision: api.agentMock.liveModel()!.revision,
        },
      },
    });
    const action = requests.starts[0]!.action;
    expect(action.kind === 'prompt' && action.review?.target).toEqual({
      kind: 'field',
      entityId: entity.id,
      fieldName: 'quantity',
      ...(mode === 'W' && { engineering: 'set_derived' }),
    });
  },
);

it('does not reuse a writable field task for a read-only challenge continuation', () => {
  const model = createDesktopStoryFixture();
  const api = readyProject(model);
  const emit = captureRuntimeEvents(api);
  const requests = spyModelingRequests(api);
  const story = model.stories[0]!;
  const step = evidenceScene(story).steps[0]!;
  const selection = {
    flowId: story.id,
    stepRef: canonicalStepRef(story.id, step.id),
  };
  const scope = {
    handle: 'challenge-permission',
    connected: true,
    revision: 3,
    selection,
    steps: [],
    stepAttribute: () => undefined,
    sourceAttribute: () => undefined,
    storyFiltered: false,
    onSourceFilter: vi.fn(),
    onLocate: vi.fn(),
    projects: api.projects,
  };
  const { result } = renderHook(() =>
    useModelingConversation(scope, 'W', vi.fn()),
  );
  const field = {
    kind: 'field',
    entityId: step.objectRef,
    fieldName: 'asOf',
  } as const;
  const open = (target: typeof field & { challenge?: true }) => {
    const review = { revision: scope.revision, target };
    const context: ReviewPromptScope = { label: '签署时点', review, selection };
    act(() =>
      expect(
        result.current.begin(
          { kind: 'prompt', text: '核对签署时点', review },
          'W',
          context,
        ),
      ).toBe(true),
    );
  };
  const finish = (turn: number) =>
    publishEvents(emit, requests.starts[turn]!, scope.revision, [
      { kind: 'task.started', mode: 'W' },
      {
        kind: 'task.finished',
        status: 'failed',
        saved: false,
        verified: false,
      },
    ]);
  open(field);
  finish(0);
  open({ ...field, challenge: true });
  finish(1);
  expect(requests.starts[1]!.taskId).not.toBe(requests.starts[0]!.taskId);
  expect(result.current.continuation?.readOnly).toBe(true);
  expect(result.current.continuation?.review?.target).toEqual(field);
});

function disputeFixture() {
  const model = createDesktopStoryFixture();
  const story = model.stories[0]!;
  const stepRef = {
    storyId: story.id,
    stepId: evidenceScene(story).steps[0]!.id,
  };
  model.disputes = ['交付记录', '付款确认'].map((title, index) => ({
    type: 'dispute_playback',
    id: `dispute.${index}`,
    title,
    challengerRole: '财务',
    claim: '请核实实际发生时间。',
    evidenceChain: [
      {
        stepRef,
        evidenceLabel: '归档凭证',
        proofField: 'asOf',
        proofValue: '2025-05-30T17:00:00.000Z',
        explanation: '主张中的时间与现有凭证不符。',
      },
    ],
    verdict: '以原始记录为准。',
    status: 'gap_reported',
  }));
  return model;
}

it('keeps manual inbox and dispute review available without offering unavailable AI actions', async () => {
  const model = disputeFixture();
  model.disputes![0]!.status = 'pending_review';
  const api = readyProject(model);
  vi.spyOn(api.aiConfig, 'getStatus').mockResolvedValue(
    aiConfigStatus({ isConfigured: false }),
  );
  const requests = spyModelingRequests(api);
  render(
    <AiConfigurationProvider>
      <EditorScreen rootPath="/models/procurement" />
    </AiConfigurationProvider>,
  );
  await showEngineering();
  const inbox = within(await screen.findByRole('region', { name: '收件箱' }));
  fireEvent.click(
    inbox.getByRole('button', { name: /^待确认 /, expanded: false }),
  );
  expect(inbox.getByRole('button', { name: '完整清单' })).toBeEnabled();
  expect(inbox.queryByRole('button', { name: /和 AI 审阅|向 AI/ })).toBeNull();
  expect(inbox.getByRole('button', { name: '配置 AI' })).toBeEnabled();
  await selectReviewItem('付款确认');
  const gap = within(await screen.findByRole('article', { name: '付款确认' }));
  expect(gap.getByRole('button', { name: '归档凭证' })).toBeEnabled();
  expect(gap.queryByText('补充凭证')).toBeNull();
  expect(gap.queryByText('授权 AI 补证')).toBeNull();
  expect(gap.queryByText('和 AI 核对')).toBeNull();
  expect(gap.getByRole('button', { name: '配置 AI' })).toBeEnabled();
  await selectStoryTool('修改意见');
  const comments = within(
    await screen.findByRole('dialog', { name: '修改意见' }),
  );
  expect(
    await comments.findByRole('button', { name: '添加修改意见' }),
  ).toBeEnabled();
  expect(
    comments.queryByRole('button', { name: '生成 AI 修订草稿' }),
  ).toBeNull();
  fireEvent.click(comments.getByRole('button', { name: '关闭' }));
  const dispute = within(
    await screen.findByRole('article', { name: '交付记录' }),
  );
  fireEvent.click(dispute.getByRole('button', { name: '报告缺口' }));
  await waitFor(() =>
    expect(api.agentMock.liveModel()?.document.disputes?.[0]?.status).toBe(
      'gap_reported',
    ),
  );
  expect(requests.starts).toHaveLength(0);
  expect(screen.queryByText(/授权 AI 补证/)).toBeNull();
});

it('supplements only the selected gap and keeps the supplied facts on failure', async () => {
  const model = disputeFixture();
  const { card, requests, revision, selection, finish, composer, input } =
    await setup(model);
  await selectReviewItem('付款确认');
  const dispute = await card('付款确认');
  fireEvent.click(dispute.getByText('补充凭证'));
  const facts = '签收人王女士，核验归档回单 874。';
  const source = dispute.getByRole('textbox', {
    name: '事实或凭证来源（选填）',
  });
  fireEvent.change(source, { target: { value: facts } });
  expect(requests.starts).toHaveLength(0);
  fireEvent.click(dispute.getByRole('button', { name: '授权 AI 补证' }));
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  expect(requests.starts[0]).toMatchObject({
    mode: 'W',
    selection,
    action: {
      kind: 'prompt',
      text: expect.stringContaining(facts),
      review: {
        revision,
        target: { kind: 'dispute', id: 'dispute.1', supplement: true },
      },
    },
  });
  const toggle = within(
    source.closest<HTMLElement>('[data-story-step]')!,
  ).getByRole('button', { expanded: true });
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(screen.queryByRole('article', { name: '付款确认' })).toBeNull(),
  );
  expect(source.isConnected).toBe(false);
  finish(0, 'failed');
  fireEvent.click(toggle);
  const reopened = await card('付款确认');
  fireEvent.click(reopened.getByText('补充凭证'));
  await reopened.findByText(/本轮未能确认保存/);
  expect(
    reopened.getByRole('textbox', { name: '事实或凭证来源（选填）' }),
  ).toHaveValue(facts);
  expect((await card('交付记录')).queryByText(/本轮未能确认保存/)).toBeNull();

  fireEvent.change(input, { target: { value: '目前仍缺什么证据？' } });
  fireEvent.click(composer.getByRole('button', { name: '仅发送问题' }));
  await waitFor(() => expect(requests.starts).toHaveLength(2));
  expect(requests.starts[1]).toMatchObject({
    mode: 'R',
    selection,
    action: {
      kind: 'prompt',
      review: { revision, target: { kind: 'dispute', id: 'dispute.1' } },
    },
  });
  const action = requests.starts[1]?.action;
  expect(action?.kind === 'prompt' && action.review?.target).not.toHaveProperty(
    'supplement',
  );
});

it.each([false, true])(
  'continues the comment task instead of a prior discussion (comment edited: %s)',
  async (edited) => {
    const model = createReadyChainStoryFixture();
    const story = model.stories[0]!;
    const step = evidenceScene(story).steps[0]!;
    const { api, requests, card, composer, input, publish } =
      await setup(model);
    await selectReviewItem(firstName);
    fireEvent.click(
      (await card(firstName)).getByRole('button', { name: '继续讨论' }),
    );
    expect(composer.getByRole('button', { name: '仅发送问题' })).toBeVisible();
    const reading = within(
      await screen.findByRole('region', { name: '业务故事' }),
    );
    fireEvent.click(
      await reading.findByRole('button', { name: '添加修改意见' }),
    );
    const text = '按供应商签收的采购合同补充说明。';
    fireEvent.change(reading.getByRole('textbox'), { target: { value: text } });
    fireEvent.click(reading.getByRole('button', { name: '保存修改意见' }));
    await selectStoryTool('修改意见');
    const comments = within(
      await screen.findByRole('dialog', { name: '修改意见' }),
    );
    fireEvent.click(comments.getByRole('button', { name: '生成 AI 修订草稿' }));
    await waitFor(() =>
      expect((input as HTMLTextAreaElement).value).toContain('1 条原始意见'),
    );
    expect(requests.starts).toHaveLength(0);
    fireEvent.click(composer.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(requests.starts).toHaveLength(1));
    const stepRef = canonicalStepRef(story.id, step.id);
    expect(requests.starts[0]).toMatchObject({
      mode: 'W',
      selection: { flowId: story.id, stepRef },
      action: {
        kind: 'prompt',
        review: {
          revision: api.agentMock.liveModel()!.revision,
          target: {
            kind: 'comments',
            comments: [
              { storyId: story.id, stepId: step.id, stepRef, comment: text },
            ],
          },
        },
      },
    });
    const original = requests.starts[0]!;
    const candidate = '按盖章的合同版本';
    publish(0, [
      { kind: 'task.started', mode: 'W' },
      {
        kind: 'task.blocked',
        reason: 'facts',
        questions: ['用哪个版本？'],
        candidates: [candidate],
      },
      {
        kind: 'task.finished',
        status: 'blocked',
        saved: false,
        verified: false,
      },
    ]);
    if (edited) {
      await selectStoryTool('修改意见');
      const queue = within(
        await screen.findByRole('dialog', { name: '修改意见' }),
      );
      fireEvent.click(queue.getByRole('button', { name: '编辑' }));
      fireEvent.change(queue.getByRole('textbox', { name: '修改意见原话' }), {
        target: { value: '以合同归档清单为准。' },
      });
      fireEvent.click(queue.getByRole('button', { name: '保存修改意见' }));
      fireEvent.click(queue.getByRole('button', { name: '关闭' }));
    }
    fireEvent.click(await composer.findByRole('button', { name: candidate }));
    expect(input).toHaveValue(candidate);
    fireEvent.click(composer.getByRole('button', { name: '发送' }));
    if (edited) {
      await screen.findByText(
        '修改意见或故事已变化，请从意见列表重新生成草稿。',
      );
      expect(requests.starts).toHaveLength(1);
      return;
    }
    await waitFor(() => expect(requests.starts).toHaveLength(2));
    expect(requests.starts[1]).toMatchObject({
      taskId: original.taskId,
      mode: 'W',
      selection: original.selection,
      action: {
        ...(original.action as Extract<
          typeof original.action,
          { kind: 'prompt' }
        >),
        text: candidate,
      },
    });
    expect(api.calls.persistence).toHaveLength(0);
  },
);

it('keeps submitted opinions without a commit receipt, then removes only the committed batch', async () => {
  const { requests, composer, input, publish } = await setup(
    createReadyChainStoryFixture(),
  );
  const opinion = '交付日期按签字后的第二个工作日计算。';
  await selectStoryTool('修改意见');
  const list = within(await screen.findByRole('dialog', { name: '修改意见' }));
  fireEvent.click(await list.findByRole('button', { name: '添加修改意见' }));
  const reading = within(screen.getByRole('region', { name: '业务故事' }));
  fireEvent.change(await reading.findByRole('textbox'), {
    target: { value: opinion },
  });
  fireEvent.click(reading.getByRole('button', { name: '保存修改意见' }));
  const openComments = async () => {
    await selectStoryTool('修改意见');
    return within(await screen.findByRole('dialog', { name: '修改意见' }));
  };
  fireEvent.change(input, { target: { value: '另一份修改还没写完' } });
  let queue = await openComments();
  fireEvent.click(queue.getByRole('button', { name: '生成 AI 修订草稿' }));
  fireEvent.click(await composer.findByRole('button', { name: '保留原文' }));
  expect(input).toHaveValue('另一份修改还没写完');
  expect(composer.queryByText('发送后按原始意见修订')).toBeNull();
  expect(requests.starts).toHaveLength(0);
  queue = await openComments();
  expect(await queue.findByText(opinion)).toBeVisible();
  fireEvent.click(queue.getByRole('button', { name: '生成 AI 修订草稿' }));
  fireEvent.click(await composer.findByRole('button', { name: '替换原文' }));
  fireEvent.click(composer.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  publish(0, [
    { kind: 'task.started', mode: 'W' },
    {
      kind: 'task.finished',
      status: 'completed',
      saved: true,
      verified: false,
    },
  ]);
  queue = await openComments();
  expect(await queue.findByText(opinion)).toBeVisible();
  fireEvent.click(queue.getByRole('button', { name: '生成 AI 修订草稿' }));
  fireEvent.click(composer.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(requests.starts).toHaveLength(2));
  publish(1, [
    { kind: 'task.started', mode: 'W' },
    {
      kind: 'model.committed',
      operationId: crypto.randomUUID(),
      checkpoint: { kind: 'checkpoint', id: 'committed-opinions' },
      changes: [{ kind: 'story', id: 'revised-story' }],
      checks: [],
    },
    {
      kind: 'task.finished',
      status: 'completed',
      saved: true,
      verified: false,
    },
  ]);
  queue = await openComments();
  expect(queue.queryByText(opinion)).toBeNull();
});

it('retries a failed review question under its original read-only target', async () => {
  const { requests, card, composer, input, publish } = await setup();
  await selectReviewItem(firstName);
  fireEvent.click(
    (await card(firstName)).getByRole('button', { name: '继续讨论' }),
  );
  fireEvent.change(input, { target: { value: '这个期限有什么依据？' } });
  fireEvent.click(composer.getByRole('button', { name: '仅发送问题' }));
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  publish(0, [
    { kind: 'task.started', mode: 'R' },
    { kind: 'task.blocked', reason: 'failed', code: 'provider_error' },
    { kind: 'task.finished', status: 'failed', saved: false, verified: false },
  ]);
  await composer.findByRole('button', { name: '重新查询' });
  fireEvent.click(
    (await card(secondName)).getByRole('button', { name: '继续讨论' }),
  );
  expect(composer.queryByRole('button', { name: '重新查询' })).toBeNull();
  fireEvent.click(
    (await card(firstName)).getByRole('button', { name: '继续讨论' }),
  );
  fireEvent.click(await composer.findByRole('button', { name: '重新查询' }));
  await waitFor(() => expect(requests.starts).toHaveLength(2));
  const original = requests.starts[0]!;
  expect(requests.starts[1]).toMatchObject({
    taskId: original.taskId,
    mode: 'R',
    selection: original.selection,
    action: original.action,
  });
});

it('starts a new task with only the EML text after a new conversation and removes the draft on commit', async () => {
  const { requests, composer, publish, finish } = await setup();
  const program = 'evidence 差异单';
  const openDraft = async () => {
    fireEvent.keyDown(composer.getByRole('button', { name: '工具' }), {
      key: 'Enter',
    });
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'EML 工作稿' }),
    );
    return composer.findByRole('textbox', { name: 'EML 工作稿' });
  };
  fireEvent.click(await composer.findByRole('radio', { name: '编辑模型' }));
  fireEvent.change(await openDraft(), { target: { value: program } });
  fireEvent.click(composer.getByRole('button', { name: '预检工作稿' }));
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  finish(0);
  fireEvent.keyDown(composer.getByRole('button', { name: '会话菜单' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: '新对话' }));
  expect(await openDraft()).toHaveValue(program);
  expect(composer.getByRole('button', { name: '申请提交' })).toBeDisabled();
  expect(requests.starts).toHaveLength(1);
  fireEvent.click(composer.getByRole('button', { name: '预检工作稿' }));
  await waitFor(() => expect(requests.starts).toHaveLength(2));
  expect(requests.starts[1]?.taskId).not.toBe(requests.starts[0]?.taskId);
  expect(requests.starts[1]?.action).toEqual({
    kind: 'eml',
    program,
    intent: 'preview',
  });
  publish(1, [
    { kind: 'task.started', mode: 'W' },
    {
      kind: 'draft.checked',
      operationId: crypto.randomUUID(),
      diff: [],
      gaps: [],
      impact: [],
      requiredApprovals: [],
    },
    {
      kind: 'task.finished',
      status: 'completed',
      saved: false,
      verified: true,
    },
  ]);
  expect(await openDraft()).toHaveValue(program);
  fireEvent.click(composer.getByRole('button', { name: '申请提交' }));
  await waitFor(() => expect(requests.starts).toHaveLength(3));
  expect(requests.starts[2]?.action).toMatchObject({
    kind: 'eml',
    program,
    intent: 'apply',
  });
  publish(
    2,
    [
      { kind: 'task.started', mode: 'W' },
      {
        kind: 'model.committed',
        operationId: crypto.randomUUID(),
        checkpoint: { kind: 'checkpoint', id: 'committed-eml' },
        changes: [{ kind: 'story', id: 'revised-story' }],
        checks: [],
      },
      {
        kind: 'task.finished',
        status: 'completed',
        saved: true,
        verified: true,
      },
    ],
    requests.starts[1]?.taskId === requests.starts[2]?.taskId ? 3 : 0,
  );
  expect(await openDraft()).toHaveValue('');
});

it('does not restore a pending EML approval on returning to its step', async () => {
  const { api, requests, composer, publish, revision } = await setup();
  const decide = vi.spyOn(api.projects, 'decideModeling');
  await selectStep(2);
  fireEvent.click(await composer.findByRole('radio', { name: '编辑模型' }));
  fireEvent.keyDown(composer.getByRole('button', { name: '工具' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'EML 工作稿' }));
  fireEvent.change(composer.getByRole('textbox', { name: 'EML 工作稿' }), {
    target: { value: 'evidence 差异单' },
  });
  fireEvent.click(composer.getByRole('button', { name: '申请提交' }));
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  const operationId = crypto.randomUUID();
  publish(0, [
    { kind: 'task.started', mode: 'W' },
    {
      kind: 'task.blocked',
      reason: 'approval',
      operationId,
      proposal: {
        operationId,
        proposalRef: { kind: 'proposal', id: 'pending-eml' },
        digest: 'b'.repeat(64),
        base: { revision, digest: 'a'.repeat(64) },
        expires: Date.now() + 60000,
        diff: [],
        impact: [],
      },
    },
    { kind: 'task.finished', status: 'blocked', saved: false, verified: false },
  ]);
  const approve = { name: '批准本次修改' };
  expect(await composer.findByRole('button', approve)).toBeEnabled();
  await selectStep(1);
  await selectStep(2);
  expect(composer.getByRole('button', approve)).toBeDisabled();
  expect(composer.getByRole('button', { name: '拒绝本次修改' })).toBeEnabled();
  expect(composer.getByText(/拒绝本次修改，再重新预检/)).toBeVisible();
  expect(decide).not.toHaveBeenCalled();
});

it('keeps an approval actionable after collapsing and reopening the conversation', async () => {
  const { api, requests, card, composer, revision, publish } = await setup();
  await selectReviewItem(firstName);
  const decide = vi
    .spyOn(api.projects, 'decideModeling')
    .mockResolvedValue(undefined as never);
  fireEvent.click(
    (await card(firstName)).getByRole('button', {
      name: `采用「${alternative}」`,
    }),
  );
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  const operationId = crypto.randomUUID();
  const proposalRef = { kind: 'proposal' as const, id: 'pending' };
  const digest = 'b'.repeat(64);
  publish(0, [
    { kind: 'task.started', mode: 'W' },
    {
      kind: 'task.blocked',
      reason: 'approval',
      operationId,
      proposal: {
        operationId,
        proposalRef,
        digest,
        base: { revision, digest: 'a'.repeat(64) },
        expires: Date.now() + 60000,
        diff: [],
        impact: [],
      },
    },
    { kind: 'task.finished', status: 'blocked', saved: false, verified: false },
  ]);
  const approve = { name: '批准本次修改' };
  expect(await composer.findByRole('button', approve)).toBeEnabled();
  fireEvent.click(composer.getByRole('button', { name: '收起对话' }));
  expect(composer.queryByRole('button', approve)).toBeNull();
  fireEvent.click(composer.getByRole('button', { name: '展开对话' }));
  const action = await composer.findByRole('button', approve);
  await act(async () => fireEvent.click(action));
  expect(decide).toHaveBeenCalledExactlyOnceWith(
    requests.starts[0]!.handle,
    requests.starts[0]!.taskId,
    { proposalRef, digest, approved: true },
  );
});

it('undoes a saved review in the checkpoint owner even after moving to another story step', async () => {
  const { requests, card, composer, publish, revision } = await setup();
  await selectReviewItem(firstName);
  fireEvent.click(
    (await card(firstName)).getByRole('button', {
      name: `采用「${alternative}」`,
    }),
  );
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  const checkpoint = { kind: 'checkpoint' as const, id: 'saved-review' };
  publish(0, [
    { kind: 'task.started', mode: 'W' },
    {
      kind: 'model.committed',
      operationId: crypto.randomUUID(),
      checkpoint,
      changes: [{ kind: 'story', id: 'adjusted' }],
      checks: [],
    },
    {
      kind: 'task.finished',
      status: 'completed',
      saved: true,
      verified: false,
    },
  ]);
  await selectStep(2);
  fireEvent.click(
    await composer.findByRole('button', { name: '撤销本次修改' }),
  );
  await waitFor(() => expect(requests.starts).toHaveLength(2));
  const original = requests.starts[0]!;
  expect(requests.starts[1]).toMatchObject({
    taskId: original.taskId,
    mode: 'W',
    selection: original.selection,
  });
  expect(requests.starts[1]?.action).toEqual({
    kind: 'undo',
    checkpoint,
    base: { revision, digest: 'a'.repeat(64) },
  });
});
