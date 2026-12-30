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
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createWorkspace,
  openEditor,
  openModelingWorkbench,
  readWorkspaceSnapshot,
  type ModelingWorkbench,
  type WorkspaceEditor,
} from '@evidence/runtime';
import type {
  ModelingWorkbenchEvent,
  ModelingWorkbenchStart,
} from '@evidence/protocol/modeling';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import {
  readyProject,
  selectCanvasFlow,
  showBusiness,
  showEngineering,
} from '../../../tests/editorScreenFixture';
import {
  captureRuntimeEvents,
  spyModelingRequests,
} from '../../../tests/modelingFixture';
import { openProcurementReview } from '../../../tests/fulfillmentReview';
import { EditorScreen } from './EditorScreen';
import {
  useModelingConversation,
  type ConversationScope,
} from './editor/useModelingConversation';

type LocalEvent = ModelingWorkbenchEvent extends infer Event
  ? Event extends ModelingWorkbenchEvent
    ? Omit<Event, 'version' | 'taskId' | 'turnId' | 'base' | 'sequence'>
    : never
  : never;

it('replays the selected business story read-only from its operations menu', async () => {
  const model = createDesktopStoryFixture();
  const story = model.stories[0]!;
  const api = readyProject(model);
  const modeling = spyModelingRequests(api);
  render(<EditorScreen rootPath="/models/procurement" />);
  const prose = await openProcurementReview();
  expect(screen.queryByRole('button', { name: '返回业务视角' })).toBeNull();
  fireEvent.click(prose.getByText('故事操作', { selector: 'summary' }));
  fireEvent.click(prose.getByRole('button', { name: '回放当前选区' }));
  await waitFor(() => expect(modeling.starts).toHaveLength(1));
  expect(modeling.starts[0]).toMatchObject({
    mode: 'R',
    selection: { flowId: story.id },
    action: { kind: 'replay' },
  });
  expect(api.calls.persistence).toHaveLength(0);
});

async function setup(
  mode: 'R' | 'W',
  startText = '核对采购的交付条件',
  options: {
    program?: string;
    runEml?: (
      start: ModelingWorkbenchStart,
      notify: (event: ModelingWorkbenchEvent) => void,
    ) => Promise<void>;
    editor?: WorkspaceEditor;
    selectFlow?: boolean;
    submitEml?: boolean;
    startFailure?: 'unknown' | 'refused' | 'failed-event' | 'interrupted';
    snapshot?: 'blocked-read' | 'reject';
  } = {},
) {
  const model =
    options.editor?.snapshot().document ?? createDesktopStoryFixture();
  const api = readyProject(model);
  const verify = vi.fn().mockResolvedValue(undefined);
  const original = api.projects.request.bind(api.projects);
  api.projects.request = (handle, method, params) =>
    method === 'modeling.verify'
      ? verify(handle, params)
      : original(handle, method, params);
  const modeling = spyModelingRequests(api);
  const emit = captureRuntimeEvents(api);
  const runEml = options.runEml;
  if (runEml) {
    const request = api.projects.request.bind(api.projects);
    api.projects.request = async (handle, method, params) => {
      const reply = await request(handle, method, params);
      if (method === 'modeling.start')
        await runEml(params as ModelingWorkbenchStart, (event) =>
          emit({ type: 'modeling', sessionId: handle, data: { event } }),
        );
      return reply;
    };
  }
  if (options.startFailure) {
    const request = api.projects.request.bind(api.projects);
    api.projects.request = async (handle, method, params) => {
      if (method === 'modeling.snapshot') {
        if (options.snapshot === 'reject')
          throw Error('MODELING_TASK_UNAVAILABLE');
        const { taskId, turnId } = modeling.starts[0]!;
        const revision = api.agentMock.liveModel()!.revision;
        const base = { revision, digest: 'a'.repeat(64) };
        const envelope = { version: 1, taskId, turnId, base } as const;
        return {
          sessionId: handle,
          data: {
            taskId,
            sequence: 3,
            revision,
            active: false,
            events: [
              { ...envelope, sequence: 1, kind: 'task.started', mode: 'R' },
              {
                ...envelope,
                sequence: 2,
                kind: 'task.blocked',
                reason: 'failed',
                code: 'workspace.unknown',
              },
              { ...envelope, sequence: 3, ...blocked, status: 'failed' },
            ],
          },
        } as never;
      }
      const response = await request(handle, method, params);
      if (method === 'modeling.start' && modeling.starts.length === 1) {
        if (options.startFailure === 'interrupted') return response;
        if (options.startFailure === 'refused') throw Error('READ_ONLY');
        if (options.startFailure === 'unknown')
          throw Error('CLI_DISCONNECTED_RESULT_UNKNOWN');
        emit({
          sessionId: handle,
          taskId: modeling.starts[0]!.taskId,
          type: 'failed',
          data: { code: 'MODELING_TASK_FAILED' },
        });
      }
      return response;
    };
  }
  render(<EditorScreen rootPath="/models/procurement" />);
  if (mode === 'W' || options.program || options.selectFlow)
    await showEngineering();
  else await screen.findByRole('region', { name: '业务故事' });
  if (options.selectFlow) await selectCanvasFlow();
  const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
  const input =
    mode === 'R'
      ? screen.getByPlaceholderText('继续讲，或者告诉我哪里不对…')
      : composer.getByRole('textbox', { name: '业务场景' });
  const send = () =>
    fireEvent.click(composer.getByRole('button', { name: '发送' }));
  const type = (value: string) =>
    fireEvent.change(input, { target: { value } });
  if (mode === 'W')
    fireEvent.click(composer.getByRole('radio', { name: '编辑模型' }));
  if (options.program) {
    fireEvent.keyDown(composer.getByRole('button', { name: '工具' }), {
      key: 'Enter',
    });
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'EML 工作稿' }),
    );
    fireEvent.change(
      await composer.findByRole('textbox', { name: 'EML 工作稿' }),
      {
        target: { value: options.program },
      },
    );
    fireEvent.click(
      composer.getByRole('button', {
        name: options.submitEml ? '申请提交' : '预检（未保存）',
      }),
    );
  } else {
    type(startText);
    send();
  }
  await waitFor(() => expect(modeling.starts).toHaveLength(1));
  const live = api.agentMock.liveModel()!;
  const base = { revision: live.revision, digest: 'a'.repeat(64) };
  const originalStart = modeling.starts[0]!;
  let sequence = 0;
  const publish = (...events: LocalEvent[]) =>
    act(() => {
      for (const event of events) {
        emit({
          type: 'modeling',
          sessionId: live.editorId,
          data: {
            event: {
              ...event,
              version: 1,
              taskId: originalStart.taskId,
              turnId: originalStart.turnId,
              base,
              sequence: ++sequence,
            },
          },
        });
      }
    });
  if (
    (!options.startFailure || options.startFailure === 'interrupted') &&
    !runEml
  )
    publish({ kind: 'task.started', mode });
  if (options.startFailure === 'interrupted') {
    act(() =>
      emit({
        sessionId: live.editorId,
        taskId: originalStart.taskId,
        type: 'failed',
        data: { code: 'MODELING_TASK_FAILED' },
      }),
    );
  }
  return {
    base,
    composer,
    input,
    starts: modeling.starts,
    originalStart,
    publish,
    send,
    type,
    verify,
    model,
    startText,
  };
}

