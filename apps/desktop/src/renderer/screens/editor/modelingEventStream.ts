import {
  sameModelingBase,
  type ModelingWorkbenchEvent,
  type ModelingWorkbenchDraft,
  type ModelingWorkbenchSnapshot,
} from '@evidence/protocol/modeling';

export interface ModelingEventStream {
  taskId: string;
  sequence: number;
  events: ModelingWorkbenchSnapshot['events'];
  draft?: ModelingWorkbenchDraft;
}

function belongsToTurn(
  state: ModelingEventStream,
  draft: ModelingWorkbenchDraft,
) {
  const last = state.events.at(-1);
  return (
    draft.taskId === state.taskId &&
    last &&
    last.turnId === draft.turnId &&
    last.kind !== 'task.finished' &&
    last.kind !== 'task.blocked' &&
    sameModelingBase(last.base, draft.base)
  );
}

export function receiveModelingEvent(
  state: ModelingEventStream,
  event: ModelingWorkbenchEvent,
): { state: ModelingEventStream; gap: boolean } {
  if (state.taskId !== event.taskId) return { state, gap: false };
  if (event.kind === 'assistant.draft') {
    if (event.sequence > state.sequence) return { state, gap: true };
    if (
      event.sequence !== state.sequence ||
      !belongsToTurn(state, event) ||
      event.update <= (state.draft?.update ?? 0)
    )
      return { state, gap: false };
    return { state: { ...state, draft: event }, gap: false };
  }
  if (event.sequence <= state.sequence) return { state, gap: false };
  if (event.sequence !== state.sequence + 1) return { state, gap: true };
  const next: ModelingEventStream = {
    taskId: state.taskId,
    sequence: event.sequence,
    events: [...state.events.slice(-95), event],
  };
  if (
    state.draft &&
    event.kind !== 'model.committed' &&
    belongsToTurn(next, state.draft)
  )
    next.draft = state.draft;
  return { state: next, gap: false };
}

export function restoreModelingEvents(
  state: ModelingEventStream,
  snapshot: ModelingWorkbenchSnapshot,
): ModelingEventStream {
  if (
    state.taskId !== snapshot.taskId ||
    snapshot.sequence < state.sequence ||
    snapshot.events.some(
      (event, index, events) =>
        event.taskId !== state.taskId ||
        event.sequence !== snapshot.sequence - events.length + index + 1,
    )
  )
    return state;
  const next: ModelingEventStream = {
    taskId: snapshot.taskId,
    sequence: snapshot.sequence,
    events: snapshot.events,
  };
  if (snapshot.active) {
    const draft =
      state.sequence === snapshot.sequence &&
      state.draft &&
      state.draft.update > (snapshot.draft?.update ?? 0)
        ? state.draft
        : snapshot.draft;
    if (
      draft &&
      draft.sequence <= next.sequence &&
      draft.base.revision === snapshot.revision &&
      belongsToTurn(next, draft)
    )
      next.draft = draft;
  }
  return next;
}
