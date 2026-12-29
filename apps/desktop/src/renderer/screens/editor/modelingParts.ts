import type { ThreadMessageLike } from '@evidence/desktop-ui-chat';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import {
  blockedOperation,
  modelingReceipts,
  operationAtBase,
  operationKey,
  type ModelingReceipt,
} from './modelingReceipts';
import type { ModelingTurn } from './useModelingConversation';

export const modelingDataNames = [
  'activity',
  'progress',
  'draft',
  'save',
  'precheck',
  'replay',
  'sources',
  'approval',
  'questions',
  'recovery',
  'outcome',
  'edit-draft',
] as const;
type DataName = (typeof modelingDataNames)[number];
type Part = Exclude<ThreadMessageLike['content'], string>[number];
type Activity = ModelingTurn['activities'][number];
type TaskResult =
  | 'running'
  | 'waiting'
  | 'completed'
  | 'interrupted'
  | 'cancelled'
  | 'idle';
type WriteResult = 'saved' | 'pending' | 'unknown' | 'denied' | 'cancelled';
type CheckResult = 'passed' | 'repaired';
export type ModelingActivityResult = {
  write?: WriteResult;
  check?: CheckResult;
};
interface ModelingPresentation {
  task: TaskResult;
  stage?: string;
  process: 'modeling' | 'review';
  activityResults: ReadonlyMap<string, ModelingActivityResult>;
}
export interface ProjectedModelingTurn extends ModelingTurn {
  presentation: ModelingPresentation;
  running: boolean;
  history: Activity[];
  calls: ReadonlyMap<string, Activity>;
  receipts: ModelingReceipt[];
  content: Part[];
  saved: boolean;
}

function activeStage(activity: Activity) {
  if (activity.phase !== 'tool') return activity.label;
  switch (activity.toolName) {
    case 'get_state':
      return '了解当前模型';
    case 'read_guide':
      return '核对建模要求';
    case 'execute':
      if (activity.view === 'repair') return '完善业务流程';
      if (activity.view === 'preview') return '检查模型变更';
      return '建立业务模型';
    case 'rehearse':
      return activity.view === 'what_if' ? '推演业务假设' : '回放业务流程';
    case 'inspect':
      if (activity.view === 'sources') return '核对原件字段';
      if (activity.category === 'delivery') return '核对交付依据';
      if (activity.view === 'operation') return '查证原操作';
      return '核对业务流程';
    default:
      return activity.label;
  }
}

function modelingPresentation(
  turn: ModelingTurn,
  events: readonly ModelingWorkbenchEvent[],
  receipts: ModelingReceipt[],
  running: boolean,
): ModelingPresentation {
  const { activities, blockers, decisions, finished } = turn;
  const cancelled = events.some(
    (event) => event.kind === 'task.finished' && event.status === 'cancelled',
  );
  let task: TaskResult;
  if (cancelled) task = 'cancelled';
  else if (finished?.status === 'failed') task = 'interrupted';
  else if (
    finished?.unresolved?.length ||
    blockers.some(
      (block) =>
        block.proposal ||
        block.operationRef ||
        block.reason === 'facts' ||
        block.reason === 'unknown',
    )
  )
    task = 'waiting';
  else if (running) task = 'running';
  else if (blockers.length || finished?.status === 'blocked')
    task = 'interrupted';
  else if (finished?.status === 'completed') task = 'completed';
  else task = 'idle';

  const writes = new Map<string, WriteResult>();
  const checked = new Set<string>();
  for (const receipt of receipts) {
    if (receipt.kind === 'save') {
      const { commit, preview, operationId } = receipt;
      writes.set(operationAtBase(commit, operationId), 'saved');
      if (preview) {
        const key = operationAtBase(preview, operationId);
        writes.set(key, 'saved');
        checked.add(key);
      }
    } else if (receipt.kind === 'precheck') {
      const key = operationAtBase(receipt.preview, receipt.operationId);
      writes.set(key, receipt.unknown ? 'unknown' : 'pending');
      checked.add(key);
    }
  }
  for (const block of decisions.pending) {
    const id = blockedOperation(block);
    if (!id) continue;
    const key = operationAtBase(block, id);
    if (block.reason === 'approval') writes.set(key, 'pending');
    else if (block.reason === 'denied') writes.set(key, 'denied');
    else if (block.reason === 'unknown') writes.set(key, 'unknown');
  }
  for (const key of decisions.published) writes.set(key, 'saved');
  for (const key of decisions.cancelled)
    if (writes.get(key) !== 'saved' && writes.get(key) !== 'unknown')
      writes.set(key, 'cancelled');

  const activityResults = new Map<string, ModelingActivityResult>();
  let current: Activity | undefined;
  let system: Activity | undefined;
  let lastBusiness: Activity | undefined;
  let modeling = writes.size > 0;
  for (const activity of activities) {
    if (activity.category === 'write' || activity.toolName === 'execute')
      modeling = true;
    if (
      activity.toolName === 'get_state' ||
      activity.toolName === 'read_guide'
    ) {
      if (activity.status === 'started') system = activity;
    } else {
      if (activity.status === 'started') current = activity;
      if (!lastBusiness || activity.sequence > lastBusiness.sequence)
        lastBusiness = activity;
    }
    const id = activity.operationId;
    if (!id) continue;
    const key = operationAtBase(activity, id);
    const write = writes.get(key);
    const check =
      activity.outcome === 'invalid' && decisions.repaired.has(key)
        ? 'repaired'
        : checked.has(key)
          ? 'passed'
          : undefined;
    if (write || check)
      activityResults.set(activity.activityId, { write, check });
  }
  let stage: string | undefined;
  if (task === 'running') {
    const live = current ?? system;
    if (live) stage = activeStage(live);
    else if (lastBusiness?.toolName === 'execute') {
      if (lastBusiness.outcome === 'invalid') stage = '完善业务流程';
      else if (lastBusiness.outcome === 'previewed') stage = '检查模型变更';
    } else if (events.at(-1)?.kind === 'task.started') stage = '了解当前模型';
  }
  return {
    task,
    stage: stage && `正在${stage}…`,
    process: modeling ? 'modeling' : 'review',
    activityResults,
  };
}

