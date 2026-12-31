import { expect, it } from 'vitest';
import { createDesktopFixture } from '@evidence/desktop-testing';
import {
  composedStory,
  createDesktopStoryFixture,
} from '@evidence/desktop-testing/story';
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
    beforeDocument: createDesktopFixture(),
    afterDocument: createDesktopFixture(),
    ...overrides,
  }) as TurnCheckpoint;

it('prefers a new composition, then its root, then a modified story', () => {
  const afterDocument = createDesktopStoryFixture();
  const root = afterDocument.stories[0]!;
  const checkout = composedStory('checkout', '完整采购', root);
  afterDocument.stories.push(checkout);
  expect(
    checkpointFlowId(
      checkpoint({
        changes: {
          ...checkpoint().changes,
          addedStoryIds: [root.id, checkout.id],
        },
        afterDocument,
      }),
    ),
  ).toBe(checkout.id);
  const independent = createDesktopStoryFixture();
  const story = independent.stories[0]!.id;
  expect(
    checkpointFlowId(
      checkpoint({
        afterDocument: independent,
        changes: { ...checkpoint().changes, addedStoryIds: [story] },
      }),
    ),
  ).toBe(story);
  expect(
    checkpointFlowId(
      checkpoint({
        afterDocument: independent,
        changes: { ...checkpoint().changes, modifiedStoryIds: [story] },
      }),
    ),
  ).toBe(story);
  expect(
    checkpointFlowId(
      checkpoint({
        afterDocument: independent,
        changes: { ...checkpoint().changes, modifiedStoryIds: ['removed'] },
      }),
    ),
  ).toBeUndefined();
});
