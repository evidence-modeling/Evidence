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
import { createEmptyDomainModel } from '@evidence/schema';
import {
  installDesktopApi,
  projectSummary,
  type DesktopApiMock,
} from '@evidence/desktop-testing/desktopApi';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import { EditorScreen } from './EditorScreen';
import {
  commandPatch,
  readyCanvas,
  readyProject,
  selectCanvasFlow,
} from '../../../tests/editorScreenFixture';
import {
  captureRuntimeEvents,
  spyModelingRequests,
} from '../../../tests/modelingFixture';

const composer = () => within(screen.getByRole('region', { name: 'AI 指令' }));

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
  if (selectedFlow) await selectCanvasFlow();
  const region = composer();
  fireEvent.click(
    region.getByRole('radio', { name: selectedFlow ? '仅讨论' : '编辑模型' }),
  );
  fireEvent.change(region.getByRole('textbox', { name: '业务场景' }), {
    target: { value: text },
  });
  fireEvent.click(region.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(modeling.starts).toHaveLength(1));
  const start = modeling.starts[0];
  const live = api.agentMock.liveModel();
  assert(start, 'Expected a modeling turn to start');
  assert(live, 'Expected an open editor session');
  const { taskId, turnId, mode } = start;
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
  it('keeps the literal composer tokens and sends the current story selection through modeling.start', async () => {
    const { modeling, modelDocument } = await openEditor();
    const story = modelDocument.stories[0]!;
    await selectCanvasFlow();
    const region = composer();
    const input = region.getByRole('textbox', { name: '业务场景' });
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

  it('shows live tool activity and unverified answer progress in the conversation', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const emit = captureRuntimeEvents(api);
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const region = composer();
    fireEvent.change(region.getByRole('textbox', { name: '业务场景' }), {
      target: { value: '这笔订单可以交付吗？' },
    });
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
    expect(await region.findByText(/正在查阅《修理与返还》指南/)).toBeVisible();
    emitEvents(events.slice(2, -1));
    expect(await region.findByText(/正在核对业务来源/)).toBeVisible();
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
      const input = region.getByRole('textbox', { name: '业务场景' });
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
      expect(modeling.starts[1]?.action).toEqual({
        kind: 'prompt',
        text: '只核对付款',
      });
    },
  );

  it('groups actual operations, expands findings and keeps tool codes out of business view', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const emit = captureRuntimeEvents(api);
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const region = composer();
    fireEvent.change(region.getByRole('textbox', { name: '业务场景' }), {
      target: { value: '核对这次建模调整' },
    });
    fireEvent.click(region.getByRole('radio', { name: '编辑模型' }));
    fireEvent.click(region.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    const { taskId, turnId } = modeling.starts[0]!;
    const live = api.agentMock.liveModel()!;
    const common = {
      version: 1 as const,
      taskId,
      turnId,
      base: { revision: live.revision, digest: 'a'.repeat(64) },
    };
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
    expect(
      await region.findByRole('button', {
        name: '已保存 2 项修改 · 查阅 1 次 · 检查 1 次 · 交付检查 1 次 · 1 项需关注',
        expanded: true,
      }),
    ).toBeVisible();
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
    fireEvent.click(screen.getByRole('radio', { name: '工程视角' }));
    expect(await region.findByText('inspect · sources · ok')).toBeVisible();
    expect(region.getByText('采样地块：南坡')).toBeVisible();
    fireEvent.click(screen.getByRole('radio', { name: '业务视角' }));
    expect(region.queryByText(/inspect|topology|execute/)).toBeNull();
  });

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
    const notice = await region.findByRole('region', { name: '待处理' });
    expect(notice).toHaveTextContent('系统请求格式不符，操作中断了。');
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
      const notice = await region.findByRole('region', { name: '待处理' });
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
      await readyCanvas();
      const region = composer();
      fireEvent.click(region.getByRole('radio', { name: '编辑模型' }));
      fireEvent.change(region.getByRole('textbox', { name: '业务场景' }), {
        target: { value: '修改供货条件' },
      });
      fireEvent.click(region.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(modeling.starts).toHaveLength(1));
      const { taskId, turnId } = modeling.starts[0]!;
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
    fireEvent.click(region.getByRole('button', { name: '查了《甲》、《乙》' }));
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

    const input = region.getByRole('textbox', { name: '业务场景' });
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
    await readyCanvas();
    const region = composer();
    fireEvent.click(region.getByRole('radio', { name: '编辑模型' }));
    fireEvent.change(region.getByRole('textbox', { name: '业务场景' }), {
      target: { value: '请调整模型' },
    });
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
    expect(region.getByRole('button', { name: '新对话' })).toBeDisabled();
    expect(region.getByRole('button', { name: '工具' })).toBeDisabled();
    expect(region.getByRole('button', { name: '发送' })).toBeDisabled();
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
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '确认经办授权事实' }),
      ).toBeDisabled(),
    );
    expect(screen.getByText('版本变了，这份修改不能再保存。')).toBeVisible();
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
    fireEvent.change(region.getByRole('textbox', { name: '业务场景' }), {
      target: { value: '运行中的任务' },
    });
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
    fireEvent.change(region.getByRole('textbox', { name: '业务场景' }), {
      target: { value: '请核对证据来源' },
    });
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
      const input = region.getByRole('textbox', { name: '业务场景' });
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
  it('auto-starts new business material as a writable modeling task', async () => {
    const document = createDesktopStoryFixture();
    const api = installDesktopApi({
      openResult: {
        success: true,
        project: projectSummary(),
        document,
        issues: [],
        initialPrompt: '梳理采购履约流程',
        startAiDraft: true,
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
    expect(composer().getByRole('textbox', { name: '业务场景' })).toHaveValue(
      '',
    );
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
        startAiDraft: false,
      },
    });
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const input = screen.getByRole('textbox', { name: '业务场景' });
    await waitFor(() => expect(input).toHaveValue('导入资料原文'));
    expect(modeling.starts).toEqual([]);
  });
});