it.each(['refused', 'failed-event'] as const)(
  'offers the original prompt after %s without replacing a new draft or automatically resending',
  async (startFailure) => {
    const { composer, type, input, startText, starts, send } = await setup(
      'W',
      '调整验收数量',
      { startFailure },
    );
    expect(await composer.findByText('AI 未接受请求')).toBeVisible();
    const takeBack = () =>
      fireEvent.click(composer.getByRole('button', { name: '取回请求' }));
    type('还有一项交付条件');
    takeBack();
    expect(input).toHaveValue('还有一项交付条件');
    fireEvent.click(composer.getByRole('button', { name: '保留原文' }));
    expect(input).toHaveValue('还有一项交付条件');
    takeBack();
    fireEvent.click(composer.getByRole('button', { name: '替换原文' }));
    expect(input).toHaveValue(startText);
    expect(input).toHaveFocus();
    expect(starts).toHaveLength(1);
    type('仅调整验收数量');
    send();
    await waitFor(() => expect(starts).toHaveLength(2));
    expect(starts[1]?.taskId).not.toBe(starts[0]?.taskId);
    expect(starts[1]?.action).toMatchObject({ text: '仅调整验收数量' });
    expect(composer.queryByText('AI 未接受请求')).toBeNull();
  },
);

it('guides an unverified write without an operation reference to reopen the project, even if snapshot recovery failed', async () => {
  const { composer, starts, send, type } = await setup('W', undefined, {
    startFailure: 'unknown',
    snapshot: 'reject',
  });
  const warning = await composer.findByRole('alert');
  expect(warning).toHaveTextContent(
    /无法确认 AI 是否已启动.*可能已写入模型.*不要直接重发/,
  );
  fireEvent.click(composer.getByText('查看详情'));
  expect(composer.getByText(/没有可查证的操作号.*重新打开项目/)).toBeVisible();
  expect(composer.getByText('CLI_DISCONNECTED_RESULT_UNKNOWN')).toBeVisible();
  expect(composer.queryByRole('button', { name: '取回请求' })).toBeNull();
  expect(
    composer.queryByRole('button', { name: '查证原操作' }),
  ).not.toBeInTheDocument();
  expect(
    composer.queryByRole('button', { name: '取回原请求' }),
  ).not.toBeInTheDocument();
  type('直接重新提交');
  await composer.findByText('原文已保存在本机 · 未发送');
  expect(composer.getByRole('button', { name: '发送' })).toBeDisabled();
  send();
  expect(starts).toHaveLength(1);
});

it('does not turn a late failure after write progress into a refused start', async () => {
  const { composer, publish, starts, type } = await setup('W', undefined, {
    startFailure: 'interrupted',
    snapshot: 'reject',
  });
  expect(await composer.findByText('任务已启动，结果尚未确认')).toBeVisible();
  type('直接重新提交');
  expect(composer.queryByRole('button', { name: '取回请求' })).toBeNull();
  const send = composer.getByRole('button', { name: '发送' });
  expect(send).toBeDisabled();
  publish({ ...blocked, status: 'completed', saved: true, verified: true });
  await waitFor(() => expect(send).toBeEnabled());
  expect(composer.queryByText('任务已启动，结果尚未确认')).toBeNull();
  expect(composer.queryByText(/无法恢复任务状态/)).toBeNull();
  expect(starts).toHaveLength(1);
});

