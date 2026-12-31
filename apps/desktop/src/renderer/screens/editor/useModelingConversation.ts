import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { z } from 'zod';
import type { ThreadMessageLike } from '@evidence/desktop-ui-chat';
import type { AttributeAST } from '@evidence/schema';
import {
  projectModelingTurn,
  type ProjectedModelingTurn,
} from './modelingParts';
import {
  blockedOperation,
  modelingDecisions,
  operationAtBase,
  type ModelingDecisions,
} from './modelingReceipts';
import {
  MODELING_WORKBENCH_VERSION,
  sameModelingBase,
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
  sourceTitle?: string;
  sourceGraphBacked?: boolean;
  sourceField?: string;
  readingSelection?: ModelingWorkbenchSelection;
  stepNumber?: number;
  steps: readonly {
    ref: string;
    sequence: number;
    label: string;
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
  unscoped: z.boolean().optional(),
  revoked: z.boolean().optional(),
});
type Task = z.infer<typeof savedTask> & {
  viewSelection?: ModelingWorkbenchSelection;
  sourceField?: string;
  unscoped?: boolean;
  graphKey?: string;
  context?: ReviewPromptScope;
  reviewKey?: string;
};
function rememberTask(storage: string, task: Task) {
  try {
    if (task.context?.review) sessionStorage.removeItem(storage);
    else {
      const { id, mode, selection, unscoped, revoked } = task;
      sessionStorage.setItem(
        storage,
        JSON.stringify({ id, mode, selection, unscoped, revoked }),
      );
    }
  } catch {
    /* Keep prompts in memory only. */
  }
}

type LocalTurn = {
  id: string;
  mode: Task['mode'];
  mayWrite: boolean;
  onResult?: ReviewPromptRequest['onResult'];
  onSaved?: ReviewPromptRequest['onSaved'];
  onEmlCommitted?: () => void;
  committed?: boolean;
  readAfterSave?: boolean;
};

type BusinessInquiry = {
  turnId: string;
  taskId: string;
  text: string;
  scopeKey: string;
  selection: ModelingWorkbenchSelection;
  revision: number;
  startedAt?: TurnEvent<'task.started'>['base'];
};

type BusinessEdit = Omit<BusinessInquiry, 'startedAt'> & {
  base: TurnEvent<'task.started'>['base'];
};

function continuationScope(
  context?: ReviewPromptRequest,
): ReviewPromptScope | undefined {
  if (!context) return;
  const { label, review, selection, batchId, sentenceDiscussion } = context;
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
    sentenceDiscussion,
    review: review && target && { revision: review.revision, target },
  };
}

type Action = Exclude<ModelingWorkbenchAction, { kind: 'replay' | 'what_if' }>;
type EmlDraft = Pick<Extract<Action, { kind: 'eml' }>, 'program' | 'intent'>;
type Request = {
  id: string;
  kind: Action['kind'];
  label: string;
  originalText?: string;
  business?: boolean;
};
function describe(action: Action) {
  switch (action.kind) {
    case 'prompt':
      return action.text;
    case 'eml':
      return action.intent === 'preview'
        ? '预检 EML 工作稿'
        : '申请提交 EML 工作稿';
    case 'repair':
      return action.intent === 'preview' ? '修正并重新预检' : '修正并申请提交';
    case 'undo':
      return '撤销本次修改';
  }
}

type TurnEvent<K extends ModelingWorkbenchEvent['kind']> = Extract<
  ModelingWorkbenchEvent,
  { kind: K }
>;
type SourceEvent = TurnEvent<'source.resolved'>;
type SourceRow = {
  event: SourceEvent;
  source: SourceEvent['sources'][number];
  citation?: number;
};
export interface ModelingTurn {
  finished: TurnEvent<'task.finished'> | undefined;
  response: TurnEvent<'task.finished'> | undefined;
  answer: string | undefined;
  decisions: ModelingDecisions;
  blockers: TurnEvent<'task.blocked'>[];
  blocked: TurnEvent<'task.blocked'> | undefined;
  activities: TurnEvent<'task.activity'>[];
  commits: TurnEvent<'model.committed'>[];
  previews: TurnEvent<'draft.checked'>[];
  rehearsals: TurnEvent<'rehearsal.finished'>[];
  preview: TurnEvent<'draft.checked'> | undefined;
  commit: TurnEvent<'model.committed'> | undefined;
  rehearsal: TurnEvent<'rehearsal.finished'> | undefined;
  sources: SourceRow[];
}

