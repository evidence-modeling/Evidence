import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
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
} from '../../../tests/editorScreenFixture';
import { EditorScreen } from './EditorScreen';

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
            sequence: index + 1,
          },
        },
      }),
    ),
  );
}

async function setup(model = createDesktopStoryFixture()) {
  const story = model.stories[0]!;
  const step = story.steps[0]!;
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
  const card = async (name: string) =>
    within(await screen.findByRole('article', { name }));
  const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
  const input = composer.getByRole('textbox', { name: '业务场景' });
  const publish = (index: number, events: readonly LocalEvent[]) =>
    publishEvents(
      emit,
      requests.starts[index]!,
      api.agentMock.liveModel()!.revision,
      events,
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

it('sends questions read-only and applies an explicit natural-language correction in a distinct W task', async () => {
  const { api, requests, card, composer, input, finish, revision, selection } =
    await setup();
  const assumption = await card(firstName);
  fireEvent.click(assumption.getByRole('button', { name: '继续讨论' }));
  expect(composer.getAllByText(`待确认 · ${firstName}`).length).toBeGreaterThan(
    0,
  );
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
  expect(assumption.getByText(`当前口径 · ${currentChoice}`)).toBeVisible();
  expect(api.calls.persistence).toHaveLength(0);
  finish(1, 'failed');
  expect(
    await composer.findByText('未能确认保存，请核对模型与对话。'),
  ).toBeVisible();
  expect(assumption.getByText('待确认（发版卡口）')).toBeVisible();
});

it('discards the previous target’s unsent correction when switching assumptions', async () => {
  const { requests, card, composer, input, selection, revision } =
    await setup();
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
  fireEvent.click(
    (await card(firstName)).getByRole('button', { name: '稍后处理' }),
  );
  expect(screen.getByRole('button', { name: '待确认 2' })).toBeVisible();
  const inbox = within(screen.getByRole('region', { name: '待确认收件箱' }));
  expect(
    inbox.getByRole('button', { name: new RegExp(firstName) }),
  ).toBeVisible();
  expect(api.calls.persistence).toHaveLength(0);
  expect(requests.starts).toHaveLength(0);
});

it('binds a field question to the current rendered receipt rather than the composer’s previous mode', async () => {
  const model = createReadyChainStoryFixture();
  const story = model.stories[0]!;
  const step = story.steps[0]!;
  const api = readyProject(model);
  const requests = spyModelingRequests(api);
  render(<EditorScreen rootPath="/models/procurement" />);
  await readyCanvas();
  const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
  fireEvent.click(composer.getByRole('radio', { name: '编辑模型' }));
  await selectStoryTool('字段审阅');
  const fields = within(
    await screen.findByRole('dialog', { name: '字段审阅' }),
  );
  const field = fields
    .getAllByRole('button', { name: /^审阅字段 / })
    .find((button) => button.dataset.fieldReviewName)!;
  const fieldName = field.dataset.fieldReviewName!;
  fireEvent.keyDown(field, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: '询问此字段' }));
  const send = await composer.findByRole('button', { name: '仅发送问题' });
  fireEvent.change(composer.getByRole('textbox', { name: '业务场景' }), {
    target: { value: '这个字段来自哪张凭证？' },
  });
  fireEvent.click(send);
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  expect(requests.starts[0]).toMatchObject({
    mode: 'R',
    selection: {
      flowId: story.id,
      stepRef: canonicalStepRef(story.id, step.id),
    },
    action: {
      kind: 'prompt',
      review: {
        revision: api.agentMock.liveModel()!.revision,
        target: { kind: 'field', entityId: step.workObjectRef, fieldName },
      },
    },
  });
});

it.each([false, true])(
  'continues the comment task instead of a prior discussion (comment edited: %s)',
  async (edited) => {
    const model = createReadyChainStoryFixture();
    const story = model.stories[0]!;
    const step = story.steps[0]!;
    const { api, requests, card, composer, input, publish } =
      await setup(model);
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

it('retries a failed review question under its original read-only target', async () => {
  const { requests, card, composer, input, publish } = await setup();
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
  await composer.findByRole('button', { name: '重新核对' });
  fireEvent.click(
    (await card(secondName)).getByRole('button', { name: '继续讨论' }),
  );
  expect(composer.queryByRole('button', { name: '重新核对' })).toBeNull();
  fireEvent.click(
    (await card(firstName)).getByRole('button', { name: '继续讨论' }),
  );
  fireEvent.click(await composer.findByRole('button', { name: '重新核对' }));
  await waitFor(() => expect(requests.starts).toHaveLength(2));
  const original = requests.starts[0]!;
  expect(requests.starts[1]).toMatchObject({
    taskId: original.taskId,
    mode: 'R',
    selection: original.selection,
    action: original.action,
  });
});

it('keeps an approval actionable after collapsing and reopening the conversation', async () => {
  const { api, requests, card, composer, revision, publish } = await setup();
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
  const reading = within(screen.getByRole('region', { name: '业务故事' }));
  fireEvent.click(reading.getByRole('button', { name: '下一步' }));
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