it('keeps a write blocked when the runtime cannot provide an operation reference', async () => {
  const { composer, publish, starts } = await setup('W');
  publish(
    { kind: 'task.blocked', reason: 'failed', code: 'workspace.unknown' },
    {
      ...blocked,
      status: 'failed',
    },
  );
  const notice = within(
    await composer.findByRole('region', { name: '任务结果' }),
  );
  expect(
    notice.getByRole('heading', { name: '暂时无法核实工作区状态' }),
  ).toBeVisible();
  expect(notice.getByText(/没有可查证的操作号.*不要直接重交/)).toBeVisible();
  expect(notice.queryByRole('button')).not.toBeInTheDocument();
  fireEvent.keyDown(composer.getByRole('button', { name: '会话菜单' }), {
    key: 'Enter',
  });
  expect(
    within(screen.getByRole('menu')).getByRole('menuitem', { name: '新对话' }),
  ).toHaveAttribute('aria-disabled', 'true');
  expect(starts).toHaveLength(1);
});

it('restores a failed read-only startup from a snapshot without locking the next query', async () => {
  const { composer, starts, send, type } = await setup('R', undefined, {
    startFailure: 'unknown',
    snapshot: 'blocked-read',
  });
  const notice = within(
    await composer.findByRole('region', { name: '任务结果' }),
  );
  expect(
    notice.getByRole('heading', { name: '暂时无法核实工作区状态' }),
  ).toBeVisible();
  expect(notice.queryByText(/原修改|保存|重交/)).not.toBeInTheDocument();
  expect(notice.queryByRole('button')).not.toBeInTheDocument();
  expect(starts).toHaveLength(1);
  type('核对原查询以外的另一项条件');
  send();
  await waitFor(() => expect(starts).toHaveLength(2));
  expect(starts[1]).toMatchObject({
    mode: 'R',
    action: { kind: 'prompt', text: '核对原查询以外的另一项条件' },
  });
});

