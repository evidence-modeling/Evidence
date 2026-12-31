import { expect, it } from 'vitest';
import { createDesktopFixture } from '@evidence/desktop-testing';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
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

it('prefers a new journey, then its story, then a modified story', () => {
  const afterDocument = createDesktopStoryFixture();
  const root = afterDocument.stories[0]!;
  afterDocument.stories.push({
    type: 'story',
    id: 'journey',
    title: '完整采购',
    inputs: {},
    composition: { rootStoryRef: root.id },
    scenes: [
      {
        id: 'main',
        title: root.title,
        steps: [
          { kind: 'reference', id: 'root', storyRef: root.id, bindings: {} },
        ],
      },
    ],
  });
  expect(
    checkpointFlowId(
      checkpoint({
        changes: {
          ...checkpoint().changes,
          addedStoryIds: [root.id, 'journey'],
        },
        afterDocument,
      }),
    ),
  ).toBe('journey');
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
