import { expect, it } from 'vitest';
import type { ModelingWorkbenchSnapshot } from '@evidence/protocol/modeling';
import {
  receiveModelingEvent,
  restoreModelingEvents,
} from './modelingEventStream';

const base = { revision: 0, digest: 'a'.repeat(64) };
const event = (
  sequence: number,
  kind: 'task.started' | 'task.finished',
): ModelingWorkbenchSnapshot['events'][number] =>
  kind === 'task.started'
    ? {
        version: 1,
        taskId: 'task-1',
        turnId: 'turn-1',
        sequence,
        base,
        kind,
        mode: 'W',
      }
    : {
        version: 1,
        taskId: 'task-1',
        turnId: 'turn-1',
        sequence,
        base,
        kind,
        status: 'completed',
        saved: false,
        verified: false,
      };

it.each(['cancelled', 'blocked', 'failed', 'completed'] as const)(
  'clears and rejects late drafts after %s',
  (status) => {
    const started = event(1, 'task.started');
    const state = { taskId: 'task-1', sequence: 1, events: [started] };
    const draft = {
      ...started,
      kind: 'assistant.draft' as const,
      update: 5,
      text: '未核验',
    };
    const active = receiveModelingEvent(state, draft).state;
    expect(active.draft?.text).toBe('未核验');
    expect(active.events).toBe(state.events);
    expect(receiveModelingEvent(active, { ...draft, update: 2 }).state).toBe(
      active,
    );
    expect(
      receiveModelingEvent(active, { ...draft, turnId: 'other', update: 6 })
        .state,
    ).toBe(active);
    const restored = restoreModelingEvents(state, {
      ...state,
      active: true,
      revision: 0,
      draft,
    });
    expect(restored.draft).toEqual(draft);
    expect(
      restoreModelingEvents(state, {
        ...state,
        active: true,
        revision: 1,
        draft,
      }).draft,
    ).toBeUndefined();
    const finished = event(2, 'task.finished');
    if (finished.kind !== 'task.finished')
      throw Error('missing terminal event');
    const done = receiveModelingEvent(restored, { ...finished, status }).state;
    expect(done.draft).toBeUndefined();
    expect(
      receiveModelingEvent(done, { ...draft, update: 6, sequence: 2 }).state
        .draft,
    ).toBeUndefined();
  },
);

it('reports a sequence gap without mutating the stream', () => {
  const state = {
    taskId: 'task-1',
    sequence: 1,
    events: [event(1, 'task.started')],
  };
  const result = receiveModelingEvent(state, event(3, 'task.finished'));
  expect(result.gap).toBe(true);
  expect(result.state).toBe(state);
  expect(receiveModelingEvent(state, event(2, 'task.finished')).gap).toBe(
    false,
  );
});

it('restores a contiguous snapshot and rejects foreign or older snapshots', () => {
  const state = {
    taskId: 'task-1',
    sequence: 1,
    events: [event(1, 'task.started')],
  };
  const snapshot: ModelingWorkbenchSnapshot = {
    taskId: 'task-1',
    sequence: 2,
    revision: 0,
    active: false,
    events: [event(1, 'task.started'), event(2, 'task.finished')],
  };
  expect(restoreModelingEvents(state, snapshot)).toMatchObject({
    taskId: 'task-1',
    sequence: 2,
  });
  expect(
    restoreModelingEvents(state, {
      ...snapshot,
      taskId: 'task-2',
    }),
  ).toBe(state);
  expect(
    restoreModelingEvents(state, {
      ...snapshot,
      sequence: 0,
      events: [],
    }),
  ).toBe(state);
});
