import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { issueScene } from '@evidence/model-core/testing';
import { canonicalStepRef, createEmptyDomainModel } from '@evidence/schema';
import {
  installDesktopApi,
  projectSummary,
  type DesktopApiMock,
} from '@evidence/desktop-testing/desktopApi';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import { openProcurementReview } from '../../../tests/fulfillmentReview';
import { EditorScreen } from './EditorScreen';
import {
  commandPatch,
  copyProcurementStory,
  readyCanvas,
  readyEngineeringCanvas,
  readyProject,
  selectCanvasFlow,
  showBusiness,
  showEngineering,
} from '../../../tests/editorScreenFixture';
import {
  captureRuntimeEvents,
  spyModelingRequests,
} from '../../../tests/modelingFixture';

const composer = () => within(screen.getByRole('region', { name: 'AI 指令' }));

function selectSecondSentence(
  prose: Awaited<ReturnType<typeof openProcurementReview>>,
) {
  fireEvent.click(prose.getByRole('button', { name: /发起交付请求/ }));
}

function requestCall(api: DesktopApiMock, method: string) {
  const calls = vi.mocked(api.projects.request).mock.calls;
  return [...calls]
    .reverse()
    .find(([, calledMethod]) => calledMethod === method)?.[2];
}

async function openEditor(history?: Parameters<typeof spyModelingRequests>[1]) {
  const document = createDesktopStoryFixture();
  const api = readyProject(document);
  const modeling = spyModelingRequests(api, history);
  render(<EditorScreen rootPath="/models/procurement" />);
  await readyCanvas();
  await showEngineering();
  return { api, modeling, modelDocument: document };
}

async function beginPauseTest(
  text: string,
  { blank = false, selectedFlow = false } = {},
) {
  const api = readyProject(
    blank ? createEmptyDomainModel() : createDesktopStoryFixture(),
  );
  const emit = captureRuntimeEvents(api);
  const modeling = spyModelingRequests(api);
  render(<EditorScreen rootPath="/models/procurement" />);
  await readyCanvas();
  await showEngineering();
  if (selectedFlow) await selectCanvasFlow();
  const region = composer();
  fireEvent.click(
    region.getByRole('radio', { name: selectedFlow ? '仅讨论' : '编辑模型' }),
  );
  fireEvent.change(region.getByPlaceholderText('继续讲，或者告诉我哪里不对…'), {
    target: { value: text },
  });
  fireEvent.click(region.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(modeling.starts).toHaveLength(1));
  const start = modeling.starts[0];
  const live = api.agentMock.liveModel();
  assert(start, 'Expected a modeling turn to start');
  assert(live, 'Expected an open editor session');
  const { taskId, turnId, mode } = start;
  expect(mode).toBe(selectedFlow ? 'R' : 'W');
  showBusiness();
  const common = {
    version: 1 as const,
    taskId,
    turnId,
    base: { revision: live.revision, digest: 'a'.repeat(64) },
  };
  const publish = (events: ModelingWorkbenchEvent[]) =>
    act(() => {
      for (const event of events)
        emit({ type: 'modeling', sessionId: live.editorId, data: { event } });
    });
  return { region, common, mode, publish };
}

