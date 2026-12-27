import type {
  ModelingWorkbenchEvent,
  ModelingWorkbenchSnapshot,
} from '@evidence/protocol/modeling';

export interface ModelingEventStream {
  taskId: string;
  sequence: number;
  events: ModelingWorkbenchEvent[];
}

export function receiveModelingEvent(
  state: ModelingEventStream,
  event: ModelingWorkbenchEvent,
) {
  if (state.taskId !== event.taskId || event.sequence <= state.sequence)
    return { state, gap: false };
  if (event.sequence !== state.sequence + 1) return { state, gap: true };
  return {
    state: {
      taskId: state.taskId,
      sequence: event.sequence,
      events: [...state.events.slice(-95), event],
    },
    gap: false,
  };
}

export function restoreModelingEvents(
  state: ModelingEventStream,
  snapshot: ModelingWorkbenchSnapshot,
) {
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
  return {
    taskId: snapshot.taskId,
    sequence: snapshot.sequence,
    events: snapshot.events,
  };
}
