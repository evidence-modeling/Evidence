import { expect, it } from 'vitest';
import { buildRouteAddresses, type RouteAddress } from '@evidence/fulfillment';
import {
  createPaymentSource,
  issueScene,
  createProcurementModel,
} from '@evidence/model-core/testing';

import {
  applyStoryCatalog,
  authoredStories,
  storyExecutionIndex,
} from '@evidence/model-core';
import { migrateStoryPathParameters } from './storyPathParameters.js';

it('migrates only agreed, lossless captures when a draft step has several possible routes', () => {
  const model = createProcurementModel();
  const story = createPaymentSource();
  model.stories.push(story);
  const step = issueScene(story).steps[1]!;
  const request = buildRouteAddresses(model).find(
    (route) => route.purpose === 'request',
  )!;
  const route = (
    id: string,
    parameters: Record<string, string>,
  ): RouteAddress => ({
    ...request,
    id,
    parameterEntityRefs: parameters,
    path:
      '/' +
      Object.keys(parameters)
        .map((name) => `{${name}}`)
        .join('/'),
  });
  const capture = (field: string) => ({
    stepRef: story.scenes[0]!.steps[0]!.id,
    jsonpath: `$.${field}`,
  });
  const original = {
    contractId: capture('contract'),
    parentId: capture('parent'),
    ownerId: capture('owner'),
    userId: capture('handwritten'),
    partyId: capture('party'),
  };
  step.pathParameters = original;
  const [payment] = authoredStories(model);
  payment!.scenes[0]!.id = 'payment-details';
  applyStoryCatalog(model, [payment!]);
  const old = {
    contractId: 'contract',
    parentId: 'parent',
    ownerId: 'owner',
    partyId: 'party',
  };
  const next = { agreementId: 'contract', ownerId: 'parent', userId: 'owner' };
  migrateStoryPathParameters(
    model,
    [route('first', old), route('second', old)],
    [
      route('first', { ...next, buyerId: 'party' }),
      route('second', { ...next, sellerId: 'party' }),
    ],
  );
  const expected = {
    agreementId: original.contractId,
    parentId: original.parentId,
    ownerId: original.ownerId,
    userId: original.userId,
    partyId: original.partyId,
  };
  const scene = authoredStories(model)[0]!.scenes[0]!;
  expect(scene.id).toBe('payment-details');
  expect(scene.steps[1]).toMatchObject({ pathParameters: expected });
  expect(
    storyExecutionIndex(model).issueStories[0]!.steps[1]!.pathParameters,
  ).toEqual(expected);
});