it.each(['preview', 'apply'] as const)(
  'keeps the manual repair intent of a failed EML %s until explicit submission',
  async (intent) => {
    const root = await mkdtemp(join(tmpdir(), 'evidence-eml-repair-'));
    let task: ModelingWorkbench | undefined;
    let editor: WorkspaceEditor | undefined;
    try {
      await createWorkspace(root, createDesktopStoryFixture(), {
        githubWorkflows: false,
      });
      const before = (await readWorkspaceSnapshot(root)).sourceDigest;
      const workspace = await openEditor(root);
      editor = workspace;
      const program = `const d = Context("课程业务",{kind:"domain"})
Party("溪桥课堂",{domain:missing})`;
      const { composer, starts } = await setup('W', undefined, {
        editor,
        program,
        submitEml: intent === 'apply',
        async runEml(start, notify) {
          task ??= await openModelingWorkbench(workspace, {
            taskId: start.taskId,
            notify,
            authorize: () => ({
              task: start.taskId,
              client: 'desktop',
              subject: 'fixture',
              mode: 'W',
              contexts: 'all',
              createContexts: true,
              expires: Number.MAX_SAFE_INTEGER,
            }),
          });
          await task.run(start.turnId, start.action);
        },
      });
      fireEvent.click(await composer.findByText('局部修正原工作稿'));
      const repair = composer.getByRole('button', {
        name: intent === 'preview' ? '修正并重新预检' : '修正并申请提交',
      });
      const find = composer.getByRole('textbox', { name: /精确查找/ });
      fireEvent.change(find, { target: { value: 'domain' } });
      fireEvent.change(composer.getByRole('textbox', { name: '替换为' }), {
        target: { value: 'd' },
      });
      fireEvent.click(repair);
      expect(composer.getByText(/只出现一次的原文/)).toBeVisible();
      expect(starts).toHaveLength(1);
      fireEvent.change(find, { target: { value: 'missing' } });
      fireEvent.click(repair);
      expect(starts[1]?.action).toEqual({
        kind: 'repair',
        intent,
        edits: [{ find: 'missing', replace: 'd' }],
      });
      if (intent === 'preview') {
        const submit = await composer.findByRole('button', {
          name: '提交变更',
        });
        expect(submit).toBeEnabled();
        expect(composer.getByText('预检差异 · 未保存')).toBeVisible();
        expect(
          composer.queryByRole('button', { name: '批准本次修改' }),
        ).toBeNull();
        expect(workspace.snapshot().canUndo).toBe(false);
        expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(before);
        expect(starts).toHaveLength(2);
        fireEvent.click(
          composer.getByRole('button', { name: '继续编辑工作稿' }),
        );
        const revised = program.replace('missing', 'd');
        expect(
          composer.getByRole('textbox', { name: 'EML 工作稿' }),
        ).toHaveValue(revised);
        fireEvent.click(composer.getByRole('button', { name: '关闭工具' }));
        fireEvent.click(composer.getByRole('button', { name: '提交变更' }));
        expect(starts[2]?.action).toMatchObject({
          kind: 'eml',
          intent: 'apply',
          program: revised,
          expectedBase: { revision: 0 },
        });
      }
      expect(
        await composer.findByRole('region', { name: '已保存版本 1' }),
      ).toBeVisible();
      expect(workspace.snapshot().canUndo).toBe(true);
      expect(
        (await readWorkspaceSnapshot(root)).document.entities,
      ).toContainEqual(expect.objectContaining({ label: '溪桥课堂' }));
    } finally {
      await task?.close();
      await editor?.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it('does not offer to repair an outdated EML draft after further edits', async () => {
  const { composer, publish, starts } = await setup('W', undefined, {
    program: 'FindContext("草稿")',
  });
  publish({ kind: 'task.blocked', reason: 'invalid' }, blocked);
  fireEvent.click(
    await composer.findByRole('button', { name: '继续编辑工作稿' }),
  );
  const revised = 'FindContext("已修正")';
  fireEvent.change(composer.getByRole('textbox', { name: 'EML 工作稿' }), {
    target: { value: revised },
  });
  fireEvent.click(composer.getByRole('button', { name: '关闭工具' }));
  expect(composer.queryByText('局部修正原工作稿')).toBeNull();
  expect(composer.queryByRole('button', { name: '提交变更' })).toBeNull();
  fireEvent.click(composer.getByRole('button', { name: '继续编辑工作稿' }));
  expect(composer.getByRole('textbox', { name: 'EML 工作稿' })).toHaveValue(
    revised,
  );
  expect(starts).toHaveLength(1);
});

it.each(['preview', 'apply'] as const)(
  'restores a W task with EML %s intent without replaying or inventing a write',
  async (emlIntent) => {
    const handle = 'editor';
    const taskId = crypto.randomUUID();
    sessionStorage.setItem(
      `modeling-task:${handle}`,
      JSON.stringify({ id: taskId, mode: 'W' }),
    );
    const base = { revision: 0, digest: 'a'.repeat(64) };
    const turnId = crypto.randomUUID();
    const envelope = { version: 1, base, taskId, turnId } as const;
    const operationId = crypto.randomUUID();
    const proposal = {
      operationId,
      base,
      expires: Date.now() + 60_000,
      proposalRef: { kind: 'proposal', id: 'eml-approval' },
      digest: 'b'.repeat(64),
      diff: [],
      impact: [],
    } as const;
    const events = [
      { ...envelope, sequence: 1, kind: 'task.started', mode: 'W', emlIntent },
      {
        ...envelope,
        sequence: 2,
        kind: 'task.blocked',
        ...(emlIntent === 'apply'
          ? { reason: 'approval', operationId, proposal }
          : { reason: 'denied', code: 'workspace.uncertain' }),
      },
      { ...envelope, sequence: 3, ...blocked },
    ];
    const request = vi.fn().mockResolvedValue({
      sessionId: handle,
      data: { taskId, sequence: 3, active: false, revision: 0, events },
    });
    const decideModeling = vi.fn().mockResolvedValue(true);
    const scope: ConversationScope = {
      handle,
      connected: true,
      revision: 0,
      steps: [],
      projects: { request, onRuntimeEvent: () => vi.fn(), decideModeling },
      stepAttribute: () => undefined,
      sourceAttribute: () => undefined,
      storyFiltered: false,
      onSourceFilter: vi.fn(),
      onLocate: vi.fn(),
    };
    const { result } = renderHook(() =>
      useModelingConversation(scope, 'R', vi.fn()),
    );
    await waitFor(() => expect(result.current.latest).toBe(turnId));
    expect(request).toHaveBeenCalledExactlyOnceWith(
      handle,
      'modeling.snapshot',
      { taskId },
    );
    expect(decideModeling).not.toHaveBeenCalled();
    expect(result.current.unknown).toBe(false);
    expect(result.current.emlPrechecked).toBe(false);
    expect(result.current.repairIntent).toBeUndefined();
    if (emlIntent === 'apply') {
      expect(result.current.approvalCurrent).toBe(true);
      await act(() => result.current.decide(true));
      expect(decideModeling).toHaveBeenCalledExactlyOnceWith(handle, taskId, {
        proposalRef: proposal.proposalRef,
        digest: proposal.digest,
        approved: true,
      });
    } else {
      expect(result.current.approvalCurrent).toBe(false);
      expect(result.current.unavailable).toBe(false);
    }
  },
);

it.each(['directly', 'after replay', 'after what-if'] as const)(
  'prechecks a revised complete EML draft %s in a fresh task without submitting',
  async (path) => {
    const root = await mkdtemp(join(tmpdir(), 'evidence-eml-recovery-'));
    const document = createDesktopStoryFixture();
    try {
      await createWorkspace(root, document, { githubWorkflows: false });
      const before = (await readWorkspaceSnapshot(root)).sourceDigest;
      const editor = await openEditor(root);
      let task: ModelingWorkbench | undefined;
      let currentTaskId: string | undefined;
      try {
        const program = `const d = Context("课程业务",{kind:"domain"})
const editor = Person("陈老师",{domain:d})
const p = Party("溪桥课堂",{domain:d})
const c = Context("课程创作",{kind:"pre_contract"})
const r = Role(c,"约稿方",{kind:"party"})
Assign(p,r)
Represent(editor,p,r)`;
        // Give the teacher an explicit responsibility without claiming authorization to represent the party.
        const revised = `${program.slice(0, program.lastIndexOf('Represent'))}const writer = Role(c,"试写作者",{kind:"party"})
Assign(editor,writer)`;
        const { composer, starts } = await setup('W', undefined, {
          program,
          editor,
          selectFlow: path !== 'directly',
          async runEml(start, notify) {
            if (!task || currentTaskId !== start.taskId) {
              await task?.close();
              currentTaskId = start.taskId;
              task = await openModelingWorkbench(editor, {
                taskId: start.taskId,
                selection: start.selection,
                notify,
                authorize: () => ({
                  task: start.taskId,
                  client: 'desktop',
                  subject: 'fixture',
                  mode: 'W',
                  contexts: 'all',
                  createContexts: true,
                  expires: Number.MAX_SAFE_INTEGER,
                }),
              });
            }
            await task.run(start.turnId, start.action);
          },
        });
        expect(await composer.findByText('工作稿需要补充事实')).toBeVisible();
        expect(
          composer.getByText('请补齐工作稿中的业务依据，再重新预检。'),
        ).toBeVisible();
        expect(
          composer.queryByRole('button', { name: '自己填写' }),
        ).not.toBeInTheDocument();
        if (path !== 'directly') {
          const tools = composer.getByRole('button', {
            name: '工具',
          });
          fireEvent.keyDown(tools, { key: 'Enter' });
          const replay = path === 'after replay';
          fireEvent.click(
            await screen.findByRole('menuitem', {
              name: replay ? '回放当前选区' : '假设推演',
            }),
          );
          if (!replay) {
            const editor = within(
              composer.getByRole('region', { name: '假设推演' }),
            );
            const [step] = editor.getAllByRole('checkbox');
            assert(step, 'Expected a step eligible for a what-if rehearsal');
            fireEvent.click(step);
            fireEvent.click(
              editor.getByRole('button', { name: '进行假设推演' }),
            );
          }
          await waitFor(() => {
            expect(starts[1]).toMatchObject({
              taskId: starts[0]?.taskId,
              action: { kind: replay ? 'replay' : 'what_if' },
            });
            expect(tools).toBeEnabled();
          });
          fireEvent.keyDown(tools, { key: 'Enter' });
          fireEvent.click(
            await screen.findByRole('menuitem', { name: 'EML 工作稿' }),
          );
        } else {
          fireEvent.click(
            composer.getByRole('button', { name: '继续编辑工作稿' }),
          );
        }
        const beforePrecheck = starts.length;
        const input = composer.getByRole('textbox', { name: 'EML 工作稿' });
        const preview = composer.getByRole('button', {
          name: '预检（未保存）',
        });
        const apply = composer.getByRole('button', { name: '申请提交' });
        expect(input).toHaveValue(program);
        expect(preview).toBeDisabled();
        fireEvent.click(preview);
        fireEvent.change(input, { target: { value: revised } });
        expect(apply).toBeDisabled();
        fireEvent.click(apply);
        expect(starts).toHaveLength(beforePrecheck);

        fireEvent.click(preview);
        expect(await composer.findByText('预检差异 · 未保存')).toBeVisible();
        expect(starts).toHaveLength(beforePrecheck + 1);
        expect(starts.at(-1)?.taskId).not.toBe(starts[0]?.taskId);
        expect(starts.at(-1)?.action).toEqual({
          kind: 'eml',
          intent: 'preview',
          program: revised,
        });
        expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(before);
      } finally {
        await task?.close();
        await editor.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it('requires a choice before replacing user input with a candidate and drops stale offers', async () => {
  const { composer, input, type, publish, starts } = await setup('W');
  const candidate = '买方负责验收';
  publish(
    {
      kind: 'task.blocked',
      reason: 'facts',
      questions: ['由谁负责验收？'],
      candidates: [candidate],
    },
    blocked,
  );
  const original = '还需核实合同原件';
  type(original);
  fireEvent.click(await composer.findByRole('button', { name: candidate }));
  expect(input).toHaveValue(original);
  expect(composer.getByRole('button', { name: '发送' })).toBeDisabled();
  fireEvent.click(composer.getByRole('button', { name: '保留原文' }));
  expect(input).toHaveFocus();
  expect(input).toHaveValue(original);
  fireEvent.click(composer.getByRole('button', { name: candidate }));
  fireEvent.click(composer.getByRole('button', { name: '替换原文' }));
  expect(input).toHaveValue(candidate);
  expect(input).toHaveFocus();
  await act(async () => {
    type(`${candidate}，仓库复核`);
  });
  fireEvent.click(composer.getByRole('button', { name: candidate }));
  expect(composer.getByRole('button', { name: '替换原文' })).toBeVisible();
  fireEvent.click(composer.getByRole('radio', { name: '仅讨论' }));
  expect(composer.queryByRole('button', { name: '替换原文' })).toBeNull();
  expect(input).toHaveValue(`${candidate}，仓库复核`);
  fireEvent.click(composer.getByRole('radio', { name: '编辑模型' }));
  expect(composer.queryByRole('button', { name: candidate })).toBeNull();
  expect(starts).toHaveLength(1);
});

it('explains why a supplemental question cannot continue outside its original mode', async () => {
  const { composer, publish, starts, type, send } = await setup('W');
  publish(
    { kind: 'task.blocked', reason: 'facts', questions: ['由谁负责验收？'] },
    blocked,
  );
  expect(
    await composer.findByRole('button', { name: '自己填写' }),
  ).toBeVisible();
  fireEvent.click(composer.getByRole('radio', { name: '仅讨论' }));
  expect(composer.getByText(/补充问题的范围已变化.*核对原请求/)).toBeVisible();
  expect(
    composer.queryByRole('button', { name: '自己填写' }),
  ).not.toBeInTheDocument();
  fireEvent.click(composer.getByRole('radio', { name: '编辑模型' }));
  expect(composer.queryByRole('button', { name: '自己填写' })).toBeNull();
  type('请调整验收职责');
  send();
  await waitFor(() => expect(starts).toHaveLength(2));
  expect(starts[1]?.taskId).not.toBe(starts[0]?.taskId);
});

it('waits for the approval receipt even when the new workspace version and IPC acknowledgement arrive first', async () => {
  const handle = 'approval-receipt-order';
  const onResult = vi.fn();
  const onModelCommitted = vi.fn();
  sessionStorage.removeItem(`modeling-task:${handle}`);
  const accepted = Promise.withResolvers<boolean>();
  const starts: ModelingWorkbenchStart[] = [];
  const listeners = new Set<(event: unknown) => void>();
  const projects: ConversationScope['projects'] = {
    async request(_handle, method, params) {
      if (method === 'modeling.start')
        starts.push(params as ModelingWorkbenchStart);
      return {};
    },
    onRuntimeEvent(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    decideModeling: () => accepted.promise,
  };
  const scope = {
    handle,
    connected: true,
    steps: [],
    projects,
    onModelCommitted,
    stepAttribute: () => undefined,
    sourceAttribute: () => undefined,
    storyFiltered: false,
    onSourceFilter: vi.fn(),
    onLocate: vi.fn(),
  } satisfies Omit<ConversationScope, 'revision'>;
  const open = vi.fn();
  const { result, rerender } = renderHook(
    ({ revision }) =>
      useModelingConversation({ ...scope, revision }, 'W', open),
    { initialProps: { revision: 1 } },
  );
  act(() =>
    result.current.begin({ kind: 'prompt', text: '核对验收职责' }, 'W', {
      label: '验收',
      onResult,
    }),
  );
  const { taskId, turnId } = starts[0]!;
  const envelope = { version: 1, taskId, turnId } as const;
  const base = { revision: 1, digest: 'a'.repeat(64) };
  const operationId = crypto.randomUUID();
  const publish = (...events: ModelingWorkbenchEvent[]) =>
    act(() => {
      for (const event of events) {
        for (const listener of listeners)
          listener({ sessionId: handle, type: 'modeling', data: { event } });
      }
    });
  publish(
    { ...envelope, base, sequence: 1, kind: 'task.started', mode: 'W' },
    {
      ...envelope,
      base,
      sequence: 2,
      kind: 'task.blocked',
      reason: 'approval',
      operationId,
      proposal: {
        operationId,
        base,
        expires: Date.now() + 60_000,
        proposalRef: { kind: 'proposal', id: 'approve-proposal' },
        digest: 'b'.repeat(64),
        diff: [],
        impact: [],
      },
    },
    { ...envelope, base, sequence: 3, ...blocked },
  );
  act(() => {
    void result.current.decide(true);
  });
  rerender({ revision: 2 });
  await act(async () => accepted.resolve(true));
  expect(onResult).not.toHaveBeenCalled();
  const after = { revision: 2, digest: 'c'.repeat(64) };
  const commit: Extract<ModelingWorkbenchEvent, { kind: 'model.committed' }> = {
    ...envelope,
    base: after,
    sequence: 4,
    kind: 'model.committed',
    operationId,
    checkpoint: { kind: 'checkpoint', id: 'saved' },
    changes: [],
    checks: [],
  };
  publish(commit, {
    ...envelope,
    base: after,
    sequence: 5,
    ...blocked,
    status: 'completed',
    saved: true,
  });
  expect(onModelCommitted).toHaveBeenCalledExactlyOnceWith(commit);
  expect(onResult).toHaveBeenCalledExactlyOnceWith(true);
  sessionStorage.removeItem(`modeling-task:${handle}`);
});

const blocked = {
  kind: 'task.finished',
  status: 'blocked',
  saved: false,
  verified: false,
} as const;

afterEach(() => sessionStorage.removeItem('modeling-task:editor'));

it('takes back the original write request without overwriting a draft or sending anything until reviewed', async () => {
  const {
    composer,
    input,
    starts,
    originalStart,
    publish,
    send,
    type,
    model,
    startText,
  } = await setup('W');
  publish(
    { kind: 'task.blocked', reason: 'stale', code: 'baseline.changed' },
    blocked,
  );
  await selectCanvasFlow();
  const result = within(
    await composer.findByRole('region', { name: '任务结果' }),
  );
  expect(
    result.getByText(/模型版本已变化.*请核对当前选区和原请求/),
  ).toBeVisible();
  expect(
    composer.queryByRole('region', { name: '待处理' }),
  ).not.toBeInTheDocument();
  const recover = () =>
    fireEvent.click(result.getByRole('button', { name: '取回原请求' }));

  type('另一个还没写完的问题');
  recover();
  expect(input).toHaveValue('另一个还没写完的问题');
  expect(starts).toHaveLength(1);
  fireEvent.click(composer.getByRole('button', { name: '保留原文' }));
  expect(input).toHaveValue('另一个还没写完的问题');
  recover();
  fireEvent.click(composer.getByRole('button', { name: '替换原文' }));
  expect(input).toHaveValue(startText);
  expect(input).toHaveFocus();
  expect(starts).toHaveLength(1);

  const verifiedText = `${startText}（只核对当前故事）`;
  type(verifiedText);
  send();
  await waitFor(() => expect(starts).toHaveLength(2));
  expect(starts[1]).toMatchObject({
    mode: 'W',
    selection: { flowId: model.stories[0]!.id },
    action: { kind: 'prompt', text: verifiedText },
  });
  expect(starts[1]?.taskId).not.toBe(originalStart.taskId);
  expect(
    result.queryByRole('button', { name: '取回原请求' }),
  ).not.toBeInTheDocument();
});

it('allows an expired approval to be reevaluated but never submits the prior proposal', async () => {
  const { base, composer, input, publish, starts, startText } =
    await setup('W');
  const operationId = crypto.randomUUID();
  publish(
    {
      kind: 'task.blocked',
      reason: 'approval',
      operationId,
      proposal: {
        base,
        operationId,
        proposalRef: { kind: 'proposal', id: 'expired-proposal' },
        expires: Date.now() - 1,
        digest: 'b'.repeat(64),
        diff: [],
        impact: [],
      },
    },
    blocked,
  );
  const result = within(
    await composer.findByRole('region', { name: '任务结果' }),
  );
  expect(result.getByText(/批准请求已过期/)).toBeVisible();
  expect(
    composer.queryByRole('button', { name: '批准本次修改' }),
  ).not.toBeInTheDocument();
  fireEvent.click(result.getByRole('button', { name: '取回原请求' }));
  await composer.findByText('原文已保存在本机 · 未发送');
  expect(input).toHaveValue(startText);
  expect(starts).toHaveLength(1);
});

it('takes back an interrupted write rather than automatically querying again', async () => {
  const { composer, input, publish, starts, startText } = await setup('W');
  publish(
    { kind: 'task.blocked', reason: 'failed', code: 'read_failed' },
    blocked,
  );
  const result = within(
    await composer.findByRole('region', { name: '任务结果' }),
  );
  expect(result.getByText(/查询中断/)).toBeVisible();
  expect(result.queryByText(/凭证|EML/)).not.toBeInTheDocument();
  expect(
    result.queryByRole('button', { name: '重新查询' }),
  ).not.toBeInTheDocument();
  fireEvent.click(result.getByRole('button', { name: '取回原请求' }));
  await composer.findByText('原文已保存在本机 · 未发送');
  expect(input).toHaveValue(startText);
  expect(starts).toHaveLength(1);
});

it('offers the actionable gap and keeps retry available for an invalid read answer', async () => {
  const { composer, input, publish, starts } = await setup('R');
  publish(
    { kind: 'task.blocked', reason: 'failed', code: 'invalid_answer' },
    {
      ...blocked,
      status: 'failed',
      answer: '需要核实哪一天交付？',
      unresolved: ['需要核实哪一天交付？'],
      candidates: ['月底交付'],
    },
  );
  expect(
    await composer.findByRole('button', { name: '重新查询' }),
  ).toBeVisible();
  fireEvent.click(await composer.findByRole('button', { name: '月底交付' }));
  await composer.findByText('原文已保存在本机 · 未发送');
  expect(input).toHaveValue('月底交付');
  expect(starts).toHaveLength(1);
});

it('does not suggest retrying denied access', async () => {
  const { composer, publish } = await setup('R');
  publish(
    { kind: 'task.blocked', reason: 'denied', code: 'read_denied' },
    blocked,
  );
  const result = within(
    await composer.findByRole('region', { name: '任务结果' }),
  );
  expect(
    result.getByText('当前权限不允许读取本次查询所需的信息。'),
  ).toBeVisible();
  expect(result.queryByRole('button')).not.toBeInTheDocument();
  expect(
    composer.queryByRole('region', { name: '待处理' }),
  ).not.toBeInTheDocument();
});

it('only verifies an unknown operation, including when its turn was cancelled', async () => {
  const { composer, publish, starts, originalStart, verify } = await setup('W');
  const operationRef = {
    kind: 'operation',
    id: crypto.randomUUID(),
  } as const;
  publish(
    {
      kind: 'task.blocked',
      reason: 'unknown',
      operationId: operationRef.id,
      operationRef,
    },
    { ...blocked, status: 'cancelled' },
  );
  const result = within(
    await composer.findByRole('region', { name: '任务结果' }),
  );
  expect(result.getByText(/还不确定有没有保存/)).toBeVisible();
  expect(composer.queryByText(/没有新的保存/)).not.toBeInTheDocument();
  expect(composer.getByRole('button', { name: '发送' })).toBeDisabled();
  expect(
    result.queryByRole('button', { name: '取回原请求' }),
  ).not.toBeInTheDocument();
  const response = Promise.withResolvers<void>();
  verify.mockReturnValueOnce(response.promise);
  const verifyButton = result.getByRole('button', { name: '查证原操作' });
  fireEvent.click(verifyButton);
  expect(verifyButton).toBeDisabled();
  fireEvent.click(verifyButton);
  expect(verify).toHaveBeenCalledExactlyOnceWith(originalStart.handle, {
    taskId: originalStart.taskId,
    ref: operationRef,
  });
  await act(async () => response.resolve());
  expect(starts).toHaveLength(1);
  expect(composer.getByRole('button', { name: '发送' })).toBeDisabled();
});

it('keeps a confirmed save distinct from cancellation without offering a resubmission', async () => {
  const { composer, publish } = await setup('W');
  publish(
    {
      kind: 'model.committed',
      operationId: crypto.randomUUID(),
      checkpoint: { kind: 'checkpoint', id: 'saved-version' },
      changes: [{ kind: 'entity', id: 'changed-entity' }],
      checks: [],
    },
    { ...blocked, status: 'cancelled', saved: true },
  );
  expect(
    await composer.findByText('操作已停止，已保存的变更会保留。'),
  ).toBeVisible();
  expect(composer.getByRole('region', { name: /已保存版本/ })).toBeVisible();
  expect(
    composer.queryByRole('button', { name: '取回原请求' }),
  ).not.toBeInTheDocument();
  expect(
    composer.queryByRole('button', { name: '重新查询' }),
  ).not.toBeInTheDocument();
});

it('preserves business intent through a failed read recovery and never reuses an old candidate', async () => {
  const handle = `business-recovery-${crypto.randomUUID()}`;
  const starts: ModelingWorkbenchStart[] = [];
  const listeners = new Set<(event: unknown) => void>();
  const projects: ConversationScope['projects'] = {
    async request(_handle, method, params) {
      if (method === 'modeling.start')
        starts.push(params as ModelingWorkbenchStart);
      return {};
    },
    onRuntimeEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    decideModeling: vi.fn(),
  };
  const selection = { flowId: 'story-1' };
  const scope = {
    handle,
    connected: true,
    revision: 1,
    selection,
    steps: [],
    projects,
    stepAttribute: () => undefined,
    sourceAttribute: () => undefined,
    storyFiltered: false,
    onSourceFilter: vi.fn(),
    onLocate: vi.fn(),
  } satisfies ConversationScope;
  const open = vi.fn();
  const { result } = renderHook(() =>
    useModelingConversation(scope, 'R', open, false),
  );
  act(() => {
    expect(
      result.current.begin(
        { kind: 'prompt', text: '核对采购交付条件', business: true },
        'R',
      ),
    ).toBe(true);
  });
  const first = starts[0]!;
  const base = { revision: 1, digest: 'a'.repeat(64) };
  const emit = (event: ModelingWorkbenchEvent) => {
    act(() => {
      for (const listener of listeners)
        listener({ sessionId: handle, type: 'modeling', data: { event } });
    });
  };
  emit({
    version: 1,
    taskId: first.taskId,
    turnId: first.turnId,
    sequence: 1,
    kind: 'task.started',
    mode: 'R',
    base,
    selection,
  });
  emit({
    version: 1,
    taskId: first.taskId,
    turnId: first.turnId,
    sequence: 2,
    kind: 'task.blocked',
    reason: 'failed',
    code: 'provider_error',
    base,
  });
  emit({
    version: 1,
    taskId: first.taskId,
    turnId: first.turnId,
    sequence: 3,
    kind: 'task.finished',
    status: 'failed',
    saved: false,
    verified: false,
    base,
  });
  expect(result.current.recovery).toBe('read');
  act(() => result.current.recover());
  expect(starts).toHaveLength(2);
  expect(result.current.businessEdit).toBeUndefined();
  expect(starts[1]?.action).toMatchObject({
    kind: 'prompt',
    text: '核对采购交付条件',
    business: true,
  });
  const second = starts[1]!;
  emit({
    version: 1,
    taskId: second.taskId,
    turnId: second.turnId,
    sequence: 4,
    kind: 'task.started',
    mode: 'R',
    base,
    selection,
  });
  emit({
    version: 1,
    taskId: second.taskId,
    turnId: second.turnId,
    sequence: 5,
    kind: 'task.finished',
    status: 'completed',
    saved: false,
    verified: true,
    answer: '可以按原话调整故事。',
    intent: 'modify_story',
    base,
  });
  expect(result.current.businessEdit?.text).toBe('核对采购交付条件');
  act(() => {
    const edit = result.current.businessEdit;
    expect(edit && result.current.confirmBusinessEdit(edit)).toBe(true);
  });
  expect(starts).toHaveLength(3);
  const write = starts[2]!;
  expect(write.mode).toBe('W');
  expect(write.taskId).not.toBe(second.taskId);
  expect(write.selection).toEqual(selection);
  expect(write.action).toEqual({
    kind: 'prompt',
    text: '核对采购交付条件',
    expectedBase: base,
  });
  expect(result.current.businessEdit).toBeUndefined();
  expect(result.current.mode).toBe('W');
  const receipt = {
    version: 1,
    taskId: write.taskId,
    turnId: write.turnId,
  } as const;
  const savedBase = { revision: 2, digest: 'b'.repeat(64) };
  emit({
    ...receipt,
    base,
    sequence: 1,
    kind: 'task.started',
    mode: 'W',
    selection,
  });
  emit({
    ...receipt,
    base: savedBase,
    sequence: 2,
    kind: 'model.committed',
    operationId: crypto.randomUUID(),
    checkpoint: { kind: 'checkpoint', id: 'saved-version' },
    changes: [],
    checks: [],
  });
  expect(result.current.mode).toBe('W');
  emit({
    ...receipt,
    base: savedBase,
    sequence: 3,
    kind: 'task.finished',
    status: 'completed',
    saved: true,
    verified: false,
  });
  expect(result.current.mode).toBe('R');
  expect(result.current.businessEdit).toBeUndefined();
  sessionStorage.removeItem(`modeling-task:${handle}`);
});

it('sends a normal business message read-only after an engineering write', async () => {
  const { publish, starts, originalStart } = await setup('W');
  expect(originalStart.mode).toBe('W');
  publish({ ...blocked, status: 'completed' });
  showBusiness();

  const input =
    await screen.findByPlaceholderText('继续讲，或者告诉我哪里不对…');
  const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
  const text = '再核对采购协议的交付条件';
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(composer.getByRole('button', { name: '发送' }));

  await waitFor(() => expect(starts).toHaveLength(2));
  expect(starts[1]?.taskId).not.toBe(originalStart.taskId);
  expect(starts[1]).toMatchObject({
    mode: 'R',
    action: { kind: 'prompt', text, business: true },
  });
});