export function summarizeModelingTurn(
  current: readonly ModelingWorkbenchEvent[],
): ModelingTurn {
  const finished = current.findLast((event) => event.kind === 'task.finished');
  const decisions = modelingDecisions(current);
  const response = current.findLast(
    (event): event is TurnEvent<'task.finished'> =>
      event.kind === 'task.finished' && !!event.answer,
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
  const activities = [...calls.values()];
  const identifiedInvalid = new Set<string>();
  for (const activity of activities)
    if (activity.outcome === 'invalid' && activity.operationId)
      identifiedInvalid.add(operationAtBase(activity, activity.operationId));
  const blockers = decisions.pending.filter((block) => {
    if (block.reason !== 'invalid') return true;
    if (!finished || finished.sequence < block.sequence) return false;
    // Older retained activities lacked IDs for failures. Keep that history
    // without claiming a repair or showing each attempt as a current blocker.
    const id = blockedOperation(block);
    return (
      (finished.status !== 'completed' && block === decisions.pending.at(-1)) ||
      (!!id && identifiedInvalid.has(operationAtBase(block, id)))
    );
  });
  // Approval still uses the task's single live proposal. Unknown operations
  // stay independently visible and can be verified by their original ref.
  const blocked =
    blockers.findLast((event) => event.proposal) ??
    blockers.findLast((event) => event.operationRef) ??
    blockers.at(-1);
  const citations = response?.cited;
  const sources: SourceRow[] = [];
  for (const event of current) {
    if (event.kind !== 'source.resolved') continue;
    for (const source of event.sources) {
      const index =
        citations &&
        response &&
        event.taskId === response.taskId &&
        sameModelingBase(event.base, response.base)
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
    response,
    answer: response?.answer,
    decisions,
    blockers,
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
  const turns = new Map<string, ProjectedModelingTurn>();
  const latest = last?.id ?? events.at(-1)?.turnId;
  for (const [id, group] of groups) {
    const request = byId.get(id);
    const turn = projectModelingTurn(
      summarizeModelingTurn(group),
      group,
      busy && id === latest,
      hasDraft && id === latest,
      (request?.kind === 'eml' || request?.kind === 'repair') && id === latest,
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
  engineering = true,
  emlEditor?: {
    program: string;
    setProgram(value: string): void;
    restored?: boolean;
    onCommitted?(program: string): void;
  },
) {
  const {
    handle,
    connected,
    revision,
    selection,
    readingSelection,
    sourceField,
    projects,
    onLocate,
    storyFiltered,
    onSourceFilter,
    onModelCommitted,
    reviewKey: viewedReview,
    graphKey,
  } = scope;

  const [requests, setRequests] = useState<(Request & { mayWrite: boolean })[]>(
    [],
  );
  const [error, setError] = useState('');
  const [startFailure, setStartFailure] = useState<{
    kind: 'rejected' | 'unknown' | 'interrupted';
    detail: string;
    mayWrite: boolean;
  }>();
  const [deciding, setDeciding] = useState(false);
  const resolving = useRef(false);
  type ReceiptAnchor = { turnId: string; sequence: number };
  const [unconfirmed, setUnconfirmed] = useState<ReceiptAnchor>();
  const [decision, setDecision] = useState<ReceiptAnchor>();
  const refreshTask =
    useRef<(id: string, recoveringStart?: boolean) => Promise<void>>(undefined);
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

  const sourceReadOnly = Boolean(
    scope.sourceTitle &&
      readingSelection &&
      (!scope.sourceGraphBacked ||
        !readingSelection.stepRef ||
        !sameReviewSelection(selection, readingSelection)),
  );
  const [mode, setMode] = useState(initialMode);
  if (sourceReadOnly && mode !== 'R') setMode('R');
  const restoring = useRef(task);
  const [busy, setBusy] = useState(!!task);
  const starting = useRef(false);
  const [discardedReview, setDiscardedReview] = useState<string>();
  const localTurn = useRef<LocalTurn | undefined>(undefined);
  const businessScopeKey = JSON.stringify([
    handle,
    connected,
    engineering,
    revision,
    selection?.flowId,
    selection?.stepRef,
    sourceReadOnly,
    sourceField,
    viewedReview,
    graphKey,
  ]);
  const businessInquiry = useRef<BusinessInquiry>(undefined);
  const businessEditRef = useRef<BusinessEdit>(undefined);
  const [businessEditState, setBusinessEdit] = useState<BusinessEdit>();
  const discardBusinessEdit = useCallback(() => {
    businessInquiry.current = undefined;
    businessEditRef.current = undefined;
    setBusinessEdit(undefined);
  }, []);
  useLayoutEffect(discardBusinessEdit, [businessScopeKey, discardBusinessEdit]);
  const submittedEml = useRef<
    EmlDraft & {
      taskId: string;
      turnId: string;
      factsRevision?: number;
    }
  >(undefined);
  // Going back to an earlier selection restores text, not the old precheck.
  useLayoutEffect(() => {
    submittedEml.current = undefined;
  }, [
    handle,
    selection?.flowId,
    selection?.stepRef,
    sourceField,
    graphKey,
    viewedReview,
  ]);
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
  const [recoveryDraft, setRecoveryDraft] = useState<{
    id: string;
    text: string;
    turnId: string;
    revision: number;
    selection: ConversationScope['selection'];
    sourceField?: string;
    graphKey?: string;
    reviewKey?: string;
    mode: Task['mode'];
  }>();
  const discardInputOffer = useCallback(() => {
    setSupplement(undefined);
    setRecoveryDraft(undefined);
  }, []);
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
  const failStart = useCallback(
    (detail: string, refused: boolean, disconnected = false) => {
      const turn = localTurn.current;
      if (!turn || !starting.current) return;
      starting.current = false;
      setBusy(false);
      discardBusinessEdit();
      clearDraft();
      const { events, sequence, taskId } = streamRef.current;
      // Even a refusal arriving after progress cannot rule out a write.
      const started = events.at(-1)?.turnId === turn.id;
      const rejected = refused && !started;
      setStartFailure({
        kind: started ? 'interrupted' : rejected ? 'rejected' : 'unknown',
        detail,
        mayWrite: turn.mayWrite,
      });
      if (rejected) {
        settleLocalTurn();
      } else {
        if (turn.mayWrite) setUnconfirmed({ turnId: turn.id, sequence });
        if (!disconnected) void refreshTask.current?.(taskId, true);
      }
    },
    [discardBusinessEdit],
  );
  useEffect(() => {
    let mounted = true;
    let refreshing = false;
    const pending = new Map<number, ModelingEventStream['events'][number]>();
    let disconnected = !connected;
    const noteLiveBusinessEvent = (event: ModelingWorkbenchEvent) => {
      const inquiry = businessInquiry.current;
      if (
        !inquiry ||
        inquiry.taskId !== event.taskId ||
        inquiry.turnId !== event.turnId
      )
        return;
      if (event.kind === 'task.started') {
        if (
          event.mode === 'R' &&
          event.base.revision === inquiry.revision &&
          sameReviewSelection(event.selection, inquiry.selection)
        )
          inquiry.startedAt = event.base;
        return;
      }
      if (event.kind !== 'task.finished') return;
      businessInquiry.current = undefined;
      if (
        event.intent !== 'modify_story' ||
        event.status !== 'completed' ||
        !inquiry.startedAt ||
        !sameModelingBase(inquiry.startedAt, event.base)
      )
        return;
      const { startedAt: base, ...candidate } = inquiry;
      const edit = { ...candidate, base };
      businessEditRef.current = edit;
      setBusinessEdit(edit);
    };
    const noteLocalEvent = (event: ModelingWorkbenchEvent) => {
      const eml = submittedEml.current;
      if (
        event.kind === 'task.blocked' &&
        event.reason === 'facts' &&
        eml?.taskId === event.taskId &&
        eml.turnId === event.turnId
      )
        eml.factsRevision = event.base.revision;
      const turn = localTurn.current;
      if (
        event.kind !== 'model.committed' ||
        turn?.id !== event.turnId ||
        turn.mode !== 'W'
      )
        return;
      turn.committed = true;
      turn.onSaved?.(event.base.revision);
      turn.onEmlCommitted?.();
      live.current.onModelCommitted?.(event);
    };
    const refresh = async (id: string, recoveringStart = false) => {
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
          if (!restoring.current.revoked) setMode(restoring.current.mode);
          restoring.current = undefined;
        }
        const receivedThrough = streamRef.current.sequence;
        streamRef.current = restoreModelingEvents(streamRef.current, snapshot);
        // Only newly recovered events from a locally started turn can land.
        for (const event of streamRef.current.events) {
          if (event.sequence > receivedThrough) noteLocalEvent(event);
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
          noteLocalEvent(event);
        }
        setStream(streamRef.current);
        const last = streamRef.current.events.at(-1);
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
          if (!recoveringStart) setError('无法恢复任务状态；没有重发原操作。');
        }
      } finally {
        refreshing = false;
      }
    };
    refreshTask.current = refresh;
    const remove = projects.onRuntimeEvent((raw) => {
      const envelope = raw as {
        sessionId?: string;
        type?: string;
        taskId?: string;
        data?: { event?: unknown; code?: string };
      };
      if (envelope.sessionId !== handle || !taskRef.current) return;
      if (envelope.type === 'disconnected') {
        disconnected = true;
        failStart('CLI_DISCONNECTED_RESULT_UNKNOWN', false, true);
        discardBusinessEdit();
        settleLocalTurn();
        clearDraft();
        setSupplement(undefined);
        setRecoveryDraft(undefined);
        starting.current = false;
        setBusy(false);
        resolving.current = false;
        setDeciding(false);
        return;
      }
      if (
        envelope.type === 'failed' &&
        envelope.taskId === taskRef.current.id
      ) {
        const code = envelope.data?.code ?? 'MODELING_TASK_FAILED';
        failStart(
          code,
          !/RESULT_UNKNOWN|workspace\.(unknown|uncertain)/.test(code),
        );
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
        // A snapshot can recover receipts, not an offer to start a new write.
        discardBusinessEdit();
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
        noteLocalEvent(event);
        noteLiveBusinessEvent(event);
        if (event.kind === 'task.started') setBusy(true);
        if (event.kind === 'task.finished') {
          starting.current = false;
          setBusy(false);
        }
      }
    });
    if (connected && taskRef.current) void refresh(taskRef.current.id);
    return () => {
      mounted = false;
      refreshTask.current = undefined;
      remove();
    };
  }, [connected, handle, projects, storage, discardBusinessEdit, failStart]);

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
  const blocker = active?.blocked;
  const card = blocker?.proposal;
  const [expiredProposal, setExpiredProposal] = useState<string>();
  useEffect(() => {
    if (!card || card.expires <= Date.now()) return;
    const timer = setTimeout(
      () => setExpiredProposal(card.proposalRef.id),
      card.expires - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [card]);
  const proposalExpired =
    !!card &&
    (card.expires <= Date.now() || expiredProposal === card.proposalRef.id);
  const proposalStale = !!card && card.base.revision !== revision;
  const proposal = proposalExpired || proposalStale ? undefined : card;
  const request = requests.at(-1);
  const recoveredStart = !request
    ? stream.events.findLast(
        (event): event is TurnEvent<'task.started'> =>
          event.kind === 'task.started' && event.turnId === latest,
      )
    : undefined;
  const mayWrite =
    request && request.id === latest
      ? request.mayWrite
      : task?.mode === 'W' && recoveredStart?.emlIntent !== 'preview';
  const hasOperationRef = !!active?.blockers.some(
    (block) => block.operationRef,
  );
  const unverifiedWorkspace = !!active?.blockers.some(
    (block) =>
      block.reason === 'unknown' ||
      block.code === 'workspace.uncertain' ||
      block.code === 'workspace.unknown',
  );
  const unknown = hasOperationRef || (unverifiedWorkspace && !!mayWrite);
  const finishSequence = active?.finished?.sequence ?? 0;
  const missingReceipt =
    !!unconfirmed &&
    unconfirmed.turnId === latest &&
    finishSequence <= unconfirmed.sequence;
  const awaitingDecision =
    !!decision &&
    decision.turnId === latest &&
    finishSequence <= decision.sequence;
  useEffect(() => {
    const turn = localTurn.current;
    if (
      !turn ||
      turn.id !== latest ||
      !active?.finished ||
      missingReceipt ||
      unknown ||
      awaitingDecision ||
      deciding
    )
      return;
    if (proposal && active.presentation.task !== 'cancelled') return;
    if (turn.readAfterSave && turn.committed) setMode('R');
    settleLocalTurn();
  }, [
    active,
    awaitingDecision,
    deciding,
    latest,
    missingReceipt,
    proposal,
    unknown,
  ]);
  const unavailable =
    !connected ||
    busy ||
    deciding ||
    awaitingDecision ||
    !!proposal ||
    unknown ||
    missingReceipt;
  const sameSelection =
    task?.sourceField === sourceField &&
    sameReviewSelection(
      task?.context || task?.unscoped ? task.viewSelection : task?.selection,
      selection,
    );
  const readingMatches =
    !sourceReadOnly &&
    (!readingSelection ||
      sameReviewSelection(task?.selection, readingSelection));
  // Returning to a selection can restore its text, never an old write grant.
  const grantChanged =
    !!task &&
    (task.mode !== mode ||
      !sameSelection ||
      task.graphKey !== graphKey ||
      (task.mode === 'W' && !readingMatches));
  useLayoutEffect(() => {
    if (!task || task.revoked || !grantChanged || restoring.current === task)
      return;
    // Keep the task ID for verification and refusal, not for new approvals.
    const revoked = { ...task, revoked: true };
    taskRef.current = revoked;
    setTask(revoked);
    rememberTask(storage, revoked);
  }, [task, grantChanged, storage]);
  const grantCurrent = !!task && !grantChanged && !task.revoked;
  const continuation =
    grantCurrent &&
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
    task.graphKey === graphKey &&
    (!task.context?.review || !!continuation) &&
    (!viewedReview || viewedReview === task.reviewKey);
  const canContinue = bound && grantCurrent && !unknown && !missingReceipt;
  const isManualEml = request?.kind === 'eml' || request?.kind === 'repair';
  const approvalScopeCurrent =
    canContinue &&
    (!isManualEml || submittedEml.current?.turnId === latest) &&
    readingMatches;
  const approvalCurrent =
    !!proposal &&
    mayWrite &&
    approvalScopeCurrent &&
    !busy &&
    !deciding &&
    !awaitingDecision;
  const canRecover =
    !unavailable &&
    !!active?.finished &&
    !active.saved &&
    active.presentation.task !== 'cancelled' &&
    request?.id === latest &&
    request?.kind === 'prompt' &&
    task?.mode === mode;
  const factsStale =
    (blocker?.reason === 'facts' || !!active?.finished?.unresolved?.length) &&
    active?.finished?.base.revision !== revision;
  const submitted = submittedEml.current;
  const emlFactsOwner = submitted?.taskId === task?.id ? submitted : undefined;
  const emlNeedsFacts = bound && emlFactsOwner?.factsRevision === revision;
  function canPrecheckEml(program: string) {
    return !emlNeedsFacts || program.trim() !== emlFactsOwner?.program.trim();
  }
  const currentEml =
    engineering &&
    canContinue &&
    mode === 'W' &&
    emlFactsOwner &&
    emlFactsOwner.turnId === latest &&
    emlFactsOwner.program === emlEditor?.program
      ? emlFactsOwner
      : undefined;
  const emlPrechecked =
    currentEml?.intent === 'preview' &&
    active?.finished?.status === 'completed' &&
    !active.saved &&
    !blocker &&
    active.preview?.base.revision === revision;
  const repairIntent =
    blocker?.reason === 'invalid' && blocker.base.revision === revision
      ? currentEml?.intent
      : undefined;
  function canApplyEml(program: string) {
    return (
      !emlNeedsFacts &&
      (!emlEditor?.restored ||
        (emlPrechecked && currentEml.program === program))
    );
  }
  function submitPrecheckedEml() {
    if (!emlPrechecked || !active.preview?.diff.length) return;
    begin({ kind: 'eml', intent: 'apply', program: currentEml.program });
  }
  const recheck =
    factsStale ||
    proposalStale ||
    proposalExpired ||
    blocker?.reason === 'stale' ||
    blocker?.code === 'proposal.expired' ||
    blocker?.code === 'proposal.unavailable';
  const cannotRepeat =
    blocker?.code === 'context_overflow' ||
    blocker?.code === 'output_truncated' ||
    blocker?.code === 'no_new_evidence';
  const interrupted =
    !unverifiedWorkspace &&
    !cannotRepeat &&
    (blocker?.reason === 'failed' ||
      (!blocker && active?.finished?.status === 'failed'));
  const startup =
    !active?.finished && !hasOperationRef ? startFailure : undefined;
  const restoreRejected =
    startup?.kind === 'rejected' && request?.kind === 'prompt' && !unavailable;
  const recovery = restoreRejected
    ? 'restore'
    : !canRecover
      ? undefined
      : !recheck &&
          interrupted &&
          mode === 'R' &&
          canContinue &&
          blocker?.base.revision === revision &&
          (blocker.code === 'provider_error' ||
            blocker.code === 'read_failed' ||
            blocker.code === 'invalid_answer')
        ? 'read'
        : (recheck || interrupted) &&
            !task?.context &&
            !viewedReview &&
            !graphKey
          ? 'restore'
          : undefined;
  const validRecoveryDraft =
    recoveryDraft &&
    recoveryDraft.turnId === latest &&
    recoveryDraft.revision === revision &&
    recoveryDraft.mode === mode &&
    sameReviewSelection(recoveryDraft.selection, selection) &&
    recoveryDraft.sourceField === sourceField &&
    recoveryDraft.reviewKey === viewedReview &&
    recoveryDraft.graphKey === graphKey &&
    connected;
  const validSupplement =
    canContinue &&
    supplementDraft?.revision === revision &&
    supplementDraft.turnId === latest &&
    supplementDraft.mode === mode;
  const sentenceSupplement =
    validSupplement && task?.context?.sentenceDiscussion
      ? task.context
      : undefined;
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
    if (recoveryDraft && !validRecoveryDraft) setRecoveryDraft(undefined);
  }, [
    bound,
    revision,
    supplementDraft,
    validSupplement,
    recoveryDraft,
    validRecoveryDraft,
  ]);
  function supplement(text = '') {
    if (
      !bound ||
      unavailable ||
      !latest ||
      active?.finished?.base.revision !== revision
    )
      return;
    setRecoveryDraft(undefined);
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
    unscoped = false,
    readAfterSave = !engineering &&
      (requestedMode === 'W' || action.kind === 'undo'),
  ) {
    // Reading a field cannot authorize an ordinary edit or an EML submission.
    // A dedicated review command carries its own revision-bound target.
    if (
      (sourceReadOnly || (sourceField && !context?.review)) &&
      (requestedMode === 'W' || action.kind === 'undo')
    )
      return false;
    // Don't start an edit whose approval would already be out of scope.
    if (
      requestedMode === 'W' &&
      context?.review?.target.kind === 'gap' &&
      readingSelection &&
      !sameReviewSelection(context.selection, readingSelection)
    )
      return false;
    const recheckEml =
      action.kind === 'eml' &&
      (emlFactsOwner?.factsRevision !== undefined ||
        (emlEditor?.restored && !emlPrechecked));
    if (action.kind === 'eml') {
      if (requestedMode !== 'W') return false;
      if (action.intent === 'preview') {
        if (!canPrecheckEml(action.program)) return false;
      } else {
        if (!canApplyEml(action.program)) return false;
        if (emlPrechecked && currentEml.program === action.program)
          action = { ...action, expectedBase: active.preview?.base };
      }
    }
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
      resolving.current ||
      (supplementDraft && !validSupplement) ||
      (recoveryDraft && !validRecoveryDraft) ||
      (context?.sentenceDiscussion &&
        (requestedMode !== 'R' ||
          action.kind !== 'prompt' ||
          !action.business)) ||
      (action.kind === 'prompt' &&
        action.review &&
        (action.review.revision !== revision ||
          action.review !== context?.review))
    )
      return false;
    let eml: EmlDraft | undefined;
    if (action.kind === 'eml') eml = action;
    if (action.kind === 'repair') {
      if (
        !emlEditor ||
        !repairIntent ||
        repairIntent !== action.intent ||
        requestedMode !== 'W' ||
        emlNeedsFacts
      )
        return false;
      let repaired = emlEditor.program;
      for (const { find, replace } of action.edits) {
        const at = repaired.indexOf(find);
        if (!find || at < 0 || at !== repaired.lastIndexOf(find)) {
          setError('请填写在原工作稿中只出现一次的原文。');
          return false;
        }
        repaired =
          repaired.slice(0, at) + replace + repaired.slice(at + find.length);
        if (new TextEncoder().encode(repaired).length > 65536) {
          setError('修正后的工作稿超过 64 KiB，请缩短替换内容。');
          return false;
        }
      }
      eml = { program: repaired, intent: repairIntent };
      emlEditor.setProgram(repaired);
    }
    setSupplement(undefined);
    setRecoveryDraft(undefined);
    setUnconfirmed(undefined);
    setStartFailure(undefined);
    setDecision(undefined);
    discardBusinessEdit();
    const requestedSelection = context
      ? context.selection
      : unscoped
        ? undefined
        : selection;
    const nextContext = continuationScope(context);
    const reviewKey = reviewScopeKey(nextContext);
    const nextTask =
      undoOwner ??
      (task &&
      grantCurrent &&
      !startup &&
      !validRecoveryDraft &&
      !recheck &&
      !recheckEml &&
      !unverifiedWorkspace &&
      sameSelection &&
      task.mode === requestedMode &&
      !!task.unscoped === unscoped &&
      task.reviewKey === reviewKey &&
      (task.context?.sentenceDiscussion || context?.sentenceDiscussion
        ? task.context === context
        : true) &&
      sameReviewSelection(task.selection, requestedSelection) &&
      discardedReview !== task.id
        ? task
        : {
            id: crypto.randomUUID(),
            mode: requestedMode,
            selection: requestedSelection,
            viewSelection: selection,
            sourceField,
            unscoped,
            graphKey,
            context: nextContext,
            reviewKey,
          });
    starting.current = true;
    const turnId = crypto.randomUUID();
    // Only the user's own words can be proposed for a fresh write. A quoted
    // source is context, never an instruction, even on an editable step.
    if (
      !engineering &&
      requestedMode === 'R' &&
      action.kind === 'prompt' &&
      action.business &&
      !action.review &&
      !viewedReview &&
      !graphKey &&
      !sourceReadOnly &&
      !sourceField &&
      requestedSelection &&
      (!context ||
        (scope.sourceGraphBacked &&
          context.sentenceDiscussion &&
          context.originalText &&
          sameReviewSelection(requestedSelection, selection)))
    ) {
      businessInquiry.current = {
        taskId: nextTask.id,
        turnId,
        text: context?.originalText ?? action.text,
        selection: requestedSelection,
        revision,
        scopeKey: businessScopeKey,
      };
    }
    let onEmlCommitted: LocalTurn['onEmlCommitted'];
    if (eml) {
      const { program, intent } = eml;
      submittedEml.current = { taskId: nextTask.id, turnId, intent, program };
      const onCommitted = emlEditor?.onCommitted;
      if (intent === 'apply' && onCommitted)
        onEmlCommitted = () => onCommitted(program);
    } else {
      submittedEml.current = undefined;
    }
    const mayWrite =
      nextTask.mode === 'W' &&
      (action.kind === 'prompt' ||
        action.kind === 'undo' ||
        eml?.intent === 'apply');
    localTurn.current = {
      id: turnId,
      mode: nextTask.mode,
      mayWrite,
      onResult: context?.onResult,
      onSaved: context?.onSaved,
      onEmlCommitted,
      readAfterSave,
    };
    const request = {
      id: turnId,
      kind: action.kind,
      label: describe(action),
      originalText: context?.originalText,
      mayWrite,
      ...(action.kind === 'prompt' &&
        action.business === true && { business: true }),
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
      rememberTask(storage, nextTask);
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
      .catch((cause: unknown) => {
        if (
          taskRef.current?.id !== nextTask.id ||
          localTurn.current?.id !== turnId
        )
          return;
        const detail = cause instanceof Error ? cause.message : String(cause);
        // Only explicit runtime refusals prove the write never started.
        const rejected =
          /\b(?:READ_ONLY|MODELING_SCOPE_CHANGED|MODELING_CLIENT_LIMIT|MODELING_TASK_CANCELLED|MODELING_TASK_UNAVAILABLE|CLI_BUSY|FRAME_TOO_LARGE|PROPOSAL_PENDING|TURN_ID_REUSED|task\.busy|task\.closed|grant\.invalid|grant\.revoked)$/.test(
            detail,
          );
        failStart(detail, rejected);
      });
    return true;
  }
  const businessEdit =
    businessEditState &&
    !unavailable &&
    !unverifiedWorkspace &&
    businessEditState.scopeKey === businessScopeKey &&
    businessEditState.taskId === task?.id &&
    businessEditState.turnId === latest
      ? businessEditState
      : undefined;
  function confirmBusinessEdit(edit: BusinessEdit) {
    if (
      edit !== businessEdit ||
      edit !== businessEditRef.current ||
      !sameReviewSelection(edit.selection, selection)
    )
      return false;
    // begin invalidates the suggestion synchronously before sending one fresh W.
    return begin(
      { kind: 'prompt', text: edit.text, expectedBase: edit.base },
      'W',
    );
  }
  function recover() {
    if (
      !recovery ||
      !request ||
      !latest ||
      starting.current ||
      resolving.current
    )
      return;
    if (recovery === 'read') {
      const context = continuation ?? task?.context;
      begin(
        {
          kind: 'prompt',
          text: request.label,
          ...(request.business && { business: true }),
          ...(context?.review && { review: context.review }),
        },
        'R',
        context,
        task?.unscoped,
      );
      return;
    }
    setSupplement(undefined);
    setRecoveryDraft({
      id: crypto.randomUUID(),
      text: request.originalText ?? request.label,
      turnId: latest,
      revision,
      selection,
      sourceField,
      graphKey,
      reviewKey: viewedReview,
      mode,
    });
  }
  function reset() {
    if (unavailable || starting.current || resolving.current) return;
    discardBusinessEdit();
    taskRef.current = undefined;
    setTask(undefined);
    streamRef.current = { taskId: '', sequence: 0, events: [] };
    setStream(streamRef.current);
    setArchive([]);
    setSupplement(undefined);
    setRecoveryDraft(undefined);
    setRequests([]);
    setStartFailure(undefined);
    submittedEml.current = undefined;
    setError('');
    onSourceFilter();
    sessionStorage.removeItem(storage);
  }
  function cancel() {
    discardBusinessEdit();
    cancelledTurn.current = latest;
    clearDraft();
    if (task)
      void projects
        .request(handle, 'modeling.cancel', { taskId: task.id })
        .catch(() => setError('无法确认取消；正在保存的操作需要查证。'));
  }
  async function verify(block: NonNullable<typeof blocker>) {
    const ref = block.operationRef;
    if (
      !task ||
      !connected ||
      !ref ||
      busy ||
      resolving.current ||
      block.taskId !== task.id ||
      !active?.blockers.includes(block)
    )
      return;
    resolving.current = true;
    setDeciding(true);
    setError('');
    try {
      await projects.request(handle, 'modeling.verify', {
        taskId: task.id,
        ref,
      });
    } catch {
      setError('暂时无法查证原操作。没有重试写入。');
    } finally {
      resolving.current = false;
      setDeciding(false);
    }
  }
  async function decide(approved: boolean) {
    if (
      !proposal ||
      !task ||
      resolving.current ||
      !latest ||
      !connected ||
      busy ||
      awaitingDecision ||
      unknown ||
      missingReceipt ||
      (approved && !approvalCurrent)
    )
      return;
    if (approved && proposal.expires <= Date.now()) {
      setError('批准请求已过期，请重新核对模型。');
      return;
    }
    resolving.current = true;
    setDeciding(true);
    const anchor = { turnId: latest, sequence: streamRef.current.sequence };
    setDecision(anchor);
    try {
      const submitted = await projects.decideModeling(handle, task.id, {
        proposalRef: proposal.proposalRef,
        digest: proposal.digest,
        approved,
      });
      if (!submitted) setDecision(undefined);
    } catch (cause) {
      setDecision(undefined);
      const code = cause instanceof Error ? cause.message : '';
      if (
        code.endsWith('APPROVAL_EXPIRED') ||
        code.endsWith('proposal.unavailable')
      ) {
        setExpiredProposal(proposal.proposalRef.id);
      } else if (
        approved &&
        !proposal.facts &&
        latest &&
        code.includes('RESULT_UNKNOWN')
      ) {
        setUnconfirmed(anchor);
        void refreshTask.current?.(task.id);
      } else {
        setError('无法完成这次决定。请核对任务状态。');
      }
    } finally {
      resolving.current = false;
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
    deciding: deciding || awaitingDecision,
    unavailable,
    startFailure: startup,
    error: startup
      ? ''
      : missingReceipt && !hasOperationRef
        ? '暂时无法核实工作区状态。没有可查证的操作号。请重新打开项目，核对当前版本和原修改，不要直接重交。'
        : error,
    proposal: unknown || missingReceipt ? undefined : proposal,
    proposalExpired,
    proposalStale,
    approvalCurrent,
    canContinue,
    unknown: unknown || missingReceipt,
    begin,
    businessEdit,
    confirmBusinessEdit,
    discardBusinessEdit,
    recovery,
    recover,
    emlNeedsFacts,
    canPrecheckEml,
    emlRestored: !!emlEditor?.restored,
    emlPrechecked,
    repairIntent,
    canApplyEml,
    submitPrecheckedEml,
    recoveryDraft: validRecoveryDraft ? recoveryDraft : undefined,
    discardInputOffer,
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
    activity: active?.presentation.stage,
    supplement,
    supplementDraft: validSupplement ? supplementDraft : undefined,
    sentenceSupplement,
    approvalScopeCurrent,
    sameSelection,
    sourceReadOnly,
    continuation,
    dismissReview: () => setDiscardedReview(task?.id),
    action: request?.kind ?? (recoveredStart?.emlIntent ? 'eml' : undefined),
  };
}
export type ModelingConversationState = ReturnType<
  typeof useModelingConversation
>;
