import { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import type { ThreadMessageLike } from '@evidence/desktop-ui-chat';
import type { AttributeAST } from '@evidence/schema';
import { projectModelingTurn } from './modelingParts';
import {
  MODELING_WORKBENCH_VERSION,
  ModelingSourceLocationSchema,
  ModelingWorkbenchEventSchema,
  ModelingWorkbenchSelectionSchema,
  ModelingWorkbenchSnapshotSchema,
  type ModelingSourceLocation,
  type ModelingWorkbenchAction,
  type ModelingWorkbenchEvent,
  type ModelingWorkbenchSelection,
} from '@evidence/protocol/modeling';
import type { EvidenceDesktopApi } from '@evidence/desktop-contracts/ipc';
import {
  receiveModelingEvent,
  restoreModelingEvents,
  type ModelingEventStream,
} from './modelingEventStream';
import {
  reviewScopeKey,
  sameReviewSelection,
  type ReviewPromptRequest,
  type ReviewPromptScope,
} from './reviewRouting';

export type ConversationScope = {
  handle: string;
  connected: boolean;
  revision: number;
  selection?: ModelingWorkbenchSelection;
  stepNumber?: number;
  steps: readonly {
    ref: string;
    sequence: number;
    label: string;
    canOmit: boolean;
  }[];
  stepAttribute(entityId: string, name: string): AttributeAST | undefined;
  sourceAttribute(
    location: ModelingSourceLocation,
    field: string,
  ): AttributeAST | undefined;
  storyFiltered: boolean;
  onSourceFilter(refs?: ReadonlySet<string>): void;
  projects: Pick<
    EvidenceDesktopApi['projects'],
    'request' | 'onRuntimeEvent' | 'decideModeling'
  >;
  onLocate(location: ModelingSourceLocation, field: string): void;
  onReturn?: () => void;
  reviewKey?: string;
  graphKey?: string;
  onModelCommitted?(
    event: Extract<ModelingWorkbenchEvent, { kind: 'model.committed' }>,
  ): void;
};
const savedTask = z.strictObject({
  id: z.uuid(),
  mode: z.enum(['R', 'W']),
  selection: ModelingWorkbenchSelectionSchema.optional(),
});
type Task = z.infer<typeof savedTask> & {
  viewSelection?: ModelingWorkbenchSelection;
  graphKey?: string;
  context?: ReviewPromptScope;
  reviewKey?: string;
};
type LocalTurn = {
  id: string;
  mode: Task['mode'];
  onResult?: ReviewPromptRequest['onResult'];
  committed?: boolean;
};

function continuationScope(
  context?: ReviewPromptRequest,
): ReviewPromptScope | undefined {
  if (!context) return;
  const { label, review, selection, batchId } = context;
  let readOnly = context.readOnly;
  let target = review?.target;
  // A button authorizes one turn, not future edits typed into the conversation.
  if (target?.kind === 'assumption') {
    target = { kind: 'assumption', id: target.id };
  } else if (target?.kind === 'dispute' && target.supplement) {
    readOnly = true;
    target = { kind: 'dispute', id: target.id };
  } else if (target?.kind === 'field' && target.challenge) {
    readOnly = true;
    target = {
      kind: 'field',
      entityId: target.entityId,
      fieldName: target.fieldName,
    };
  }
  return {
    label,
    selection,
    batchId,
    readOnly,
    review: review && target && { revision: review.revision, target },
  };
}

type Action = ModelingWorkbenchAction;
type Request = { id: string; kind: Action['kind']; label: string };
function describe(action: Action, steps: ConversationScope['steps']) {
  switch (action.kind) {
    case 'prompt':
      return action.text;
    case 'eml':
      return action.intent === 'preview'
        ? '预检 EML 工作稿'
        : '申请提交 EML 工作稿';
    case 'repair':
      return '局部修正工作稿';
    case 'undo':
      return '撤销本次修改';
    case 'replay':
      return action.wholeFlow ? '回放全流程' : '回放当前选区';
    case 'what_if':
      return `假设推演 · 移除${steps
        .filter((s) => action.omit.includes(s.ref))
        .map((s) => `第 ${s.sequence} 步 ${s.label}`)
        .join('、')}`;
  }
}

function summarize(current: ModelingWorkbenchEvent[]) {
  const finished = current.findLast((event) => event.kind === 'task.finished');
  const lastBlock = current.findLast((event) => event.kind === 'task.blocked');
  const blocked =
    (finished &&
      lastBlock &&
      finished.sequence > lastBlock.sequence &&
      (finished.status === 'completed' || finished.status === 'cancelled')) ||
    (lastBlock &&
      current.some(
        (e) =>
          e.kind === 'model.committed' &&
          e.sequence > lastBlock.sequence &&
          e.operationId ===
            (lastBlock.operationId ?? lastBlock.proposal?.operationId),
      ))
      ? undefined
      : lastBlock;
  const response = current.findLast(
    (event) => event.kind === 'task.finished' && !!event.answer,
  );
  const preview = current.findLast((event) => event.kind === 'draft.checked');
  const commit = current.findLast((event) => event.kind === 'model.committed');
  const rehearsal = current.findLast(
    (event) => event.kind === 'rehearsal.finished',
  );
  const calls = new Map<
    string,
    Extract<ModelingWorkbenchEvent, { kind: 'task.activity' }>
  >();
  for (const event of current)
    if (event.kind === 'task.activity') calls.set(event.activityId, event);
  const activities = [...calls.values()].map((activity) => {
    if (
      !activity.operationId ||
      !['needs_approval', 'unknown'].includes(activity.outcome ?? '')
    )
      return activity;
    const receipt = current.findLast(
      (e) =>
        (e.kind === 'model.committed' || e.kind === 'task.blocked') &&
        e.operationId === activity.operationId,
    );
    if (receipt?.kind === 'model.committed')
      return {
        ...activity,
        status: 'completed' as const,
        outcome: 'committed',
        detail: '已保存',
      };
    if (receipt?.kind === 'task.blocked' && receipt.reason === 'denied')
      return {
        ...activity,
        status: 'failed' as const,
        outcome: 'denied',
        detail: '未获批准，未保存',
      };
    if (
      finished?.status === 'cancelled' &&
      activity.outcome === 'needs_approval'
    )
      return { ...activity, outcome: 'cancelled', detail: '已取消，未保存' };
    return activity;
  });
  const citations =
    response?.kind === 'task.finished' ? response.cited : undefined;
  const sources: {
    event: Extract<ModelingWorkbenchEvent, { kind: 'source.resolved' }>;
    source: Extract<
      ModelingWorkbenchEvent,
      { kind: 'source.resolved' }
    >['sources'][number];
    citation?: number;
  }[] = [];
  for (const event of current) {
    if (event.kind !== 'source.resolved') continue;
    for (const source of event.sources) {
      const index =
        citations &&
        event.base.digest === response?.base.digest &&
        event.base.revision === response.base.revision
          ? citations.findIndex(
              (c) =>
                c.ref.id === source.ref.id &&
                c.ref.kind === source.ref.kind &&
                c.field === source.field,
            )
          : -1;
      sources.push({
        event,
        source,
        ...(index >= 0 && { citation: index + 1 }),
      });
    }
  }

  return {
    finished,
    answer: response?.kind === 'task.finished' ? response.answer : undefined,
    activities,
    commits: current.filter((event) => event.kind === 'model.committed'),
    previews: current.filter((event) => event.kind === 'draft.checked'),
    rehearsals: current.filter((event) => event.kind === 'rehearsal.finished'),
    blocked,
    preview,
    commit,
    rehearsal,
    sources,
  };
}

export type ModelingTurn = ReturnType<typeof summarize>;

function transcript(
  events: ModelingWorkbenchEvent[],
  requests: Request[],
  busy: boolean,
  hasDraft: boolean,
) {
  const groups = new Map<string, ModelingWorkbenchEvent[]>();
  for (const event of events) {
    const group = groups.get(event.turnId);
    if (group) group.push(event);
    else groups.set(event.turnId, [event]);
  }
  const last = requests.at(-1);
  if (last && !groups.has(last.id)) groups.set(last.id, []);
  const byId = new Map(requests.map((r) => [r.id, r]));
  const messages: ThreadMessageLike[] = [];
  const turns = new Map<string, ReturnType<typeof projectModelingTurn>>();
  const latest = last?.id ?? events.at(-1)?.turnId;
  for (const [id, group] of groups) {
    const request = byId.get(id);
    const turn = projectModelingTurn(
      summarize(group),
      group,
      busy && id === latest,
      hasDraft && id === latest,
      request?.kind === 'eml' && id === latest,
    );
    turns.set(id, turn);
    if (request)
      messages.push({ id: `user:${id}`, role: 'user', content: request.label });
    messages.push({
      id,
      role: 'assistant',
      content: turn.content,
      ...(turn.running && { status: { type: 'running' as const } }),
    });
  }
  return { messages, turns, latest };
}

export function useModelingConversation(
  scope: ConversationScope,
  initialMode: Task['mode'],
  open: () => void,
) {
  const {
    handle,
    connected,
    revision,
    selection,
    projects,
    onLocate,
    storyFiltered,
    onSourceFilter,
    onModelCommitted,
    reviewKey: viewedReview,
    graphKey,
    steps,
  } = scope;

  const [requests, setRequests] = useState<Request[]>([]);
  const [error, setError] = useState('');
  const [deciding, setDeciding] = useState(false);
  // A task key binds an active grant, not the read-only conversation archive.
  const storage = `modeling-task:${handle}`;
  const [task, setTask] = useState<Task | undefined>(() => {
    try {
      const saved = sessionStorage.getItem(storage);
      return saved ? savedTask.safeParse(JSON.parse(saved)).data : undefined;
    } catch {
      return undefined;
    }
  });
  const taskRef = useRef(task);

  const [mode, setMode] = useState(initialMode);
  const restoring = useRef(task);
  const [busy, setBusy] = useState(!!task);
  const starting = useRef(false);
  const [discardedReview, setDiscardedReview] = useState<string>();
  const localTurn = useRef<LocalTurn | undefined>(undefined);
  const streamRef = useRef<ModelingEventStream>({
    taskId: task?.id ?? '',
    sequence: 0,
    events: [],
  });
  const [stream, setStream] = useState(streamRef.current);
  const cancelledTurn = useRef<string | undefined>(undefined);
  const [archive, setArchive] = useState<ModelingWorkbenchEvent[]>([]);
  const [supplementDraft, setSupplement] = useState<{
    id: string;
    text: string;
    turnId: string;
    revision: number;
    mode: Task['mode'];
  }>();
  function clearDraft() {
    if (streamRef.current.draft) {
      streamRef.current = { ...streamRef.current, draft: undefined };
      setStream(streamRef.current);
    }
  }
  const live = useRef({
    handle,
    connected,
    revision,
    selection,
    onLocate,
    onModelCommitted,
  });
  useEffect(() => {
    live.current = {
      handle,
      connected,
      revision,
      selection,
      onLocate,
      onModelCommitted,
    };
  }, [handle, connected, revision, selection, onLocate, onModelCommitted]);
  function settleLocalTurn() {
    const turn = localTurn.current;
    if (!turn) return;
    localTurn.current = undefined;
    turn.onResult?.(!!turn.committed);
  }
  function settleFinishedTurn() {
    const turn = localTurn.current;
    if (!turn) return;
    const events = streamRef.current.events;
    const finished = events.findLast(
      (event) => event.turnId === turn.id && event.kind === 'task.finished',
    );
    if (finished?.kind !== 'task.finished') return;
    const blocked = events.findLast(
      (event) => event.turnId === turn.id && event.kind === 'task.blocked',
    );
    if (
      !turn.committed &&
      finished.status !== 'cancelled' &&
      blocked?.kind === 'task.blocked' &&
      (blocked.proposal || blocked.operationRef)
    )
      return;
    settleLocalTurn();
  }
  useEffect(() => {
    let mounted = true;
    let refreshing = false;
    const pending = new Map<number, ModelingEventStream['events'][number]>();
    let disconnected = !connected;
    const noteCommit = (event: ModelingWorkbenchEvent) => {
      const turn = localTurn.current;
      if (
        event.kind !== 'model.committed' ||
        turn?.id !== event.turnId ||
        turn.mode !== 'W'
      )
        return;
      turn.committed = true;
      live.current.onModelCommitted?.(event);
    };
    const refresh = async (id: string) => {
      if (refreshing) return;
      refreshing = true;
      try {
        const result = (await projects.request(handle, 'modeling.snapshot', {
          taskId: id,
        })) as { sessionId: string; data: unknown };
        if (
          !mounted ||
          disconnected ||
          result.sessionId !== handle ||
          taskRef.current?.id !== id
        )
          return;
        const snapshot = ModelingWorkbenchSnapshotSchema.parse(result.data);
        if (snapshot.taskId !== id) throw Error('modeling.snapshot_mismatch');
        if (restoring.current?.id === id) {
          setMode(restoring.current.mode);
          restoring.current = undefined;
        }
        const receivedThrough = streamRef.current.sequence;
        streamRef.current = restoreModelingEvents(streamRef.current, snapshot);
        // Only newly recovered events from a locally started turn can land.
        for (const event of streamRef.current.events) {
          if (event.sequence > receivedThrough) noteCommit(event);
        }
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
          noteCommit(event);
        }
        setStream(streamRef.current);
        const last = streamRef.current.events.at(-1);
        settleFinishedTurn();
        starting.current = false;
        setBusy(
          last
            ? last.kind !== 'task.finished' && snapshot.active
            : snapshot.active,
        );
      } catch {
        if (mounted && taskRef.current?.id === id) {
          starting.current = false;
          setBusy(false);
          if (restoring.current?.id === id && !streamRef.current.sequence) {
            restoring.current = undefined;
            taskRef.current = undefined;
            setTask(undefined);
            sessionStorage.removeItem(storage);
          }
          clearDraft();
          settleLocalTurn();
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
        disconnected = true;
        settleLocalTurn();
        clearDraft();
        setSupplement(undefined);
        starting.current = false;
        setBusy(false);
        setDeciding(false);
        return;
      }
      if (
        envelope.type === 'failed' &&
        envelope.taskId === taskRef.current.id
      ) {
        starting.current = false;
        setBusy(false);
        clearDraft();
        settleLocalTurn();
        setError('运行时未接受本次任务。请核对选区与版本。');
        return;
      }
      if (disconnected || envelope.type !== 'modeling') return;
      const parsed = ModelingWorkbenchEventSchema.safeParse(
        envelope.data?.event,
      );
      if (!parsed.success) return;
      const event = parsed.data;
      const next = receiveModelingEvent(streamRef.current, event);
      if (next.gap) {
        if (pending.size >= 96) pending.delete(pending.keys().next().value!);
        if (event.kind !== 'assistant.draft')
          pending.set(event.sequence, event);
        clearDraft();
        void refresh(event.taskId);
        return;
      }
      if (next.state !== streamRef.current) {
        streamRef.current = next.state;
        setStream(next.state);
        noteCommit(event);
        if (event.kind === 'task.started') setBusy(true);
        if (event.kind === 'task.finished') {
          starting.current = false;
          setBusy(false);
        }
        if (
          event.kind === 'task.finished' ||
          event.kind === 'task.blocked' ||
          event.kind === 'model.committed'
        )
          settleFinishedTurn();
      }
    });
    if (connected && taskRef.current) void refresh(taskRef.current.id);
    return () => {
      mounted = false;
      remove();
    };
  }, [connected, handle, projects, storage]);

  const hasDraft = !!stream.draft;
  const { messages, turns, latest } = useMemo(
    () =>
      transcript(
        archive.length ? [...archive, ...stream.events] : stream.events,
        requests,
        busy,
        hasDraft,
      ),
    [archive, stream.events, requests, busy, hasDraft],
  );
  const active = latest ? turns.get(latest) : undefined;
  const proposal = active?.blocked?.proposal;
  const unavailable =
    !connected ||
    busy ||
    deciding ||
    !!proposal ||
    !!active?.blocked?.operationRef;
  const sameSelection = sameReviewSelection(
    task?.context ? task.viewSelection : task?.selection,
    selection,
  );
  const continuation =
    sameSelection &&
    task?.context?.review?.revision === revision &&
    task.graphKey === graphKey &&
    discardedReview !== task.id &&
    (!viewedReview || viewedReview === task.reviewKey)
      ? task.context
      : undefined;
  const bound =
    connected &&
    sameSelection &&
    !!task &&
    task.mode === mode &&
    (!task.context?.review || !!continuation) &&
    (!viewedReview || viewedReview === task.reviewKey);
  const canContinue = bound;
  const approvalCurrent =
    !!proposal &&
    !!task &&
    bound &&
    !busy &&
    !deciding &&
    proposal.base.revision === revision &&
    proposal.expires > Date.now();
  const validSupplement =
    canContinue &&
    supplementDraft?.revision === revision &&
    supplementDraft.turnId === latest &&
    supplementDraft.mode === mode;
  const draft =
    bound &&
    busy &&
    cancelledTurn.current !== latest &&
    stream.draft?.turnId === latest &&
    stream.draft?.base.revision === revision
      ? stream.draft.text
      : undefined;
  useEffect(() => {
    if (!bound || streamRef.current.draft?.base.revision !== revision)
      clearDraft();
    if (supplementDraft && !validSupplement) setSupplement(undefined);
  }, [bound, revision, supplementDraft, validSupplement]);
  function supplement(text = '') {
    if (
      !bound ||
      unavailable ||
      !latest ||
      active?.finished?.base.revision !== revision
    )
      return;
    setSupplement({
      text,
      id: crypto.randomUUID(),
      revision,
      turnId: latest,
      mode,
    });
  }
  function begin(
    action: Action,
    requestedMode = mode,
    context?: ReviewPromptRequest,
  ) {
    const checkpoint = active?.commit;
    const undoOwner = action.kind === 'undo' ? task : undefined;
    if (
      action.kind === 'undo' &&
      (!undoOwner ||
        undoOwner.mode !== 'W' ||
        checkpoint?.taskId !== undoOwner.id ||
        checkpoint.base.revision !== revision ||
        checkpoint.base.revision !== action.base.revision ||
        checkpoint.base.digest !== action.base.digest ||
        checkpoint.checkpoint.id !== action.checkpoint.id)
    )
      return false;
    if (
      unavailable ||
      starting.current ||
      (supplementDraft && !validSupplement) ||
      (action.kind === 'prompt' &&
        action.review &&
        (action.review.revision !== revision ||
          action.review !== context?.review))
    )
      return false;
    setSupplement(undefined);
    const requestedSelection = context ? context.selection : selection;
    const nextContext = continuationScope(context);
    const reviewKey = reviewScopeKey(nextContext);
    const nextTask =
      undoOwner ??
      (task &&
      sameSelection &&
      task.mode === requestedMode &&
      task.reviewKey === reviewKey &&
      sameReviewSelection(task.selection, requestedSelection) &&
      discardedReview !== task.id
        ? task
        : {
            id: crypto.randomUUID(),
            mode: requestedMode,
            selection: requestedSelection,
            viewSelection: selection,
            graphKey,
            context: nextContext,
            reviewKey,
          });
    starting.current = true;
    const turnId = crypto.randomUUID();
    localTurn.current = {
      id: turnId,
      mode: nextTask.mode,
      onResult: context?.onResult,
    };
    const request = {
      id: turnId,
      kind: action.kind,
      label: describe(action, steps),
    };
    setRequests((previous) => [...previous.slice(-95), request]);
    if (nextTask !== task) {
      // Keep the previous exchange readable, but never replay it under a new grant.
      const previous = streamRef.current.events;
      if (previous.length)
        setArchive((history) => [...history, ...previous].slice(-96));
      taskRef.current = nextTask;
      setTask(nextTask);
      streamRef.current = { taskId: nextTask.id, sequence: 0, events: [] };
      setStream(streamRef.current);
      try {
        if (nextTask.context?.review) sessionStorage.removeItem(storage);
        else {
          const { id, mode, selection } = nextTask;
          sessionStorage.setItem(
            storage,
            JSON.stringify({ id, mode, selection }),
          );
        }
      } catch {
        /* Keep prompts in memory only. */
      }
    }
    setMode(nextTask.mode);
    setError('');
    onSourceFilter();
    setBusy(true);
    open();
    void projects
      .request(handle, 'modeling.start', {
        version: MODELING_WORKBENCH_VERSION,
        taskId: nextTask.id,
        turnId,
        mode: nextTask.mode,
        selection: nextTask.selection,
        action,
      })
      .catch(() => {
        if (
          taskRef.current?.id === nextTask.id &&
          localTurn.current?.id === turnId
        ) {
          starting.current = false;
          setBusy(false);
          settleLocalTurn();
          setError('无法确认运行时已接收任务；不要重发可能已保存的修改。');
        }
      });
    return true;
  }
  function retryQuestion(text: string) {
    if (!canContinue || task?.mode !== 'R') return false;
    const context = continuation ?? task.context;
    return begin(
      {
        kind: 'prompt',
        text,
        ...(context?.review && { review: context.review }),
      },
      'R',
      context,
    );
  }
  function reset() {
    if (unavailable) return;
    taskRef.current = undefined;
    setTask(undefined);
    streamRef.current = { taskId: '', sequence: 0, events: [] };
    setStream(streamRef.current);
    setArchive([]);
    setSupplement(undefined);
    setRequests([]);
    setError('');
    onSourceFilter();
    sessionStorage.removeItem(storage);
  }
  function cancel() {
    cancelledTurn.current = latest;
    clearDraft();
    if (task)
      void projects
        .request(handle, 'modeling.cancel', { taskId: task.id })
        .catch(() => setError('无法确认取消；正在保存的操作需要查证。'));
  }
  function verify() {
    const ref = active?.blocked?.operationRef;
    if (task && ref)
      void projects
        .request(handle, 'modeling.verify', { taskId: task.id, ref })
        .catch(() => setError('暂时无法查证原操作。没有重试写入。'));
  }
  async function decide(approved: boolean) {
    if (
      !proposal ||
      !task ||
      deciding ||
      !connected ||
      busy ||
      (approved && !approvalCurrent)
    )
      return;
    if (approved && proposal.expires <= Date.now()) {
      setError('批准请求已过期，请重新核对模型。');
      return;
    }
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
    if (
      !task ||
      event.taskId !== task.id ||
      !connected ||
      event.base.revision !== revision
    )
      return;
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

  return {
    scope,
    mode,
    setMode,
    task,
    busy,
    deciding,
    unavailable,
    error,
    proposal,
    approvalCurrent,
    canContinue,
    begin,
    retryQuestion,
    cancel,
    reset,
    verify,
    decide,
    locate,
    messages,
    turns,
    latest,
    active,
    draft,
    activity: active?.current?.label,
    supplement,
    supplementDraft: validSupplement ? supplementDraft : undefined,
    sameSelection,
    continuation,
    dismissReview: () => setDiscardedReview(task?.id),
    action: requests.at(-1)?.kind,
  };
}
export type ModelingConversationState = ReturnType<
  typeof useModelingConversation
>;