describe('modeling conversation', () => {
  afterEach(() => {
    sessionStorage.removeItem('modeling-task:editor');
  });
  it('restores only the matching step’s EML after navigation and requires a fresh preview', async () => {
    const model = createDesktopStoryFixture();
    const primary = model.stories[0]!;
    model.stories.push(
      copyProcurementStory(primary, 'alternate', '另一条采购故事'),
    );
    const api = readyProject(model);
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await selectCanvasFlow();
    const region = composer();
    const selectStep = async (number: number) => {
      const step = await waitFor(() => {
        const element = screen
          .getByRole('region', { name: '业务故事' })
          .querySelector<HTMLElement>(`[data-story-step="${number}"]`);
        assert(element);
        return element;
      });
      if (!step.hasAttribute('aria-current'))
        fireEvent.click(step.querySelector('[data-story-step-toggle]')!);
      await waitFor(() => expect(step).toHaveAttribute('aria-current', 'step'));
    };
    const openDraft = async () => {
      expect(
        region.getByRole('radio', { name: '仅讨论', checked: true }),
      ).toBeVisible();
      fireEvent.click(region.getByRole('radio', { name: '编辑模型' }));
      fireEvent.keyDown(region.getByRole('button', { name: '工具' }), {
        key: 'Enter',
      });
      fireEvent.click(
        await screen.findByRole('menuitem', { name: 'EML 工作稿' }),
      );
      return region.findByRole('textbox', { name: 'EML 工作稿' });
    };
    await selectStep(2);
    const program = 'evidence 差异单\n  quantity: integer\n';
    fireEvent.change(await openDraft(), { target: { value: program } });
    await selectStep(3);
    const third = await openDraft();
    expect(third).toHaveValue('');
    fireEvent.change(third, { target: { value: 'evidence 签收单' } });
    await selectCanvasFlow(/另一条采购故事/);
    await selectStep(2);
    expect(await openDraft()).toHaveValue('');
    await selectCanvasFlow();
    await selectStep(2);
    expect(await openDraft()).toHaveValue(program);
    expect(region.getByText(/已恢复这一步的工作稿/)).toBeVisible();
    expect(region.getByRole('button', { name: '申请提交' })).toBeDisabled();
    expect(modeling.starts).toHaveLength(0);
    fireEvent.click(region.getByRole('button', { name: '预检工作稿' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'W',
      selection: {
        flowId: primary.id,
        stepRef: canonicalStepRef(primary.id, issueScene(primary).steps[1]!.id),
      },
      action: { kind: 'eml', intent: 'preview', program },
    });
  });

  it('keeps the literal composer tokens and sends the current story selection through modeling.start', async () => {
    const { modeling, modelDocument } = await openEditor();
    const story = modelDocument.stories[0]!;
    await selectCanvasFlow();
    const region = composer();
    const input = region.getByPlaceholderText('继续讲，或者告诉我哪里不对…');
    expect(screen.getByRole('region', { name: 'AI 指令' })).toBeVisible();
    expect(
      document.querySelector('[data-slot="editor-ai-input-row"]'),
    ).toBeVisible();
    expect(input).toHaveAttribute('data-canvas-composer');
    expect(region.getByRole('radiogroup', { name: '对话模式' })).toBeVisible();
    fireEvent.change(input, { target: { value: '核对采购订单的交付边界' } });
    fireEvent.click(region.getByRole('radio', { name: '仅讨论' }));
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'R',
      selection: expect.objectContaining({ flowId: story.id }),
      action: { kind: 'prompt', text: '核对采购订单的交付边界' },
    });
    expect(modeling.starts[0]?.taskId).toBeTruthy();
    expect(modeling.starts[0]?.turnId).toBeTruthy();
    const thread = within(region.getByRole('region', { name: '画布 AI 对话' }));
    expect(await thread.findByText('核对采购订单的交付边界')).toBeVisible();
    expect(region.getAllByRole('textbox')).toHaveLength(1);
    expect(region.getByRole('button', { name: '发送' })).toBeDisabled();
    fireEvent.click(thread.getByRole('button', { name: '收起对话' }));
    fireEvent.click(region.getByRole('button', { name: '展开对话' }));
    expect(await region.findByText('核对采购订单的交付边界')).toBeVisible();
    expect(modeling.starts).toHaveLength(1);
  });

  it.each(['R', 'W'] as const)(
    'defaults a selected graph object to read-only and sends only the chosen %s permission',
    async (permission) => {
      const model = createDesktopStoryFixture();
      const api = readyProject(model);
      const requests = spyModelingRequests(api);
      render(<EditorScreen rootPath="/models/procurement" />);
      await readyEngineeringCanvas();
      const region = composer();
      fireEvent.click(region.getByRole('radio', { name: '编辑模型' }));
      const graph = within(
        screen.getByRole('complementary', { name: '伴随四色图' }),
      );
      const node = await graph.findByRole('button', { name: /^交付请求（/ });
      fireEvent.keyDown(node, { key: 'Enter' });
      expect(
        region.getByRole('radio', { name: '仅讨论', checked: true }),
      ).toBeVisible();
      fireEvent.keyDown(region.getByRole('button', { name: '工具' }), {
        key: 'Enter',
      });
      const eml = await screen.findByRole('menuitem', { name: 'EML 工作稿' });
      expect(eml).toHaveAttribute('aria-disabled', 'true');
      fireEvent.keyDown(eml, { key: 'Escape' });
      if (permission === 'W')
        fireEvent.click(region.getByRole('radio', { name: '编辑模型' }));
      fireEvent.change(region.getByRole('textbox', { name: '业务场景' }), {
        target: { value: '核对这张单子的用途。' },
      });
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(requests.starts).toHaveLength(1));
      expect(requests.starts[0]).toMatchObject({
        mode: permission,
        action: {
          review: {
            target: {
              kind: 'entity',
              id: issueScene(model.stories[0]!).steps[1]!.objectRef,
            },
          },
        },
      });
    },
  );

  it('requires an explicit business proposal and never inherits engineering or prior permissions', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const emit = captureRuntimeEvents(api);
    const requests = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    const prose = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    fireEvent.click(prose.getByRole('button', { name: /签署采购协议/ }));
    const region = composer();
    const input = region.getByRole('textbox', { name: '业务场景' });
    const select = (name: string) =>
      fireEvent.click(region.getByRole('radio', { name }));
    const send = async (text: string) => {
      const index = requests.starts.length;
      fireEvent.change(input, { target: { value: text } });
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(requests.starts).toHaveLength(index + 1));
      const start = requests.starts[index]!;
      const live = api.agentMock.liveModel()!;
      const common = {
        version: 1 as const,
        taskId: start.taskId,
        turnId: start.turnId,
        base: { revision: live.revision, digest: 'a'.repeat(64) },
      };
      act(() => {
        const events: ModelingWorkbenchEvent[] = [
          {
            ...common,
            sequence: 1,
            kind: 'task.started',
            mode: start.mode,
            selection: start.selection,
          },
          {
            ...common,
            sequence: 2,
            kind: 'task.finished',
            status: 'completed',
            saved: false,
            verified: true,
            answer: '请核对采购协议。',
          },
        ];
        for (const event of events)
          emit({ type: 'modeling', sessionId: live.editorId, data: { event } });
      });
      return start;
    };
    await showEngineering();
    select('编辑模型');
    showBusiness();
    expect(
      region.getByRole('radio', { name: '先讨论', checked: true }),
    ).toBeVisible();
    expect(input).toHaveAccessibleDescription(/只读/);
    const read = await send('把核对人改成仓管员');
    expect(read).toMatchObject({
      mode: 'R',
      selection: { flowId: 'procurement', stepRef: 'procurement#step-1' },
      action: { business: true, text: expect.stringContaining('签署采购协议') },
    });
    select('提出修改');
    expect(input).toHaveAccessibleDescription(/仍需核对变更/);
    expect(requests.starts).toHaveLength(1);
    const write = await send('把核对人改成仓管员');
    expect(write).toMatchObject({
      mode: 'W',
      selection: read.selection,
      action: { text: '把核对人改成仓管员' },
    });
    expect(write.taskId).not.toBe(read.taskId);
    select('先讨论');
    select('提出修改');
    const next = await send('请核对签收日期');
    expect(next.mode).toBe('W');
    expect(next.taskId).not.toBe(write.taskId);
    selectSecondSentence(prose);
    expect(
      region.getByRole('radio', { name: '先讨论', checked: true }),
    ).toBeVisible();
    const second = await send('交付时间呢？');
    expect(second).toMatchObject({
      mode: 'R',
      selection: { flowId: 'procurement', stepRef: 'procurement#step-2' },
    });
    expect(second.taskId).not.toBe(next.taskId);
  });

  it('revokes step edits when reading a field, even after returning to the same receipt', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const { starts } = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    const prose = await openProcurementReview();
    selectSecondSentence(prose);
    const region = composer();
    fireEvent.click(region.getByRole('radio', { name: '提出修改' }));
    const field = prose.getByRole('button', { name: /^截止时间/ });
    fireEvent.click(field);
    expect(region.queryByRole('radio', { name: '提出修改' })).toBeNull();
    fireEvent.click(field);
    expect(
      region.getByRole('radio', { name: '先讨论', checked: true }),
    ).toBeVisible();
    fireEvent.click(field);
    await showEngineering();
    expect(region.queryByRole('radio', { name: '编辑模型' })).toBeNull();
    const input = region.getByRole('textbox', { name: '业务场景' });
    expect(input).toHaveAccessibleDescription('仅讨论，不修改模型');
    fireEvent.change(input, { target: { value: '请调整截止时间' } });
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(starts).toHaveLength(1));
    expect(starts[0]).toMatchObject({
      mode: 'R',
      selection: { flowId: 'procurement', stepRef: 'procurement#step-2' },
      action: {
        kind: 'prompt',
        text: expect.stringMatching(/截止时间.*expired_at/),
      },
    });
  });

  it('asks a read-only question about the selected second sentence without moving the workbench or losing the draft', async () => {
    const model = createDesktopStoryFixture();
    const story = model.stories[0]!;
    const api = readyProject(model);
    const emit = captureRuntimeEvents(api);
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    const prose = await openProcurementReview();
    const region = composer();
    const input = region.getByRole('textbox', { name: '业务场景' });
    fireEvent.change(input, { target: { value: '这一句呢？' } });
    const expectFirstStep = () =>
      expect(
        prose.getByRole('button', { name: /签署采购协议/ }),
      ).toHaveAttribute('aria-current', 'step');
    expectFirstStep();
    expect(region.getByText(/采购协议 · 第 1 步/)).toBeVisible();

    selectSecondSentence(prose);
    const sentence = prose
      .getByRole('button', { name: /发起交付请求/ })
      .getAttribute('aria-label');
    expect(region.getByText(/交付请求 · 第 2 步/)).toBeVisible();
    expect(input).toHaveValue('这一句呢？');
    expect(prose.getByRole('button', { name: /发起交付请求/ })).toHaveAttribute(
      'aria-current',
      'step',
    );
    expect(screen.getByRole('article', { name: '业务单据' })).toBeVisible();
    expect(modeling.starts).toHaveLength(0);

    fireEvent.click(prose.getByRole('button', { name: /签署采购协议/ }));
    expectFirstStep();
    expect(region.getByText(/采购协议 · 第 1 步/)).toBeVisible();
    selectSecondSentence(prose);
    expect(input).toHaveValue('这一句呢？');
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'R',
      selection: {
        flowId: story.id,
        stepRef: canonicalStepRef(story.id, issueScene(story).steps[1]!.id),
      },
      action: {
        kind: 'prompt',
        business: true,
        text: `当前选中的故事原文（仅作上下文）：${JSON.stringify(sentence)}\n\n这一句呢？`,
      },
    });
    const { taskId, turnId, selection } = modeling.starts[0]!;
    const live = api.agentMock.liveModel()!;
    const scope = {
      version: 1 as const,
      taskId,
      turnId,
      base: { revision: live.revision, digest: 'a'.repeat(64) },
    };
    fireEvent.click(prose.getByRole('button', { name: /签署采购协议/ }));
    act(() => {
      const events: ModelingWorkbenchEvent[] = [
        { ...scope, sequence: 1, kind: 'task.started', mode: 'R', selection },
        {
          ...scope,
          sequence: 2,
          kind: 'task.finished',
          status: 'completed',
          saved: false,
          verified: true,
          answer: '这句说的是交付请求。',
          intent: 'modify_story',
        },
      ];
      for (const event of events)
        emit({ type: 'modeling', sessionId: live.editorId, data: { event } });
    });
    expect(await region.findByText('这句说的是交付请求。')).toBeVisible();
    expectFirstStep();
    expect(region.queryByRole('button', { name: '按这条修改故事' })).toBeNull();
    expect(modeling.starts).toHaveLength(1);
  });

  it.each(['suggestion', 'approval'])(
    'invalidates the first step’s %s when the selected step changes',
    async (stage) => {
      const api = readyProject(createDesktopStoryFixture());
      const emit = captureRuntimeEvents(api);
      const modeling = spyModelingRequests(api);
      const decide = vi
        .spyOn(api.projects, 'decideModeling')
        .mockResolvedValue(undefined as never);
      render(<EditorScreen rootPath="/models/procurement" />);
      const prose = within(
        await screen.findByRole('region', { name: '故事时间线' }),
      );
      fireEvent.click(prose.getByRole('button', { name: /签署采购协议/ }));
      const region = composer();
      fireEvent.change(region.getByRole('textbox', { name: '业务场景' }), {
        target: { value: '把采购协议改成当面签署。' },
      });
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(modeling.starts).toHaveLength(1));
      expect(modeling.starts[0]).toMatchObject({
        mode: 'R',
        selection: { flowId: 'procurement', stepRef: 'procurement#step-1' },
      });
      const { taskId, turnId, selection } = modeling.starts[0]!;
      const live = api.agentMock.liveModel()!;
      const scope = {
        version: 1 as const,
        taskId,
        turnId,
        base: { revision: live.revision, digest: 'a'.repeat(64) },
      };
      act(() => {
        const events: ModelingWorkbenchEvent[] = [
          { ...scope, sequence: 1, kind: 'task.started', mode: 'R', selection },
          {
            ...scope,
            sequence: 2,
            kind: 'task.finished',
            status: 'completed',
            saved: false,
            verified: true,
            answer: '可以修改采购协议。',
            intent: 'modify_story',
          },
        ];
        for (const event of events)
          emit({ type: 'modeling', sessionId: live.editorId, data: { event } });
      });
      fireEvent.click(
        await region.findByRole('button', { name: '按这条修改故事' }),
      );
      expect(region.getByRole('button', { name: '确认修改' })).toBeEnabled();
      expect(region.getByText(/范围：采购协议 · 第 1 步/)).toBeVisible();
      expect(modeling.starts).toHaveLength(1);
      if (stage === 'suggestion') {
        selectSecondSentence(prose);
        expect(region.queryByRole('button', { name: '确认修改' })).toBeNull();
        fireEvent.click(prose.getByRole('button', { name: /签署采购协议/ }));
        expect(
          region.queryByRole('button', { name: '按这条修改故事' }),
        ).toBeNull();
        expect(modeling.starts).toHaveLength(1);
        return;
      }
      fireEvent.click(region.getByRole('button', { name: '确认修改' }));
      await waitFor(() => expect(modeling.starts).toHaveLength(2));
      const write = modeling.starts[1]!;
      expect(write).toMatchObject({
        mode: 'W',
        selection,
        action: { text: '把采购协议改成当面签署。' },
      });
      const proposalRef = { kind: 'proposal' as const, id: 'first-step' };
      const digest = 'b'.repeat(64);
      act(() => {
        const boundary = {
          ...scope,
          taskId: write.taskId,
          turnId: write.turnId,
        };
        const events: ModelingWorkbenchEvent[] = [
          {
            ...boundary,
            sequence: 1,
            kind: 'task.started',
            mode: 'W',
            selection,
          },
          {
            ...boundary,
            sequence: 2,
            kind: 'task.blocked',
            reason: 'approval',
            proposal: {
              proposalRef,
              operationId: crypto.randomUUID(),
              digest,
              base: scope.base,
              expires: Date.now() + 60_000,
              diff: [],
              impact: [],
            },
          },
          {
            ...boundary,
            sequence: 3,
            kind: 'task.finished',
            status: 'blocked',
            saved: false,
            verified: false,
          },
        ];
        for (const event of events)
          emit({ type: 'modeling', sessionId: live.editorId, data: { event } });
      });
      const approve = await region.findByRole('button', {
        name: '批准本次修改',
      });
      expect(approve).toBeEnabled();
      selectSecondSentence(prose);
      expect(approve).toBeDisabled();
      expect(
        region.getByText('范围或权限已变化，请拒绝这项修改后重新发起请求。'),
      ).toBeVisible();
      fireEvent.click(approve);
      expect(decide).not.toHaveBeenCalled();
      fireEvent.click(prose.getByRole('button', { name: /签署采购协议/ }));
      expect(approve).toBeDisabled();
      fireEvent.click(approve);
      expect(decide).not.toHaveBeenCalled();
      selectSecondSentence(prose);
      fireEvent.click(region.getByRole('button', { name: '拒绝本次修改' }));
      await waitFor(() =>
        expect(decide).toHaveBeenCalledExactlyOnceWith(
          live.editorId,
          write.taskId,
          { proposalRef, digest, approved: false },
        ),
      );
    },
  );

  it.each(['候选回答', '自己填写', '切换步骤'])(
    'binds a read-only supplement to its original step: %s',
    async (choice) => {
      const api = readyProject(createDesktopStoryFixture());
      const emit = captureRuntimeEvents(api);
      const modeling = spyModelingRequests(api);
      render(<EditorScreen rootPath="/models/procurement" />);
      const prose = await openProcurementReview();
      selectSecondSentence(prose);
      const region = composer();
      const input = region.getByRole('textbox', { name: '业务场景' });
      fireEvent.change(input, { target: { value: '这句的交付时间怎么算？' } });
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(modeling.starts).toHaveLength(1));
      expect(modeling.starts[0]).toMatchObject({
        mode: 'R',
        selection: { flowId: 'procurement', stepRef: 'procurement#step-2' },
      });
      const { taskId, turnId, selection } = modeling.starts[0]!;
      const live = api.agentMock.liveModel()!;
      const scope = {
        version: 1 as const,
        taskId,
        turnId,
        base: { revision: live.revision, digest: 'a'.repeat(64) },
      };
      act(() => {
        const events: ModelingWorkbenchEvent[] = [
          { ...scope, sequence: 1, kind: 'task.started', mode: 'R', selection },
          {
            ...scope,
            sequence: 2,
            kind: 'task.finished',
            status: 'completed',
            saved: false,
            verified: true,
            unresolved: ['从哪天开始？'],
            candidates: ['从确认日开始'],
          },
        ];
        for (const event of events)
          emit({ type: 'modeling', sessionId: live.editorId, data: { event } });
      });
      const chosen = choice === '候选回答';
      const text = chosen ? '从确认日开始' : '从签收次日开始';
      if (chosen) fireEvent.change(input, { target: { value: '另一个问题' } });
      fireEvent.click(
        await region.findByRole('button', { name: chosen ? text : '自己填写' }),
      );
      if (chosen) {
        expect(input).toHaveValue('另一个问题');
        fireEvent.click(region.getByRole('button', { name: '替换原文' }));
      } else fireEvent.change(input, { target: { value: text } });
      expect(
        prose.getByRole('button', { name: /发起交付请求/ }),
      ).toHaveAttribute('aria-current', 'step');
      expect(region.getByText(/交付请求 · 第 2 步/)).toBeVisible();
      if (choice === '切换步骤') {
        fireEvent.click(prose.getByRole('button', { name: /签署采购协议/ }));
        expect(region.getByText(/采购协议 · 第 1 步/)).toBeVisible();
      }
      expect(input).toHaveValue(text);
      expect(modeling.starts).toHaveLength(1);
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(modeling.starts).toHaveLength(2));
      if (choice === '切换步骤') {
        expect(modeling.starts[1]?.taskId).not.toBe(taskId);
        expect(modeling.starts[1]).toMatchObject({
          mode: 'R',
          selection: { flowId: 'procurement', stepRef: 'procurement#step-1' },
          action: {
            kind: 'prompt',
            business: true,
            text: expect.stringContaining('签署采购协议'),
          },
        });
      } else
        expect(modeling.starts[1]).toMatchObject({
          taskId,
          selection,
          mode: 'R',
          action: { kind: 'prompt', business: true, text },
        });
      expect(modeling.starts[1]?.turnId).not.toBe(turnId);
    },
  );

  it('keeps a question unscoped after dismissing the story focus while a sentence is selected', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    const prose = await openProcurementReview();
    selectSecondSentence(prose);
    const region = composer();
    fireEvent.change(region.getByRole('textbox', { name: '业务场景' }), {
      target: { value: '请介绍你能怎样帮我。' },
    });
    fireEvent.click(region.getByRole('button', { name: '退出故事焦点' }));
    expect(region.queryByText(/交付请求 · 第 2 步/)).toBeNull();
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]?.selection).toBeUndefined();
    expect(modeling.starts[0]).toMatchObject({
      mode: 'R',
      action: { kind: 'prompt', text: '请介绍你能怎样帮我。' },
    });
  });

  it('shows live tool activity and unverified answer progress in the conversation', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const emit = captureRuntimeEvents(api);
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const region = composer();
    fireEvent.change(
      region.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
      {
        target: { value: '这笔订单可以交付吗？' },
      },
    );
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    const start = modeling.starts[0]!;
    const live = api.agentMock.liveModel()!;
    const base = { revision: live.revision, digest: 'a'.repeat(64) };
    const activityId = crypto.randomUUID();
    const guideRead = {
      version: 1,
      taskId: start.taskId,
      turnId: start.turnId,
      base,
      kind: 'task.activity',
      activityId,
      phase: 'tool',
      label: '查阅《修理与返还》指南',
      toolName: 'read_guide',
      callId: 'guide-1',
    } as const;
    const events: ModelingWorkbenchEvent[] = [
      {
        version: 1,
        taskId: start.taskId,
        turnId: start.turnId,
        sequence: 1,
        base,
        kind: 'task.started',
        mode: 'R',
      },
      { ...guideRead, sequence: 2, status: 'started' },
      { ...guideRead, sequence: 3, status: 'completed', outcome: 'ok' },
      {
        version: 1,
        taskId: start.taskId,
        turnId: start.turnId,
        sequence: 4,
        base,
        kind: 'task.activity',
        activityId: crypto.randomUUID(),
        phase: 'tool',
        status: 'started',
        label: '核对业务来源',
        toolName: 'inspect',
        callId: 'call-1',
      },
      {
        version: 1,
        taskId: start.taskId,
        turnId: start.turnId,
        sequence: 4,
        base,
        kind: 'assistant.draft',
        update: 1,
        text: '正在核对付款状态……',
      },
      {
        version: 1,
        taskId: start.taskId,
        turnId: start.turnId,
        sequence: 5,
        base,
        kind: 'task.finished',
        status: 'completed',
        answer: '已核实付款申请。',
        saved: false,
        verified: false,
      },
    ];
    const emitEvents = (events: ModelingWorkbenchEvent[]) =>
      act(() => {
        for (const event of events)
          emit({ type: 'modeling', sessionId: live.editorId, data: { event } });
      });
    emitEvents(events.slice(0, 2));
    expect(await region.findByText('正在核对建模要求…')).toBeVisible();
    expect(
      region.getByRole('button', { name: '查看核对过程', expanded: false }),
    ).toBeVisible();
    fireEvent.click(region.getByRole('button', { name: '收起对话' }));
    expect(
      region.getByRole('button', { name: '正在核对建模要求…' }),
    ).toBeVisible();
    emitEvents(events.slice(2, -1));
    fireEvent.click(
      await region.findByRole('button', { name: '正在核对业务流程…' }),
    );
    expect(await region.findByText('正在核对业务流程…')).toBeVisible();
    expect(region.queryByText('正在核对建模要求…')).toBeNull();
    expect(await region.findByText(/回答草稿/)).toBeVisible();
    expect(await region.findByText('正在核对付款状态……')).toBeVisible();
    act(() =>
      emit({
        type: 'modeling',
        sessionId: live.editorId,
        data: { event: events.at(-1) },
      }),
    );
    expect(await region.findByText('已核实付款申请。')).toBeVisible();
    expect(region.queryByText(/回答草稿|正在核对付款状态/)).toBeNull();
    expect(region.queryByText('正在核对业务流程…')).toBeNull();
  });

  it.each([
    ['context_overflow', /请缩小问题或任务范围/],
    ['output_truncated', /请缩小回答或修改的范围/],
  ] as const)(
    'shows recovery guidance for %s without repeating the request',
    async (code, guidance) => {
      const api = readyProject(createDesktopStoryFixture());
      const emit = captureRuntimeEvents(api);
      const modeling = spyModelingRequests(api);
      render(<EditorScreen rootPath="/models/procurement" />);
      await readyCanvas();
      const region = composer();
      const input = region.getByPlaceholderText('继续讲，或者告诉我哪里不对…');
      fireEvent.change(input, { target: { value: '核对这笔订单' } });
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(modeling.starts).toHaveLength(1));
      const { taskId, turnId } = modeling.starts[0]!;
      const live = api.agentMock.liveModel()!;
      const common = {
        version: 1,
        taskId,
        turnId,
        base: { revision: live.revision, digest: 'a'.repeat(64) },
      } as const;
      const events: ModelingWorkbenchEvent[] = [
        {
          ...common,
          sequence: 1,
          kind: 'task.blocked',
          reason: 'failed',
          code,
        },
        {
          ...common,
          sequence: 2,
          kind: 'task.finished',
          status: 'blocked',
          saved: false,
          verified: false,
        },
      ];
      act(() => {
        for (const event of events)
          emit({ type: 'modeling', sessionId: live.editorId, data: { event } });
      });
      expect(await region.findByText(guidance)).toBeVisible();
      expect(region.queryByText(code)).toBeNull();
      expect(region.queryByRole('button', { name: '停止任务' })).toBeNull();
      expect(modeling.starts).toHaveLength(1);
      fireEvent.change(input, { target: { value: '只核对付款' } });
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(modeling.starts).toHaveLength(2));
      expect(modeling.starts[1]?.mode).toBe('R');
      expect(modeling.starts[1]?.action).toEqual({
        kind: 'prompt',
        text: '只核对付款',
        business: true,
      });
    },
  );

  it('groups actual operations, expands findings and keeps tool codes out of business view', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const emit = captureRuntimeEvents(api);
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    const region = composer();
    fireEvent.change(
      region.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
      {
        target: { value: '核对这次建模调整' },
      },
    );
    fireEvent.click(region.getByRole('radio', { name: '编辑模型' }));
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    const { taskId, turnId, mode } = modeling.starts[0]!;
    expect(mode).toBe('W');
    showBusiness();
    const live = api.agentMock.liveModel()!;
    const common = {
      version: 1 as const,
      taskId,
      turnId,
      base: { revision: live.revision, digest: 'a'.repeat(64) },
    };
    const operationId = crypto.randomUUID();
    const activity = {
      ...common,
      kind: 'task.activity' as const,
      phase: 'tool' as const,
      status: 'completed' as const,
      outcome: 'ok',
    };
    const events: ModelingWorkbenchEvent[] = [
      { ...common, sequence: 1, kind: 'task.started', mode: 'W' },
      {
        ...activity,
        sequence: 2,
        activityId: crypto.randomUUID(),
        category: 'read',
        toolName: 'inspect',
        view: 'sources',
        label: '读取原件《取样单》',
        detail: '采样地块',
        items: [
          { category: 'read', label: '《取样单》', detail: '采样地块：南坡' },
        ],
      },
      {
        ...activity,
        sequence: 3,
        activityId: crypto.randomUUID(),
        category: 'write',
        toolName: 'execute',
        callId: 'explicit-write',
        operationId,
        label: '核对 2 项建模调整',
        outcome: 'committed',
        items: [
          { category: 'write', label: '新增参与方', detail: '检测中心' },
          {
            category: 'write',
            label: '建立业务关系',
            detail: '检测中心 担任 复核方',
          },
        ],
      },
      {
        ...activity,
        sequence: 4,
        activityId: crypto.randomUUID(),
        category: 'delivery',
        toolName: 'inspect',
        view: 'topology',
        label: '梳理接口交付拓扑',
      },
      {
        ...activity,
        sequence: 5,
        activityId: crypto.randomUUID(),
        category: 'check',
        status: 'failed',
        toolName: 'rehearse',
        outcome: 'gaps',
        label: '正式回放《取样》',
        detail: '1 / 2 步 · 存在缺口',
      },
      {
        ...activity,
        sequence: 6,
        activityId: crypto.randomUUID(),
        category: 'check',
        status: 'failed',
        toolName: 'execute',
        view: 'preview',
        outcome: 'duplicate_write',
        label: '预检模型修改',
      },
      {
        ...common,
        sequence: 7,
        kind: 'model.committed',
        operationId,
        checkpoint: { kind: 'checkpoint', id: 'published-sampling' },
        changes: [{ kind: 'entity', id: 'lab' }],
        checks: [],
      },
      {
        ...common,
        sequence: 8,
        kind: 'rehearsal.finished',
        mode: 'replay',
        passed: false,
        compiledCount: 1,
        totalCount: 2,
        gaps: [{ code: 'missing.sample', message: '尚未确认复核方。' }],
      },
      {
        ...common,
        sequence: 9,
        kind: 'task.finished',
        status: 'completed',
        saved: true,
        verified: false,
      },
    ];
    act(() => {
      for (const event of events)
        emit({ type: 'modeling', sessionId: live.editorId, data: { event } });
    });
    const process = await region.findByRole('button', {
      name: '查看建模过程',
      expanded: false,
    });
    const saved = region.getByRole('region', {
      name: `已保存版本 ${common.base.revision}`,
    });
    expect(saved).toBeVisible();
    expect(within(saved).getByText('尚未确认复核方。')).toBeVisible();
    fireEvent.click(process);
    const duplicate = region.getByText('预检模型修改 · 已有相同的检查结果');
    expect(duplicate).toBeVisible();
    expect(duplicate.closest('li')).toHaveAttribute('data-status', 'ok');
    expect(
      region.getByText('建立业务关系 · 检测中心 担任 复核方'),
    ).toBeVisible();
    fireEvent.click(
      region.getByRole('button', { name: '读取原件《取样单》 · 采样地块' }),
    );
    expect(await region.findByText('采样地块：南坡')).toBeVisible();
    expect(region.getByText('《取样单》')).toBeVisible();
    expect(region.queryByText(/inspect|topology|execute/)).toBeNull();
    await showEngineering();
    expect(await region.findByText('inspect · sources · ok')).toBeVisible();
    expect(region.getByText('采样地块：南坡')).toBeVisible();
    showBusiness();
    expect(region.queryByText(/inspect|topology|execute/)).toBeNull();
  });

  it.each([true, false])(
    'folds autonomous repairs without contradicting the result (saved: %s)',
    async (saved) => {
      const { region, common, publish } = await beginPauseTest('梳理质检流程');
      publish([{ ...common, sequence: 1, kind: 'task.started', mode: 'W' }]);
      for (let attempt = 0; attempt < 4; attempt++) {
        const operationId = crypto.randomUUID();
        const sequence = 2 + attempt * 3;
        const activity = {
          ...common,
          kind: 'task.activity',
          phase: 'tool',
          category: 'write',
          activityId: crypto.randomUUID(),
          callId: `attempt-${attempt}`,
          label: attempt ? '修正工作稿' : '提交模型修改',
          toolName: 'execute',
          view: attempt ? 'repair' : 'apply',
        } as const;
        publish([
          { ...activity, sequence, status: 'started' },
          {
            ...common,
            sequence: sequence + 1,
            kind: 'task.blocked',
            reason: 'invalid',
            operationId,
          },
          {
            ...activity,
            sequence: sequence + 2,
            status: 'failed',
            operationId,
            outcome: 'invalid',
            detail: '工作稿未通过检查',
          },
        ]);
      }
      const disclosure = region.getByRole('button', {
        name: '查看建模过程',
        expanded: false,
      });
      expect(disclosure).toBeVisible();
      expect(region.getByText('正在完善业务流程…')).toBeVisible();
      expect(region.queryByRole('region', { name: '任务结果' })).toBeNull();
      const operationId = crypto.randomUUID();
      const savedBase = {
        revision: common.base.revision + 1,
        digest: 'b'.repeat(64),
      };
      publish([
        {
          ...common,
          sequence: 14,
          kind: 'draft.checked',
          operationId,
          diff: [],
          impact: [],
          gaps: [],
          requiredApprovals: [],
        },
        {
          ...common,
          sequence: 15,
          kind: 'task.activity',
          phase: 'tool',
          category: 'write',
          activityId: crypto.randomUUID(),
          callId: 'final-repair',
          operationId,
          label: '核对业务模型',
          toolName: 'execute',
          view: 'repair',
          status: 'completed',
          outcome: 'previewed',
          detail: '预检完成，未保存',
        },
      ]);
      expect(region.getByText('正在检查模型变更…')).toBeVisible();
      if (saved)
        publish([
          {
            ...common,
            base: savedBase,
            sequence: 16,
            kind: 'model.committed',
            operationId,
            checkpoint: { kind: 'checkpoint', id: 'inspection-saved' },
            changes: [{ kind: 'story', id: 'inspection' }],
            checks: [],
          },
        ]);
      publish([
        {
          ...common,
          base: saved ? savedBase : common.base,
          sequence: saved ? 17 : 16,
          kind: 'task.finished',
          status: 'completed',
          answer: '已核对质检流程。',
          saved,
          verified: false,
        },
      ]);
      if (saved) {
        expect(
          await region.findByRole('region', {
            name: `已保存版本 ${savedBase.revision}`,
          }),
        ).toBeVisible();
      } else {
        expect(await region.findByText('预检差异 · 未保存')).toBeVisible();
        expect(region.queryByRole('region', { name: /已保存版本/ })).toBeNull();
        expect(region.queryByText(/中断/)).toBeNull();
      }
      expect(region.queryByRole('region', { name: '任务结果' })).toBeNull();
      expect(region.queryByText(/项需关注/)).toBeNull();
      expect(disclosure).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(disclosure);
      const history = within(region.getByRole('list', { name: '建模活动' }));
      expect(history.getAllByText(/已自动修正/)).toHaveLength(4);
      expect(
        history.getByText(
          saved
            ? '核对业务模型 · 预检完成'
            : '核对业务模型 · 预检完成 · 尚未保存',
        ),
      ).toBeVisible();
      if (saved) expect(history.queryByText(/未保存/)).toBeNull();
      await showEngineering();
      fireEvent.click(
        history.getByRole('button', { name: '提交模型修改 · 已自动修正' }),
      );
      expect(
        history.getByText(/apply · invalid · 工作稿未通过检查/),
      ).toBeVisible();
    },
  );
  it('explains an invalid tool request without obscuring a completed save', async () => {
    const { region, common, mode, publish } =
      await beginPauseTest('请检查付款后如何开通权限');
    publish([
      { ...common, sequence: 1, kind: 'task.started', mode },
      {
        ...common,
        sequence: 2,
        kind: 'model.committed',
        operationId: crypto.randomUUID(),
        checkpoint: { kind: 'checkpoint', id: 'checked-save' },
        changes: [{ kind: 'entity', id: 'subject' }],
        checks: [],
      },
      {
        ...common,
        sequence: 3,
        kind: 'task.activity',
        activityId: crypto.randomUUID(),
        phase: 'tool',
        toolName: 'read_guide',
        label: '查阅建模语法',
        status: 'failed',
        outcome: 'invalid_arguments',
        detail: '系统请求格式不符',
      },
      {
        ...common,
        sequence: 4,
        kind: 'task.blocked',
        reason: 'failed',
        code: 'invalid_arguments',
      },
      {
        ...common,
        sequence: 5,
        kind: 'task.finished',
        status: 'blocked',
        saved: true,
        verified: false,
      },
    ]);
    const notice = await region.findByRole('region', { name: '任务结果' });
    expect(notice).toHaveTextContent('系统请求格式不符，操作中断了。');
    fireEvent.click(
      region.getByRole('button', { name: '查看建模过程', expanded: false }),
    );
    fireEvent.click(
      region.getByRole('button', { name: '系统核对 · 1 项', expanded: false }),
    );
    expect(
      await region.findByText('查阅建模语法 · 系统请求格式不符'),
    ).toBeVisible();
    expect(
      region.queryByText(/查询格式有误|未保存|invalid_arguments/),
    ).toBeNull();
    expect(
      region.getByRole('region', {
        name: `已保存版本 ${common.base.revision}`,
      }),
    ).toBeVisible();
  });

  it.each(['blank draft', 'selected flow'] as const)(
    'explains the AI processing limit for a %s without asking for evidence or a retry',
    async (scope) => {
      const { region, common, mode, publish } = await beginPauseTest(
        '付款后开通专栏阅读权限。',
        {
          blank: scope === 'blank draft',
          selectedFlow: scope === 'selected flow',
        },
      );
      publish([
        { ...common, sequence: 1, kind: 'task.started', mode },
        {
          ...common,
          sequence: 2,
          kind: 'task.blocked',
          reason: 'failed',
          code: 'context_overflow',
        },
        {
          ...common,
          sequence: 3,
          kind: 'task.finished',
          status: 'blocked',
          saved: false,
          verified: false,
        },
      ]);
      const notice = await region.findByRole('region', { name: '任务结果' });
      expect(notice).toHaveTextContent(
        '本轮达到 AI 的信息处理上限，暂时无法继续。',
      );
      expect(notice).not.toHaveTextContent(/选择|选区|凭证|重新/);
      expect(within(notice).queryByRole('button')).toBeNull();
    },
  );

  it.each(['denied', 'cancelled', 'saved'] as const)(
    'replaces one pending decision with its %s result in the same reply',
    async (outcome) => {
      const api = readyProject(createDesktopStoryFixture());
      const emit = captureRuntimeEvents(api);
      const modeling = spyModelingRequests(api);
      render(<EditorScreen rootPath="/models/procurement" />);
      await showEngineering();
      const region = composer();
      fireEvent.click(region.getByRole('radio', { name: '编辑模型' }));
      fireEvent.change(
        region.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
        {
          target: { value: '修改供货条件' },
        },
      );
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(modeling.starts).toHaveLength(1));
      const { taskId, turnId, mode } = modeling.starts[0]!;
      expect(mode).toBe('W');
      showBusiness();
      const live = api.agentMock.liveModel()!;
      const base = { revision: live.revision, digest: 'a'.repeat(64) };
      const operationId = crypto.randomUUID();
      const common = { taskId, turnId, base, version: 1 as const };
      const publish = (...events: ModelingWorkbenchEvent[]) =>
        act(() => {
          for (const event of events)
            emit({
              type: 'modeling',
              sessionId: live.editorId,
              data: { event },
            });
        });
      const done = {
        ...common,
        kind: 'task.finished' as const,
        verified: false,
        saved: false,
      };
      publish(
        {
          ...common,
          kind: 'task.blocked',
          sequence: 1,
          reason: 'approval',
          operationId,
          proposal: {
            operationId,
            base,
            digest: 'b'.repeat(64),
            expires: Date.now() + 60000,
            proposalRef: { kind: 'proposal', id: 'pending' },
            diff: [],
            impact: [],
          },
        },
        { ...done, sequence: 2, status: 'blocked' },
      );
      const approve = await region.findByRole('button', {
        name: '批准本次修改',
      });
      const reply = approve.closest('[data-role="assistant"]')!;
      if (outcome === 'saved') {
        publish(
          {
            ...common,
            sequence: 3,
            kind: 'model.committed',
            operationId,
            checkpoint: { kind: 'checkpoint', id: 'changed' },
            changes: [{ kind: 'entity', id: 'subject' }],
            checks: [],
          },
          { ...done, sequence: 4, status: 'failed', saved: true },
        );
        expect(
          await region.findByRole('region', {
            name: `已保存版本 ${base.revision}`,
          }),
        ).toBeVisible();
        expect(reply).toHaveTextContent('变更已保存，但回答中断');
      } else if (outcome === 'denied') {
        publish(
          {
            ...common,
            sequence: 3,
            kind: 'task.blocked',
            reason: 'denied',
            code: 'proposal.rejected',
            operationId,
          },
          { ...done, sequence: 4, status: 'blocked' },
        );
        expect(await region.findByText(/已拒绝此项修改/)).toBeVisible();
      } else {
        publish({ ...done, sequence: 3, status: 'cancelled' });
        expect(
          await region.findByText(/操作已停止，没有新的保存/),
        ).toBeVisible();
      }
      expect(reply).toBeInTheDocument();
      expect(region.queryByRole('button', { name: '批准本次修改' })).toBeNull();
      expect(region.queryByText(/待批准/)).toBeNull();
      expect(modeling.starts).toHaveLength(1);
    },
  );

  it('updates the approval history from unknown to verified without another tool call', async () => {
    const { region, common, publish } = await beginPauseTest('更新核对流程');
    const operationId = crypto.randomUUID();
    const activity = {
      ...common,
      kind: 'task.activity',
      activityId: crypto.randomUUID(),
      callId: 'apply-for-approval',
      phase: 'tool',
      label: '核对业务调整',
      toolName: 'execute',
      view: 'apply',
    } as const;
    const finish = {
      ...common,
      kind: 'task.finished',
      status: 'blocked',
      saved: false,
      verified: false,
    } as const;
    publish([
      { ...common, sequence: 1, kind: 'task.started', mode: 'W' },
      { ...activity, sequence: 2, status: 'started' },
      {
        ...common,
        sequence: 3,
        kind: 'draft.checked',
        operationId,
        diff: [],
        impact: [],
        gaps: [],
        requiredApprovals: [],
      },
      {
        ...common,
        sequence: 4,
        kind: 'task.blocked',
        reason: 'approval',
        operationId,
        proposal: {
          operationId,
          base: common.base,
          digest: 'b'.repeat(64),
          expires: Date.now() + 60_000,
          proposalRef: { kind: 'proposal', id: 'approval-to-verify' },
          diff: [],
          impact: [],
        },
      },
      {
        ...activity,
        sequence: 5,
        status: 'completed',
        operationId,
        outcome: 'needs_approval',
        detail: '等待批准',
      },
      { ...finish, sequence: 6 },
    ]);
    fireEvent.click(
      await region.findByRole('button', {
        name: '查看建模过程',
        expanded: false,
      }),
    );
    const history = within(region.getByRole('list', { name: '建模活动' }));
    expect(history.getByText('核对业务调整 · 等待批准')).toBeVisible();
    publish([
      {
        ...common,
        sequence: 7,
        kind: 'task.blocked',
        reason: 'unknown',
        operationId,
        operationRef: { kind: 'operation', id: operationId },
      },
      { ...finish, sequence: 8 },
    ]);
    expect(
      await region.findByRole('button', { name: '查证原操作' }),
    ).toBeVisible();
    expect(history.getByText('核对业务调整 · 保存结果待查证')).toBeVisible();
    expect(history.queryByText('核对业务调整 · 等待批准')).toBeNull();
    expect(region.queryByRole('button', { name: '批准本次修改' })).toBeNull();
    expect(region.queryByRole('region', { name: /已保存版本/ })).toBeNull();

    const savedBase = {
      revision: common.base.revision + 1,
      digest: 'c'.repeat(64),
    };
    publish([
      {
        ...common,
        sequence: 9,
        base: savedBase,
        kind: 'model.committed',
        operationId,
        changes: [{ kind: 'story', id: 'checked-flow' }],
        checkpoint: { kind: 'checkpoint', id: 'verified-checkpoint' },
        checks: [],
      },
      {
        ...finish,
        sequence: 10,
        base: savedBase,
        status: 'completed',
        saved: true,
      },
    ]);
    expect(
      await region.findByRole('region', {
        name: `已保存版本 ${savedBase.revision}`,
      }),
    ).toBeVisible();
    expect(history.getByText('核对业务调整 · 已确认保存')).toBeVisible();
    expect(region.queryByRole('button', { name: '查证原操作' })).toBeNull();
    await showEngineering();
    fireEvent.click(
      history.getByRole('button', { name: '核对业务调整 · 已确认保存' }),
    );
    expect(history.getByText(/needs_approval · 等待批准/)).toBeVisible();
  });
  it('restores concurrent reads once in start order and annotates only the verified occurrence', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const taskId = crypto.randomUUID();
    sessionStorage.setItem(
      'modeling-task:editor',
      JSON.stringify({ id: taskId, mode: 'R' }),
    );
    const common = {
      version: 1 as const,
      taskId,
      turnId: crypto.randomUUID(),
      base: { revision: 0, digest: 'a'.repeat(64) },
    };
    const first = {
      ...common,
      kind: 'task.activity' as const,
      activityId: crypto.randomUUID(),
      label: '读取甲',
      phase: 'tool' as const,
      toolName: 'inspect',
      callId: 'call-a',
      status: 'started' as const,
    };
    const second = {
      ...first,
      activityId: crypto.randomUUID(),
      label: '读取乙',
      callId: 'call-b',
    };
    const refs = ['甲', '乙'].map((title, i) => ({
      ref: { kind: 'entity' as const, id: `entity-${i}` },
      field: 'label',
      title,
      jump: true,
      value: '相同值',
    }));
    const events: ModelingWorkbenchEvent[] = [
      { ...first, sequence: 1 },
      { ...second, sequence: 2 },
      { ...second, sequence: 3, status: 'completed', detail: '第二份' },
      { ...first, sequence: 4, status: 'completed', detail: '第一份' },
      { ...common, kind: 'source.resolved', sequence: 5, sources: refs },
      {
        ...common,
        kind: 'task.finished',
        sequence: 6,
        status: 'completed',
        verified: true,
        saved: false,
        answer: '相同值、相同值。',
        cited: refs.map(({ ref, field }) => ({ ref, field })).reverse(),
        citationMarks: [{ end: 7, sources: [1] }],
      },
    ];
    const original = api.projects.request.bind(api.projects);
    const request = vi
      .spyOn(api.projects, 'request')
      .mockImplementation(async (handle, method, params) => {
        if (method === 'modeling.snapshot')
          return {
            sessionId: handle,
            revision: 0,
            data: { taskId, sequence: 6, revision: 0, active: false, events },
          } as never;
        return original(handle, method, params);
      });
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const region = composer();
    fireEvent.click(region.getByRole('button', { name: '展开对话' }));
    expect(await region.findByText('相同值、相同值[1]。')).toBeVisible();
    const sources = within(region.getByRole('region', { name: '来源' }));
    expect(sources.getAllByRole('button')[0]).toHaveTextContent(/\[1\].*乙/);
    fireEvent.click(
      region.getByRole('button', { name: '查看核对过程', expanded: false }),
    );
    expect(
      (await region.findAllByText(/^读取[甲乙]/)).map((n) => n.textContent),
    ).toEqual(['读取甲 · 第一份', '读取乙 · 第二份']);
    expect(
      request.mock.calls.some(([, method]) => method === 'modeling.start'),
    ).toBe(false);
  });

  it('ignores an invalid stored task and keeps old session history read-only', async () => {
    const invalid = crypto.randomUUID();
    sessionStorage.setItem(
      'modeling-task:editor',
      JSON.stringify({
        id: invalid,
        mode: 'W',
        selection: { stepRef: 'stray' },
      }),
    );
    const { api, modeling } = await openEditor({
      history: [
        {
          id: 'legacy-session',
          updatedAt: '2026-01-01T00:00:00.000Z',
          messages: [
            { role: 'user', text: '旧会话里的业务问题' },
            { role: 'assistant', text: '旧会话里的历史回答' },
          ],
        },
      ],
    });
    const region = composer();
    fireEvent.click(region.getByRole('button', { name: '展开对话' }));
    expect(await screen.findByText('旧会话里的历史回答')).toBeVisible();
    expect(screen.getByText('旧会话里的业务问题')).toBeVisible();
    expect(screen.getByText(/旧会话仅供查阅/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '重新生成' })).toBeNull();
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull();
    expect(requestCall(api, 'modeling.snapshot')).toBeUndefined();

    const input = region.getByPlaceholderText('继续讲，或者告诉我哪里不对…');
    fireEvent.change(input, { target: { value: '只发送新的业务问题' } });
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]?.action).toEqual({
      kind: 'prompt',
      text: '只发送新的业务问题',
    });
    expect(modeling.starts[0]?.mode).toBe('R');
    expect(modeling.starts[0]?.taskId).not.toBe(invalid);
    expect(JSON.stringify(modeling.starts[0])).not.toContain('旧会话');
  });

  it('requires explicit approval and blocks stale proposals after the model changes', async () => {
    const modelDocument = createDesktopStoryFixture();
    const api = readyProject(modelDocument);
    const emit = captureRuntimeEvents(api);
    const modeling = spyModelingRequests(api);
    const decide = vi
      .spyOn(api.projects, 'decideModeling')
      .mockResolvedValue(undefined as never);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    const region = composer();
    fireEvent.click(region.getByRole('radio', { name: '编辑模型' }));
    fireEvent.change(
      region.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
      {
        target: { value: '请调整模型' },
      },
    );
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    const start = modeling.starts[0]!;
    const live = api.agentMock.liveModel()!;
    const base = { revision: live.revision, digest: 'a'.repeat(64) };
    const proposalRef = { kind: 'proposal' as const, id: 'proposal_1' };
    const digest = 'b'.repeat(64);
    const blocked: ModelingWorkbenchEvent = {
      version: 1,
      taskId: start.taskId,
      turnId: start.turnId,
      sequence: 1,
      base,
      kind: 'task.blocked',
      reason: 'approval',
      proposal: {
        proposalRef,
        operationId: crypto.randomUUID(),
        digest,
        base,
        expires: Date.now() + 60_000,
        diff: [],
        impact: [],
        facts: ['需确认经办授权'],
      },
    };
    act(() =>
      emit({
        type: 'modeling',
        sessionId: live.editorId,
        data: { event: blocked },
      }),
    );
    act(() =>
      emit({
        type: 'modeling',
        sessionId: live.editorId,
        data: {
          event: {
            version: 1,
            taskId: start.taskId,
            turnId: start.turnId,
            sequence: 2,
            base,
            kind: 'task.finished',
            status: 'blocked',
            saved: false,
            verified: false,
          },
        },
      }),
    );
    const approve = await screen.findByRole('button', {
      name: '确认经办授权事实',
    });
    expect(decide).not.toHaveBeenCalled();
    expect(region.getByRole('button', { name: '工具' })).toBeDisabled();
    expect(region.getByRole('button', { name: '发送' })).toBeDisabled();
    const menuButton = region.getByRole('button', { name: '会话菜单' });
    fireEvent.keyDown(menuButton, { key: 'Enter' });
    const newConversation = await screen.findByRole('menuitem', {
      name: '新对话',
    });
    expect(newConversation).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(newConversation, { key: 'Escape' });
    await waitFor(() => expect(newConversation).not.toBeInTheDocument());
    fireEvent.click(approve);
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith(live.editorId, start.taskId, {
        proposalRef,
        digest,
        approved: true,
      }),
    );

    act(() =>
      api.agentMock.commitPatch(
        commandPatch(live.document, {
          operator: 'update_model_manifest',
          input: { name: '外部修改' },
        }),
      ),
    );
    expect(
      await screen.findByText(/模型版本已变化，之前的检查和批准请求已失效/),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: '确认经办授权事实' }),
    ).toBeNull();
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('cancels the active modeling task with the canonical protocol call', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const original = api.projects.request;
    const starts: { taskId: string }[] = [];
    const cancel = vi.fn(async (handle: string, method: string) => ({
      sessionId: handle,
      revision: 0,
      data: method === 'modeling.cancel' ? { cancelled: true } : {},
    }));
    const request = vi
      .spyOn(api.projects, 'request')
      .mockImplementation(async (handle, method, params = {}) => {
        if (method === 'modeling.cancel')
          return cancel(handle, method) as never;
        if (method === 'modeling.history')
          return {
            sessionId: handle,
            revision: 0,
            data: { sessions: [] },
          } as never;
        if (method === 'modeling.start') {
          starts.push(params as unknown as { taskId: string });
          return { sessionId: handle, revision: 0, data: {} } as never;
        }
        return original(handle, method, params);
      });
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const region = composer();
    fireEvent.change(
      region.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
      {
        target: { value: '运行中的任务' },
      },
    );
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(starts).toHaveLength(1));
    const cancelButton = await screen.findByRole('button', {
      name: '停止任务',
    });
    await waitFor(() => expect(cancelButton).toBeEnabled());
    fireEvent.click(cancelButton);
    await waitFor(() =>
      expect(cancel).toHaveBeenCalledWith('editor', 'modeling.cancel'),
    );
    expect(request).toHaveBeenCalledWith('editor', 'modeling.cancel', {
      taskId: starts[0]!.taskId,
    });
  });

  it('verifies unknown operations and locates cited sources through protocol calls', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const original = api.projects.request;
    const starts: { taskId: string; turnId: string }[] = [];
    const verify = vi.fn(async (handle: string) => ({
      sessionId: handle,
      revision: 0,
      data: {},
    }));
    const locate = vi.fn(async (handle: string) => ({
      sessionId: handle,
      revision: 0,
      data: {
        location: {
          kind: 'step',
          flowId: 'procurement',
          stepRef: 'procurement#step-1',
          title: '交付请求',
        },
      },
    }));
    vi.spyOn(api.projects, 'request').mockImplementation(
      async (handle, method, params = {}) => {
        if (method === 'modeling.history')
          return {
            sessionId: handle,
            revision: 0,
            data: { sessions: [] },
          } as never;
        if (method === 'modeling.start') {
          starts.push(params as unknown as { taskId: string; turnId: string });
          return { sessionId: handle, revision: 0, data: {} } as never;
        }
        if (method === 'modeling.verify') return verify(handle) as never;
        if (method === 'modeling.locate') return locate(handle) as never;
        return original(handle, method, params);
      },
    );
    const emit = captureRuntimeEvents(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const region = composer();
    fireEvent.change(
      region.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
      {
        target: { value: '请核对证据来源' },
      },
    );
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(starts).toHaveLength(1));
    const start = starts[0]!;
    const live = api.agentMock.liveModel()!;
    const base = { revision: live.revision, digest: 'a'.repeat(64) };
    const operationRef = { kind: 'operation' as const, id: 'operation_1' };
    const events: ModelingWorkbenchEvent[] = [
      {
        version: 1,
        taskId: start.taskId,
        turnId: start.turnId,
        sequence: 1,
        base,
        kind: 'source.resolved',
        sources: [
          {
            ref: { kind: 'entity', id: 'entity-1' },
            field: 'label',
            value: '采购方',
            title: '采购方字段',
            jump: true,
          },
        ],
      },
      {
        version: 1,
        taskId: start.taskId,
        turnId: start.turnId,
        sequence: 2,
        base,
        kind: 'task.blocked',
        reason: 'unknown',
        operationRef,
      },
      {
        version: 1,
        taskId: start.taskId,
        turnId: start.turnId,
        sequence: 3,
        base,
        kind: 'task.finished',
        status: 'blocked',
        saved: false,
        verified: false,
      },
    ];
    act(() => {
      for (const event of events)
        emit({
          type: 'modeling',
          sessionId: live.editorId,
          data: { event },
        });
    });
    fireEvent.click(await screen.findByRole('button', { name: '查证原操作' }));
    await waitFor(() => expect(verify).toHaveBeenCalledWith(live.editorId));
    expect(requestCall(api, 'modeling.verify')).toMatchObject({
      taskId: start.taskId,
      ref: operationRef,
    });
    fireEvent.click(
      await screen.findByRole('button', { name: '采购方字段 · 名称' }),
    );
    await waitFor(() => expect(locate).toHaveBeenCalledWith(live.editorId));
    expect(requestCall(api, 'modeling.locate')).toMatchObject({
      taskId: start.taskId,
      base,
      ref: { kind: 'entity', id: 'entity-1' },
      field: 'label',
    });
  });

  it.each(['blocked', 'completed'] as const)(
    'offers one editable clarification without deciding or resubmitting a change (%s)',
    async (status) => {
      const api = readyProject(createDesktopStoryFixture());
      const emit = captureRuntimeEvents(api);
      const modeling = spyModelingRequests(api);
      const approval = vi.spyOn(api.projects, 'decideModeling');
      render(<EditorScreen rootPath="/models/procurement" />);
      await readyCanvas();
      const region = composer();
      const input = region.getByPlaceholderText('继续讲，或者告诉我哪里不对…');
      fireEvent.change(input, { target: { value: '安排配送' } });
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(modeling.starts).toHaveLength(1));
      const [start] = modeling.starts;
      const live = api.agentMock.liveModel();
      if (!start || !live) throw Error('missing active conversation');
      const envelope = {
        version: 1 as const,
        taskId: start.taskId,
        turnId: start.turnId,
        base: { revision: live.revision, digest: 'c'.repeat(64) },
      };
      const question = '谁委托运输？';
      const candidates = ['买方委托', '卖方委托'];
      const events: ModelingWorkbenchEvent[] = [
        { ...envelope, kind: 'task.started', sequence: 1, mode: start.mode },
      ];
      if (status === 'blocked')
        events.push({
          ...envelope,
          kind: 'task.blocked',
          sequence: 2,
          reason: 'facts',
          questions: [question],
          candidates,
        });
      events.push({
        ...envelope,
        kind: 'task.finished',
        sequence: events.length + 1,
        status,
        saved: false,
        verified: false,
        unresolved: [question],
        ...(status === 'completed' && {
          answer: '请问谁委托运输',
          candidates,
        }),
      });
      act(() => {
        for (const event of events)
          emit({ type: 'modeling', sessionId: live.editorId, data: { event } });
      });
      expect(await region.findAllByText(/谁委托运输/)).toHaveLength(1);
      fireEvent.click(region.getByRole('button', { name: '买方委托' }));
      await waitFor(() => expect(input).toHaveValue('买方委托'));
      expect(modeling.starts).toHaveLength(1);
      expect(approval).not.toHaveBeenCalled();
      fireEvent.change(input, { target: { value: '买方委托承运人' } });
      fireEvent.click(region.getByRole('button', { name: '自己填写' }));
      expect(input).toHaveFocus();
      expect(input).toHaveValue('买方委托承运人');
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() =>
        expect(modeling.starts[1]).toMatchObject({
          taskId: start.taskId,
          action: { text: '买方委托承运人' },
        }),
      );
    },
  );
  it('restores editable workbench text without sending; prevents overflow from typing or adding material and clears on send', async () => {
    const api = readyProject(createEmptyDomainModel());
    const modeling = spyModelingRequests(api);
    const first = render(<EditorScreen rootPath="/models/procurement" />);
    const input = await screen.findByRole('textbox', { name: '业务场景' });
    const limit = '甲'.repeat(65536);
    fireEvent.change(input, { target: { value: ` ${limit} ` } });
    const organize = screen.getByRole('button', { name: '生成第一版故事' });
    expect(organize).toBeEnabled();
    fireEvent.change(input, { target: { value: `${limit}乙` } });
    expect(organize).toBeDisabled();
    expect(input).toHaveAccessibleDescription(/65,537 \/ 65,536/);
    fireEvent.keyDown(input, { key: 'Enter' });
    const picker = first.container.querySelector(
      'input[type=file][accept*="docx"]',
    )!;
    fireEvent.change(picker, {
      target: { files: [new File(['尾段'], 'steps.txt')] },
    });
    await screen.findByText(/65,541 \/ 65,536/);
    expect(input).toHaveValue(`${limit}乙\n\n尾段`);
    expect(composer().getByRole('button', { name: '发送' })).toBeDisabled();
    await screen.findByText(/原文已保存在本机/);
    first.unmount();
    render(<EditorScreen rootPath="/models/procurement" />);
    await screen.findByText(/已恢复本机原文/);
    const restored = screen.getByRole('textbox', { name: '业务场景' });
    expect(restored).toHaveValue(`${limit}乙\n\n尾段`);
    expect(modeling.starts).toHaveLength(0);
    fireEvent.change(restored, { target: { value: ` ${limit} ` } });
    fireEvent.click(screen.getByRole('button', { name: '生成第一版故事' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]?.action).toMatchObject({
      kind: 'prompt',
      text: limit,
      intakeContext: expect.stringContaining('simulation'),
    });
    await waitFor(async () =>
      expect(
        (await api.projects.readSource(projectSummary().rootPath)).text,
      ).toBe(''),
    );
  });

  it('auto-starts new business material as a writable modeling task', async () => {
    const document = createDesktopStoryFixture();
    const api = installDesktopApi({
      openResult: {
        success: true,
        project: projectSummary(),
        document,
        issues: [],
        initialPrompt: '梳理采购履约流程',
        intakeAction: 'draft',
      },
    });
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'W',
      action: { kind: 'prompt', text: '梳理采购履约流程' },
    });
    expect(
      composer().getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
    ).toHaveValue('');
  });

  it('starts one writable task only after explicitly organizing a blank project draft', async () => {
    const text = '采购方签署协议后，供货方按约交付。';
    const api = installDesktopApi({
      openResult: {
        success: true,
        project: projectSummary(),
        document: createEmptyDomainModel(),
        issues: [],
        initialPrompt: text,
        intakeAction: 'bring',
      },
    });
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    const organize = await screen.findByRole('button', {
      name: '生成第一版故事',
    });
    const input = screen.getByPlaceholderText('继续讲，或者告诉我哪里不对…');
    await waitFor(() => expect(input).toHaveValue(text));
    expect(modeling.starts).toHaveLength(0);

    fireEvent.click(organize);

    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'W',
      action: { kind: 'prompt', text },
    });
    expect(input).toHaveValue('');
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('discusses a blank project read-only without treating story text as permission to generate', async () => {
    const api = readyProject(createEmptyDomainModel());
    const requests = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    const discuss = await screen.findByRole('button', { name: '先讨论' });
    const input = composer().getByRole('textbox', { name: '业务场景' });
    expect(input).toHaveAccessibleDescription(/先讨论只读.*原文发送给 AI/);
    fireEvent.change(input, { target: { value: '可以生成故事吗？' } });
    fireEvent.click(discuss);
    await waitFor(() => expect(requests.starts).toHaveLength(1));
    expect(requests.starts[0]).toMatchObject({
      mode: 'R',
      action: {
        kind: 'prompt',
        text: expect.stringContaining('可以生成故事吗？'),
        business: true,
      },
    });
    expect(input).toHaveValue('');
  });

  it('keeps a source-only handoff in the composer without starting a task', async () => {
    const document = createDesktopStoryFixture();
    const api = installDesktopApi({
      openResult: {
        success: true,
        project: projectSummary(),
        document,
        issues: [],
        initialPrompt: '导入资料原文',
        intakeAction: 'bring',
      },
    });
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const input = screen.getByPlaceholderText('继续讲，或者告诉我哪里不对…');
    await waitFor(() => expect(input).toHaveValue('导入资料原文'));
    expect(modeling.starts).toEqual([]);
    await showEngineering();
    expect(
      composer().getByRole('radio', { name: '仅讨论', checked: true }),
    ).toBeVisible();
    fireEvent.click(composer().getByRole('button', { name: '发送' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'R',
      action: { text: '导入资料原文' },
    });
  });
});
