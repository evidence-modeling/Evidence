import { expect, it } from 'vitest';
import type { TurnCheckpoint } from '@evidence/model-session/view';
import { checkpointFlowId } from './useTurnCheckpoints';

const checkpoint = (overrides: Partial<TurnCheckpoint> = {}): TurnCheckpoint =>
  ({
    turnId: 'turn',
    summary: 'change',
    changes: {
      affectedIds: [],
      addedStoryIds: [],
      modifiedStoryIds: [],
      addedJourneyIds: [],
      modifiedJourneyIds: [],
      createdIds: [],
      assumptionDelta: [],
    },
    beforeDocument: { stories: [], journeys: [] },
    afterDocument: { stories: [], journeys: [] },
    ...overrides,
  }) as TurnCheckpoint;

it('prefers a new journey, then its story, then a modified story', () => {
  expect(
    checkpointFlowId(
      checkpoint({
        changes: {
          ...checkpoint().changes,
          addedJourneyIds: ['journey'],
          addedStoryIds: ['story'],
        },
      }),
    ),
  ).toBe('journey');
  expect(
    checkpointFlowId(
      checkpoint({
        changes: { ...checkpoint().changes, addedStoryIds: ['story'] },
      }),
    ),
  ).toBe('story');
  expect(
    checkpointFlowId(
      checkpoint({
        changes: { ...checkpoint().changes, modifiedStoryIds: ['story'] },
      }),
    ),
  ).toBe('story');
});
