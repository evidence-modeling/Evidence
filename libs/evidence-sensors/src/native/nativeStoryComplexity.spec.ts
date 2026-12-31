import {
  createPaymentSource,
  issueScene,
  createProcurementModel,
} from '@evidence/model-core/testing';
import { expect, it } from 'vitest';
import { runNativeStoryComplexity } from './nativeStoryComplexity.js';

it('reports repeated segments without imposing a length limit', () => {
  const model = createProcurementModel();
  const story = createPaymentSource();
  const scene = issueScene(story);
  scene.steps = Array.from({ length: 15 }, (_, index) => ({
    ...scene.steps[index % scene.steps.length]!,
    id: `step-${index + 1}`,
    sequence: index + 1,
    basedOn: [],
  }));
  model.stories = [
    story,
    {
      ...createPaymentSource(),
      id: 'downstream',
      prerequisites: [{ storyId: story.id }],
    },
  ];
  expect(
    runNativeStoryComplexity(model).map(({ code, issueId }) => [code, issueId]),
  ).toEqual([
    [
      'STORY_REPEATED_SEGMENT',
      `audit_story_complexity:STORY_REPEATED_SEGMENT:${story.id}`,
    ],
  ]);
});

it('distinguishes replayed prefix steps from a branch that starts at its trigger', () => {
  const model = createProcurementModel();
  const story = createPaymentSource();
  const scene = issueScene(story);
  const [sign, request, confirmation] = scene.steps;
  model.stories = [
    story,
    {
      ...story,
      id: 'late',
      kind: 'breach_branch',
      forkedFrom: { storyId: story.id, stepId: request!.id },
      scenes: [{ ...scene, steps: [confirmation!] }],
    },
  ];
  expect(runNativeStoryComplexity(model)).toEqual([]);
  issueScene(model.stories[1]!).steps = [sign!, request!, confirmation!];
  expect(runNativeStoryComplexity(model)).toMatchObject([
    { code: 'STORY_BRANCH_REPLAYS_PREFIX', severity: 'warn' },
  ]);
});
