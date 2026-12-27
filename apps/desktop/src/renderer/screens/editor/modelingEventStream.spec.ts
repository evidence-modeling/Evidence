import { expect, it } from 'vitest';
import type {
  ModelingWorkbenchEvent,
  ModelingWorkbenchSnapshot,
} from '@evidence/protocol/modeling';
import {
  receiveModelingEvent,
  restoreModelingEvents,
} from './modelingEventStream';

const base = { revision: 0, digest: 'a'.repeat(64) };
const event = (
  sequence: number,
  kind: 'task.started' | 'task.finished',
): ModelingWorkbenchEvent =>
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
