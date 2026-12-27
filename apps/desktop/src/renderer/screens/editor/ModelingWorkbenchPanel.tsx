import { useEffect, useId, useRef, useState } from 'react';
import { Button, SelectField, SelectItem } from '@evidence/desktop-ui-kit';
import {
  MODELING_WORKBENCH_VERSION,
  ModelingSourceLocationSchema,
  ModelingWorkbenchEventSchema,
  ModelingWorkbenchSnapshotSchema,
  type ModelingSourceLocation,
  type ModelingWorkbenchAction,
  type ModelingWorkbenchEvent,
  type ModelingWorkbenchSelection,
} from '@evidence/protocol/modeling';
import type { EvidenceDesktopApi } from '@evidence/desktop-contracts/ipc';
import { JSON_VALUE_SCHEMAS } from '@evidence/schema';
import {
  receiveModelingEvent,
  restoreModelingEvents,
  type ModelingEventStream,
} from './modelingEventStream';

type Blocked = Extract<ModelingWorkbenchEvent, { kind: 'task.blocked' }>;
const blockedText: Record<Blocked['reason'], string> = {
  facts: '还缺业务事实。请核对下面的问题后继续。',
  invalid: '未保存：请修正工作稿。',
  approval: '需要你批准本次具体修改；聊天里的“同意”不会保存。',
  stale: '模型或选区已变化。请重新核对，不会重发旧修改。',
  unknown: '写入结果未知。请查证原操作，不要重新提交。',
  denied: '本次操作未获授权或已被拒绝，未写入。',
  budget: '本次工作已暂停；请缩小问题或补充事实。',
  failed: '本次任务没有完成。',
};
const fieldText: Record<string, string> = {
  label: '名称',
  value: '值',
  values: '原件字段',
  formula: '算式',
  outcome: '判定结果',
  title: '标题',
  asOf: '业务时点',
  steps: '步骤',
  'values.payable': '应付',
  'values.carry': '结转',
  'values.revenue': '实收合计',
  'values.received_amount': '实收金额',
  'values.earned': '计提金额',
  'values.offset': '抵扣金额',
};
function valueText(value: unknown) {
  if (typeof value === 'string') return value;
  if (
    value &&
    typeof value === 'object' &&
    'currency' in value &&
    value.currency === 'CNY'
  ) {
    const money = JSON_VALUE_SCHEMAS.money.safeParse(value);
    if (money.success) {
      const { minorUnits } = money.data;
      const digits = String(Math.abs(minorUnits)).padStart(3, '0');
      return `${minorUnits < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)} 元`;
    }
  }
  return JSON.stringify(value);
}
const fieldLabel = (field: string) => fieldText[field] ?? field;

function changeText(change: {
  field: string;
  before?: unknown;
  after?: unknown;
}) {
  if (change.field === 'evidence') return '移除输入凭证';
  const label = fieldLabel(change.field.replace(/^rules\./, ''));
  const before = 'before' in change ? valueText(change.before) : '（无）';
  const after = 'after' in change ? valueText(change.after) : '（无）';
  return `${label}：${before} → ${after}`;
}

type Props = {
  handle: string;
  connected: boolean;
  revision: number;
  selection?: ModelingWorkbenchSelection;
  flowTitle?: string;
  steps: readonly { ref: string; sequence: number; label: string }[];
  aiAvailable: boolean;
  storyFiltered: boolean;
  onSourceFilter(refs?: ReadonlySet<string>): void;
  projects: Pick<
    EvidenceDesktopApi['projects'],
    'request' | 'onRuntimeEvent' | 'decideModeling'
  >;
  request?: { id: number; text: string; mode: 'R' | 'W' };
  onRequestHandled?(id: number): void;
  onLocate(location: ModelingSourceLocation, field: string): void;
  onReturn?: () => void;
  onClose(): void;
  open: boolean;
};
type Task = {
  id: string;
  mode: 'R' | 'W';
  selection?: ModelingWorkbenchSelection;
};

