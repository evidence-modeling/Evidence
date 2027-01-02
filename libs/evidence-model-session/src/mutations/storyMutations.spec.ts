import { expect, it } from 'vitest';
import {
  createPaymentSource,
  evidenceScene,
  createProcurementModel,
} from '@evidence/model-core/testing';
import {
  authoredStories,
  resolveStoryFixtures,
  resolveStorySteps,
  storyStepRole,
} from '@evidence/model-core';

import { createStory, forkStory, requireStory } from './storyMutations.js';

it('forks a breach story with inherited fixtures and a shared causal prefix', () => {
  const model = createProcurementModel();
  const primary = createPaymentSource();
  const product = model.entities.find(({ key }) => key === 'thing.product')!;
  createStory(model, {
    ...primary,
    fixtures: [{ id: 'product', objectRef: product.id, values: {} }],
  });
  const confirmation = evidenceScene(primary).steps[2]!;
  forkStory(model, {
    id: 'rejection',
    title: '拒绝确认',
    inputs: {},
    contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
    forkedFrom: { storyId: primary.id, stepId: 'request' },
    scenes: [
      {
        id: 'main',
        title: '拒绝确认',
        steps: [{ ...confirmation, basedOn: ['payment#request'] }],
      },
    ],
  });

  expect(
    authoredStories(model).find((s) => s.id === 'rejection'),
  ).toMatchObject({
    forkedFrom: { storyId: primary.id, stepId: 'request' },
    kind: 'breach_branch',
  });
  const { kind } = requireStory(model, 'rejection');
  expect(kind).toBe('breach_branch');
  expect(resolveStoryFixtures(model, 'rejection')).toMatchObject([
    { ref: 'payment#product', origin: 'fork_prefix' },
  ]);
  const steps = resolveStorySteps(model, 'rejection');
  expect(steps.map(({ ref }) => ref)).toEqual([
    'payment#sign',
    'payment#request',
    'rejection#confirm',
  ]);
  expect(steps.map((step) => storyStepRole(kind!, step))).toEqual([
    'shared',
    'shared',
    'breach',
  ]);
});
