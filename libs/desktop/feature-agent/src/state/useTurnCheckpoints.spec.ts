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
      createdIds: [],
      assumptionDelta: [],
    },
    beforeDocument: { stories: [] },
    afterDocument: { stories: [] },
    ...overrides,
  }) as TurnCheckpoint;

it('prefers a new journey, then its story, then a modified story', () => {
  expect(
    checkpointFlowId(
      checkpoint({
        changes: {
          ...checkpoint().changes,
          addedStoryIds: ['story', 'journey'],
        },
        afterDocument: {
          stories: [],
          businessStories: [
            { id: 'journey', assembly: { rootStoryRef: 'story' } },
          ],
        } as TurnCheckpoint['afterDocument'],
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