export function ModelingWorkbenchPanel({
  handle,
  connected,
  revision,
  selection,
  flowTitle,
  steps,
  aiAvailable,
  storyFiltered,
  onSourceFilter,
  projects,
  request,
  onRequestHandled,
  onClose,
  onLocate,
  onReturn,
  open,
}: Props) {
  const heading = useId();
  const [mode, setMode] = useState<Task['mode']>('R');
  const [input, setInput] = useState('');
  const [editor, setEditor] = useState<'prompt' | 'eml'>('prompt');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [omitted, setOmitted] = useState<string[]>([]);
  const [sourcesOnly, setSourcesOnly] = useState(false);
  const [hypothesisClosed, setHypothesisClosed] = useState(false);
  const [repair, setRepair] = useState({ find: '', replace: '' });
  const storage = `modeling-task:${handle}`;
  const [task, setTask] = useState<Task | undefined>(() => {
    try {
      const saved = sessionStorage.getItem(storage);
      return saved ? (JSON.parse(saved) as Task) : undefined;
    } catch {
      return undefined;
    }
  });
  const taskRef = useRef(task);
  const handledRequest = useRef<number | undefined>(undefined);
  const streamRef = useRef<ModelingEventStream>({
    taskId: task?.id ?? '',
    sequence: 0,
    events: [],
  });
  const [events, setEvents] = useState<ModelingWorkbenchEvent[]>([]);
  const live = useRef({ handle, connected, revision, selection, onLocate });
  useEffect(() => {
    live.current = { handle, connected, revision, selection, onLocate };
  }, [handle, connected, revision, selection, onLocate]);
  useEffect(() => {
    let mounted = true;
    let refreshing = false;
    const pending = new Map<number, ModelingWorkbenchEvent>();
    const refresh = async (id: string) => {
      if (refreshing) return;
      refreshing = true;
      try {
        const result = (await projects.request(handle, 'modeling.snapshot', {
          taskId: id,
        })) as { sessionId: string; data: unknown };
        if (
          !mounted ||
          result.sessionId !== handle ||
          taskRef.current?.id !== id
        )
          return;
        const snapshot = ModelingWorkbenchSnapshotSchema.parse(result.data);
        streamRef.current = restoreModelingEvents(streamRef.current, snapshot);
        for (const [sequence, event] of pending) {
          if (event.taskId !== id || sequence <= streamRef.current.sequence)
            pending.delete(sequence);
        }
        while (pending.has(streamRef.current.sequence + 1)) {
          const event = pending.get(streamRef.current.sequence + 1)!;
          pending.delete(event.sequence);
          streamRef.current = receiveModelingEvent(
            streamRef.current,
            event,
          ).state;
        }
        setEvents(streamRef.current.events);
        const last = streamRef.current.events.at(-1);
        setBusy(
          last
            ? last.kind !== 'task.finished' && snapshot.active
            : snapshot.active,
        );
      } catch {
        if (mounted && taskRef.current?.id === id) {
          setBusy(false);
          setError('无法恢复任务状态；没有重发原操作。');
        }
      } finally {
        refreshing = false;
      }
    };
    const remove = projects.onRuntimeEvent((raw) => {
      const envelope = raw as {
        sessionId?: string;
        type?: string;
        taskId?: string;
        data?: { event?: unknown };
      };
      if (envelope.sessionId !== handle || !taskRef.current) return;
      if (envelope.type === 'disconnected') {
        setBusy(false);
        setDeciding(false);
        return;
      }
      if (
        envelope.type === 'failed' &&
        envelope.taskId === taskRef.current.id
      ) {
        setBusy(false);
        setError('运行时未接受本次任务。请核对选区与版本。');
        return;
      }
      if (envelope.type !== 'modeling') return;
      const parsed = ModelingWorkbenchEventSchema.safeParse(
        envelope.data?.event,
      );
      if (!parsed.success) return;
      const event = parsed.data;
      const next = receiveModelingEvent(streamRef.current, event);
      if (next.gap) {
        if (pending.size >= 96) pending.delete(pending.keys().next().value!);
        pending.set(event.sequence, event);
        void refresh(event.taskId);
        return;
      }
      if (next.state !== streamRef.current) {
        streamRef.current = next.state;
        setEvents(next.state.events);
        if (event.kind === 'task.started') setBusy(true);
        if (event.kind === 'task.finished') setBusy(false);
      }
    });
    if (connected && taskRef.current) void refresh(taskRef.current.id);
    return () => {
      mounted = false;
      remove();
    };
  }, [connected, handle, projects]);
  const currentMode = task?.mode ?? mode;
  const currentSelection = task ? task.selection : selection;
  const started = events.findLast((event) => event.kind === 'task.started');
  const current = started
    ? events.filter((event) => event.turnId === started.turnId)
    : events;
  const finished = current.findLast((event) => event.kind === 'task.finished');
  const lastBlock = current.findLast((event) => event.kind === 'task.blocked');
  const blocked =
    finished?.status === 'completed' ||
    finished?.status === 'cancelled' ||
    (finished && lastBlock && lastBlock.sequence > finished.sequence)
      ? undefined
      : lastBlock;
  const preview = current.findLast((event) => event.kind === 'draft.checked');
  const commit = current.findLast((event) => event.kind === 'model.committed');
  const currentRehearsal = current.findLast(
    (event) => event.kind === 'rehearsal.finished',
  );
  const originalReplay = hypothesisClosed
    ? events.findLast(
        (
          event,
        ): event is Extract<
          ModelingWorkbenchEvent,
          { kind: 'rehearsal.finished' }
        > => event.kind === 'rehearsal.finished' && event.mode === 'replay',
      )
    : undefined;
  const rehearsal = hypothesisClosed ? originalReplay : currentRehearsal;
  const proposal = blocked?.proposal;
  const changedSelection =
    !!task &&
    (task.selection?.flowId !== selection?.flowId ||
      task.selection?.stepRef !== selection?.stepRef);
  const hasRehearsal = !!rehearsal;
  const ruleChanges = rehearsal?.differences?.filter(({ field }) =>
    field.startsWith('rules.'),
  );
  const unavailable = !connected || busy || deciding || !!proposal;
  const omitSteps = currentSelection?.flowId === selection?.flowId ? steps : [];
  const sourceEvents = originalReplay
    ? events.filter(({ turnId }) => turnId === originalReplay.turnId)
    : current;
  const sourceRows = sourceEvents.flatMap((event) =>
    event.kind === 'source.resolved'
      ? event.sources.map((source) => ({ event, source }))
      : [],
  );
  const relatedSteps = new Set(
    sourceRows.flatMap(({ event, source }) =>
      source.location?.kind === 'step' &&
      source.location.flowId === selection?.flowId &&
      event.base.revision === revision
        ? [source.location.stepRef]
        : [],
    ),
  );
  const shownSources = sourcesOnly
    ? sourceRows.filter(({ source }) => source.jump)
    : sourceRows;
  const formatTitle = started?.title ?? flowTitle;

  function begin(action: ModelingWorkbenchAction, fresh = false) {
    const nextTask =
      !fresh && task ? task : { id: crypto.randomUUID(), mode, selection };
    if (!connected || busy || deciding || proposal) return;
    if (taskRef.current?.id !== nextTask.id) {
      taskRef.current = nextTask;
      setTask(nextTask);
      streamRef.current = { taskId: nextTask.id, sequence: 0, events: [] };
      setEvents([]);
      try {
        sessionStorage.setItem(storage, JSON.stringify(nextTask));
      } catch {
        /* live subscription still works */
      }
    }
    setError('');
    onSourceFilter();
    setBusy(true);
    setHypothesisClosed(false);
    void projects
      .request(handle, 'modeling.start', {
        version: MODELING_WORKBENCH_VERSION,
        taskId: nextTask.id,
        turnId: crypto.randomUUID(),
        mode: nextTask.mode,
        selection: nextTask.selection,
        action,
      })
      .catch(() => {
        if (taskRef.current?.id === nextTask.id) {
          setBusy(false);
          setError('无法确认运行时已接收任务；不要重发可能已保存的修改。');
        }
      });
  }
  function freshTask() {
    taskRef.current = undefined;
    setTask(undefined);
    streamRef.current = { taskId: '', sequence: 0, events: [] };
    setEvents([]);
    setOmitted([]);
    setError('');
    sessionStorage.removeItem(storage);
  }
  useEffect(() => {
    if (!request || handledRequest.current === request.id) return;
    handledRequest.current = request.id;
    onRequestHandled?.(request.id);
    if (!connected) {
      setError('运行时连接中断。请先核对磁盘；不会重发原请求。');
      return;
    }
    const requestMode = request.mode;
    setMode(requestMode);
    setEditor('prompt');
    setInput('');
    const nextTask =
      taskRef.current &&
      taskRef.current.mode === requestMode &&
      taskRef.current.selection?.flowId === selection?.flowId &&
      taskRef.current.selection?.stepRef === selection?.stepRef
        ? taskRef.current
        : { id: crypto.randomUUID(), mode: requestMode, selection };
    if (taskRef.current?.id !== nextTask.id) {
      taskRef.current = nextTask;
      setTask(nextTask);
      streamRef.current = { taskId: nextTask.id, sequence: 0, events: [] };
      setEvents([]);
      try {
        sessionStorage.setItem(storage, JSON.stringify(nextTask));
      } catch {
        /* live subscription still works */
      }
    }
    setError('');
    onSourceFilter();
    setBusy(true);
    setHypothesisClosed(false);
    void projects
      .request(handle, 'modeling.start', {
        version: MODELING_WORKBENCH_VERSION,
        taskId: nextTask.id,
        turnId: crypto.randomUUID(),
        mode: nextTask.mode,
        selection: nextTask.selection,
        action: { kind: 'prompt', text: request.text },
      })
      .catch(() => {
        if (taskRef.current?.id === nextTask.id) {
          setBusy(false);
          setError('无法确认运行时已接收任务；不要重发可能已保存的修改。');
        }
      });
  }, [
    connected,
    handle,
    onRequestHandled,
    onSourceFilter,
    projects,
    request,
    selection,
    storage,
  ]);
  async function decide(approved: boolean) {
    if (!proposal || !task || deciding) return;
    setDeciding(true);
    try {
      await projects.decideModeling(handle, task.id, {
        proposalRef: proposal.proposalRef,
        digest: proposal.digest,
        approved,
      });
    } catch {
      setError('批准已失效或无法查证，请重新核对模型。');
    } finally {
      setDeciding(false);
    }
  }
  async function locate(
    event: ModelingWorkbenchEvent,
    ref: unknown,
    field: string,
  ) {
    if (!task || !connected || event.base.revision !== revision) return;
    if (storyFiltered) onSourceFilter();
    const before = live.current;
    try {
      const result = (await projects.request(handle, 'modeling.locate', {
        taskId: task.id,
        base: event.base,
        ref,
        field,
      })) as { sessionId: string; data: { location: unknown } };
      const parsed = ModelingSourceLocationSchema.safeParse(
        result.data.location,
      );
      if (
        taskRef.current?.id !== task.id ||
        live.current.handle !== before.handle ||
        live.current.revision !== before.revision ||
        live.current.selection?.flowId !== before.selection?.flowId ||
        live.current.selection?.stepRef !== before.selection?.stepRef ||
        !live.current.connected
      )
        return;
      if (!parsed.success || result.sessionId !== handle) {
        setError('来源已不可用，请核对最新模型。');
        return;
      }
      live.current.onLocate(parsed.data, field);
    } catch {
      setError('来源已不可用，请核对最新模型。');
    }
  }

  return (
    <aside
      hidden={!open}
      aria-labelledby={heading}
      className="absolute inset-y-0 right-0 z-41 w-[min(100%,26rem)] overflow-y-auto border-l border-border bg-background p-4 shadow-lg"
    >
      <header className="mb-3 flex items-center justify-between gap-2">
        <h2 id={heading} className="text-base font-semibold">
          建模任务
        </h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          收起
        </Button>
      </header>
      <p className="text-sm text-muted-foreground">
        {currentMode === 'R' ? '仅讨论 / 只读' : '编辑模型'}
        {formatTitle ? ` · ${formatTitle}` : ''}
      </p>
      {changedSelection && (
        <p className="text-xs text-muted-foreground">
          任务仍绑定原选区。要针对当前选区操作，请新建任务。
        </p>
      )}
      {!connected && (
        <p role="alert">运行时连接中断。请先核对磁盘；不会重发原请求。</p>
      )}
      {error && (
        <p role="alert" className="my-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="my-3 flex flex-wrap items-center gap-2">
        {task ? (
          <Button
            size="sm"
            variant="outline"
            disabled={unavailable}
            onClick={freshTask}
          >
            新建任务
          </Button>
        ) : (
          <div className="flex items-center gap-2 text-sm">
            <label htmlFor={`${heading}-mode`}>任务权限</label>
            <SelectField
              id={`${heading}-mode`}
              value={mode}
              onValueChange={(value) => {
                setMode(value === 'W' ? 'W' : 'R');
                if (value !== 'W' && editor === 'eml') {
                  setEditor('prompt');
                  setInput('');
                }
              }}
            >
              <SelectItem value="R">仅讨论 / 只读</SelectItem>
              <SelectItem value="W">编辑模型</SelectItem>
            </SelectField>
          </div>
        )}
        {(busy || proposal) && (
          <Button
            size="sm"
            variant="outline"
            disabled={!connected || !task}
            onClick={() => {
              if (task)
                void projects
                  .request(handle, 'modeling.cancel', { taskId: task.id })
                  .catch(() =>
                    setError('无法确认取消；正在保存的操作需要查证。'),
                  );
            }}
          >
            取消任务
          </Button>
        )}
      </div>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!input.trim()) return;
          if (editor === 'prompt' && aiAvailable)
            begin({ kind: 'prompt', text: input.trim() });
          else if (editor === 'eml' && currentMode === 'W')
            begin({ kind: 'eml', program: input, intent: 'apply' });
        }}
      >
        <div className="flex items-center gap-2 text-sm">
          <label htmlFor={`${heading}-action`}>操作</label>
          <SelectField
            id={`${heading}-action`}
            value={editor}
            onValueChange={(value) => {
              setInput('');
              setEditor(value === 'eml' ? 'eml' : 'prompt');
            }}
          >
            <SelectItem value="prompt">业务问题</SelectItem>
            <SelectItem value="eml" disabled={currentMode !== 'W'}>
              EML 工作稿
            </SelectItem>
          </SelectField>
        </div>
        {editor === 'prompt' && !aiAvailable ? (
          <p className="text-sm text-muted-foreground">
            配置 AI 模型服务后可提问。无需配置即可演练或编辑 EML。
          </p>
        ) : (
          <>
            <label className="block text-sm">
              {editor === 'prompt' ? '问题或补充事实' : 'EML 工作稿'}
              <textarea
                required
                maxLength={65536}
                rows={4}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                className="mt-1 block w-full rounded border border-border bg-background p-2"
              />
            </label>
            <div className="flex gap-2">
              {editor === 'eml' && (
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  disabled={unavailable || currentMode !== 'W' || !input.trim()}
                  onClick={() =>
                    begin({ kind: 'eml', program: input, intent: 'preview' })
                  }
                >
                  预检（未保存）
                </Button>
              )}
              <Button
                size="sm"
                type="submit"
                disabled={
                  unavailable ||
                  !input.trim() ||
                  (editor === 'eml' && currentMode !== 'W')
                }
              >
                {editor === 'prompt' ? '提交问题' : '申请提交'}
              </Button>
            </div>
          </>
        )}
      </form>
      <div className="my-4 space-y-2 border-y border-border py-3">
        <Button
          size="sm"
          variant="outline"
          disabled={unavailable || !currentSelection}
          onClick={() => begin({ kind: 'replay' })}
        >
          回放当前选区
        </Button>
        {currentSelection?.stepRef && (
          <Button
            size="sm"
            variant="outline"
            disabled={unavailable}
            onClick={() => begin({ kind: 'replay', wholeFlow: true })}
          >
            回放全流程
          </Button>
        )}
        {!currentSelection && (
          <p className="text-xs text-muted-foreground">
            需要有正式示例的故事或组合旅程才能核算；自动推导流程仅供预览。
          </p>
        )}
        {omitSteps.length > 0 && (
          <details>
            <summary className="cursor-pointer text-sm">
              假设推演：移除本次输入凭证
            </summary>
            <fieldset className="max-h-40 space-y-1 overflow-y-auto p-2">
              <legend className="text-sm">
                选择要暂时移除的凭证（共 {omitSteps.length} 步）
              </legend>
              {omitSteps.map(({ ref, sequence, label }) => (
                <label key={ref} className="flex items-baseline gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={omitted.includes(ref)}
                    onChange={(event) =>
                      setOmitted(
                        event.target.checked
                          ? [...omitted, ref]
                          : omitted.filter((id) => id !== ref),
                      )
                    }
                  />
                  {sequence}. {label}
                </label>
              ))}
            </fieldset>
            <Button
              size="sm"
              variant="outline"
              disabled={unavailable || !omitted.length}
              onClick={() => begin({ kind: 'what_if', omit: omitted })}
            >
              进行假设推演
            </Button>
          </details>
        )}
      </div>
      <p role="status" className="my-2 text-sm font-medium">
        {busy && !proposal
          ? '运行中 · 可继续阅读、切换选区或取消'
          : finished
            ? `${{ completed: '本轮已结束', blocked: '本轮暂停', cancelled: '本轮已取消', failed: '本轮失败' }[finished.status]} · ${finished.saved ? '已保存' : '无新保存'}${!rehearsal && finished.saved ? ' · 尚未正式回放' : ''}`
            : ''}
      </p>
      {finished?.answer && (
        <p className="my-2 whitespace-pre-wrap text-sm">{finished.answer}</p>
      )}
      {!!finished?.unresolved?.length && (
        <ul className="list-disc pl-5 text-sm">
          {finished.unresolved.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      )}
      {blocked && (
        <section
          aria-label="待处理"
          className="my-3 space-y-2 rounded border border-border p-3 text-sm"
        >
          {proposal?.facts ? (
            <>
              <p>先核对经办授权。确认事实不会保存修改，还需单独批准变更。</p>
              <ul>
                {proposal.facts.map((fact, index) => (
                  <li key={index}>{fact}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>{blockedText[blocked.reason]}</p>
          )}
          {!!blocked.questions?.length && (
            <ul className="list-disc pl-5">
              {blocked.questions.map((question, index) => (
                <li key={index}>{question}</li>
              ))}
            </ul>
          )}
          {!!blocked.candidates?.length && (
            <ul className="list-disc pl-5">
              {blocked.candidates.map((candidate, index) => (
                <li key={index}>{candidate}</li>
              ))}
            </ul>
          )}
          {blocked.operationRef && task && (
            <Button
              size="sm"
              variant="outline"
              disabled={!connected || busy}
              onClick={() => {
                void projects
                  .request(handle, 'modeling.verify', {
                    taskId: task.id,
                    ref: blocked.operationRef,
                  })
                  .catch(() => setError('暂时无法查证原操作。没有重试写入。'));
              }}
            >
              查证原操作
            </Button>
          )}
          {(blocked.code || blocked.diagnostics?.length) && (
            <details>
              <summary>技术详情</summary>
              {blocked.code && <p>{blocked.code}</p>}
              {blocked.diagnostics?.map((diagnostic, index) => (
                <p key={index}>
                  {diagnostic.code} · {diagnostic.line}:{diagnostic.column} ·{' '}
                  {diagnostic.message}
                </p>
              ))}
            </details>
          )}
          {currentMode === 'W' &&
            editor === 'eml' &&
            ['facts', 'invalid'].includes(blocked.reason) && (
              <details>
                <summary>局部修正原工作稿</summary>
                <label className="block">
                  精确查找
                  <textarea
                    rows={2}
                    className="block w-full border border-border bg-background"
                    value={repair.find}
                    onChange={(event) =>
                      setRepair({ ...repair, find: event.target.value })
                    }
                  />
                </label>
                <label className="block">
                  替换为
                  <textarea
                    rows={2}
                    className="block w-full border border-border bg-background"
                    value={repair.replace}
                    onChange={(event) =>
                      setRepair({ ...repair, replace: event.target.value })
                    }
                  />
                </label>
                <Button
                  size="sm"
                  disabled={
                    unavailable ||
                    !repair.find ||
                    blocked.base.revision !== revision
                  }
                  onClick={() => begin({ kind: 'repair', edits: [repair] })}
                >
                  应用局部修正
                </Button>
              </details>
            )}
          {proposal && (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={
                  !connected || deciding || proposal.base.revision !== revision
                }
                onClick={() => void decide(true)}
              >
                {proposal.facts ? '确认经办授权事实' : '批准本次修改'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!connected || deciding}
                onClick={() => void decide(false)}
              >
                {proposal.facts ? '否认授权并放弃修改' : '拒绝本次修改'}
              </Button>
              {proposal.base.revision !== revision && (
                <p>版本已变；旧提案不能再保存。取消后可重新读取。</p>
              )}
            </div>
          )}
        </section>
      )}
      {preview && (
        <details className="my-3 text-sm" open={proposal ? true : undefined}>
          <summary>{commit ? '已保存变更' : '预检差异 · 未保存'}</summary>
          <ul className="space-y-1 break-words pl-3">
            {preview.diff.map((change, index) => (
              <li key={index}>
                {fieldLabel(change.field)}：
                {'before' in change ? valueText(change.before) : '（新增）'} →{' '}
                {'after' in change ? valueText(change.after) : '（移除）'}
              </li>
            ))}
          </ul>
          {preview.impact.map(({ summary }, index) => (
            <p key={index}>影响：{summary}</p>
          ))}
          {preview.requiredApprovals.length > 0 && (
            <p>
              需重新核对：
              {preview.requiredApprovals
                .map(({ summary }) => summary)
                .join('；')}
            </p>
          )}
          {preview.gaps.map(({ message }, index) => (
            <p key={index}>缺口：{message}</p>
          ))}
        </details>
      )}
      {commit && (
        <div className="my-2 space-y-1 text-sm">
          <p>
            已保存版本 {commit.base.revision}，涉及 {commit.changes.length} 项。
          </p>
          {commit.checkpoint.kind === 'checkpoint' &&
            commit.base.revision === revision && (
              <Button
                size="sm"
                variant="outline"
                disabled={unavailable}
                onClick={() => {
                  if (commit.checkpoint.kind === 'checkpoint')
                    begin({
                      kind: 'undo',
                      base: commit.base,
                      checkpoint: {
                        kind: 'checkpoint',
                        id: commit.checkpoint.id,
                      },
                    });
                }}
              >
                撤销本次修改
              </Button>
            )}
        </div>
      )}
      {hasRehearsal && (
        <section className="my-3 space-y-1 text-sm" aria-label="演练结果">
          <p>
            {rehearsal.mode === 'what_if'
              ? '假设推演 · 不写回模型'
              : '正式回放'}{' '}
            ·{' '}
            {rehearsal.base.revision !== revision
              ? '模型有新版本，待重新核算'
              : rehearsal.passed
                ? '通过'
                : '存在缺口'}{' '}
            · {rehearsal.compiledCount}/{rehearsal.totalCount} 步
          </p>
          {rehearsal.gaps.map(({ message }, index) => (
            <p key={index}>{message}</p>
          ))}
          {!!rehearsal.differences?.length && (
            <details>
              <summary>推演与正式模型的差异</summary>
              <ul>
                {rehearsal.differences.map((change, index) =>
                  change.field.startsWith('rules.') ? null : (
                    <li key={index}>{changeText(change)}</li>
                  ),
                )}
              </ul>
              {!!ruleChanges?.length && (
                <details>
                  <summary>规则求值变化（{ruleChanges.length} 项）</summary>
                  <ul className="break-words">
                    {ruleChanges.map((change, index) => (
                      <li key={index}>{changeText(change)}</li>
                    ))}
                  </ul>
                </details>
              )}
            </details>
          )}
          {rehearsal.mode === 'what_if' && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (
                  events.some(
                    (event) =>
                      event.kind === 'rehearsal.finished' &&
                      event.mode === 'replay' &&
                      event.base.revision === revision,
                  )
                )
                  setHypothesisClosed(true);
                else begin({ kind: 'replay' });
              }}
            >
              退出推演，查看正式模型
            </Button>
          )}
        </section>
      )}
      {!!sourceRows.length && (
        <section className="mt-3 space-y-1 text-sm" aria-label="来源">
          <h3 className="font-medium">原件与核算依据</h3>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={sourcesOnly}
              onChange={(event) => setSourcesOnly(event.target.checked)}
            />
            只看可定位原件（{shownSources.length}/{sourceRows.length} 项）
          </label>
          {onReturn && (
            <Button size="sm" variant="outline" onClick={onReturn}>
              返回原选区
            </Button>
          )}
          {(storyFiltered || relatedSteps.size > 0) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                onSourceFilter(storyFiltered ? undefined : relatedSteps)
              }
            >
              {storyFiltered
                ? '查看全流程'
                : `在故事中仅看相关原件（${relatedSteps.size}/${steps.length} 步）`}
            </Button>
          )}
          <ul className="space-y-1">
            {shownSources.map(({ event, source }) => (
              <li
                key={`${event.sequence}:${source.ref.id}:${source.field}`}
                className="break-words"
              >
                {source.jump ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="underline"
                    disabled={!connected || event.base.revision !== revision}
                    onClick={() => void locate(event, source.ref, source.field)}
                  >
                    {source.title} · {fieldLabel(source.field)}
                  </Button>
                ) : (
                  <strong>{source.title}</strong>
                )}
                <small className="ml-1">{valueText(source.value)}</small>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