// The external store receives only render keys. Domain objects and callbacks stay
// with the turn, including the provisional draft and the native approval action.
export function projectModelingTurn(
  turn: ModelingTurn,
  events: readonly ModelingWorkbenchEvent[],
  running: boolean,
  hasDraft: boolean,
  editable: boolean,
): ProjectedModelingTurn {
  const { activities, answer, finished, blocked, blockers, previews } = turn;
  const content: Part[] = [];
  const append = (name: DataName, data = 0, id: string = name) => {
    content.push({ type: `data-${name}`, id, data });
  };
  const receipts = modelingReceipts(turn);
  const presentation = modelingPresentation(turn, events, receipts, running);
  if (presentation.stage) append('progress');

  const calls = new Map<string, Activity>();
  activities.forEach((activity, index) => {
    const { activityId, callId, toolName, status, outcome } = activity;
    if (callId && toolName) {
      calls.set(activityId, activity);
      content.push({
        type: 'tool-call',
        toolCallId: activityId,
        toolName,
        args: {},
        ...(status !== 'started' && {
          result: outcome ?? status,
          isError: status === 'failed',
        }),
      });
    } else append('activity', index, activityId);
  });
  if (presentation.task === 'running' && hasDraft && !answer) append('draft');
  if (answer) content.push({ type: 'text', text: answer });

  // Reuse the preview or approval slot when a publication replaces it.
  const slots = new Map<string, number>();
  const baseSlots = new Map<string, number>();
  for (const event of events) {
    const operation =
      event.kind === 'task.blocked'
        ? blockedOperation(event)
        : event.kind === 'draft.checked' || event.kind === 'model.committed'
          ? event.operationId
          : undefined;
    if (!operation) continue;
    const key = operationKey(event.taskId, operation);
    const atBase = operationAtBase(event, operation);
    if (!slots.has(key)) slots.set(key, event.sequence);
    if (!baseSlots.has(atBase)) baseSlots.set(atBase, event.sequence);
  }
  const decisions = new Set<number>();
  const anchor = (sequence: number) => `result:${sequence}`;
  blockers.forEach((block) => {
    const operation = blockedOperation(block);
    if (operation) {
      const slot = baseSlots.get(operationAtBase(block, operation));
      if (slot !== undefined) decisions.add(slot);
    }
  });
  receipts.forEach((receipt, index) => {
    if (receipt.kind === 'sources') return;
    let slot = receipt.sequence;
    if (receipt.kind === 'save') {
      const { commit, preview, operationId } = receipt;
      const original = preview
        ? baseSlots.get(operationAtBase(preview, operationId))
        : slots.get(operationKey(commit.taskId, operationId));
      if (original !== undefined && !decisions.has(original)) slot = original;
    } else if (receipt.kind === 'precheck') {
      if (running && !receipt.unknown) return;
      slot =
        baseSlots.get(operationAtBase(receipt.preview, receipt.operationId)) ??
        slot;
      if (decisions.has(slot)) {
        append('precheck', index, `diff:${receipt.sequence}`);
        return;
      }
    }
    append(receipt.kind, index, anchor(slot));
  });
  const saved =
    receipts.some((receipt) => receipt.kind === 'save') ||
    events.some((event) => event.kind === 'task.finished' && event.saved);
  blockers.forEach((block, index) => {
    const kind = block.proposal
      ? 'approval'
      : block.reason === 'facts'
        ? 'questions'
        : 'recovery';
    const operation = blockedOperation(block);
    const slot = operation && baseSlots.get(operationAtBase(block, operation));
    append(kind, index, anchor(slot || block.sequence));
  });
  if (
    (finished?.status === 'completed' ||
      (finished?.status === 'failed' && blocked?.code === 'invalid_answer')) &&
    (finished.unresolved?.length || finished.candidates?.length) &&
    !blockers.some((block) => block.reason === 'facts')
  )
    append('questions', blockers.length);
  if (
    presentation.task === 'cancelled' ||
    (presentation.task === 'interrupted' && (!blocked || saved))
  )
    append('outcome');
  if (
    editable &&
    !saved &&
    !blocked?.proposal &&
    !blockers.some(
      (block) => block.operationRef || block.reason === 'unknown',
    ) &&
    (previews.length || blocked)
  )
    append('edit-draft');
  const bibliography = receipts.at(-1);
  if (bibliography?.kind === 'sources')
    append('sources', receipts.length - 1, `sources:${bibliography.sequence}`);
  return {
    ...turn,
    presentation,
    running,
    history: activities,
    calls,
    receipts,
    content,
    saved,
  };
}

/** Never infer a field from repeated values in prose. A compacted snapshot may
 * no longer include all the sources that the original answer used. */
export function annotatedAnswer(turn: ModelingTurn | undefined, text: string) {
  const marks = turn?.response?.citationMarks;
  if (!turn || !marks?.length || text !== turn.answer) return text;
  const visible = new Set(turn.sources.map((row) => row.citation));
  let start = 0;
  let result = '';
  for (const { end, sources } of marks) {
    if (
      end <= start ||
      end > text.length ||
      !sources.every((n) => visible.has(n))
    )
      continue;
    result +=
      text.slice(start, end) + sources.map((n) => `\\[${n}\\]`).join('');
    start = end;
  }
  return result + text.slice(start);
}
