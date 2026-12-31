import {
  createProcurementModel,
  createPaymentStory,
} from '@evidence/model-core/testing';
import {
  analyzeStoryDeleteImpact,
  deleteStoryWithCascadeMutator,
} from './storyCascadeGc.js';
import {
  assertValidDomainModel,
  upsertStoryComposition,
} from '@evidence/model-core';

it('previews dependent reads without mutating and requires consent for authored dependencies', () => {
  const model = createProcurementModel();
  const story = createPaymentStory();
  model.stories.push(story);
  model.readStories.push({
    id: 'read.payment',
    type: 'read_story',
    origin: 'authored',
    title: '付款记录',
    primaryContextRef: story.primaryContextRef,
    prerequisites: [{ storyId: story.id }],
    steps: [
      {
        id: 'read',
        sequence: 1,
        actorRef: story.steps[0]!.actorRef,
        targetEntityRef: story.steps[1]!.workObjectRef,
        readKind: 'canonical_detail',
      },
    ],
  });
  const before = structuredClone(model);
  const impact = analyzeStoryDeleteImpact(model, story.id);
  expect(impact.hardBlockers).toContain('read.payment');
  expect(impact.validationError).toBeUndefined();
  expect(impact.autoRecycle).toContain('rule.payment-completed');
  expect(() => deleteStoryWithCascadeMutator(model, story.id)).toThrow();
  expect(model).toEqual(before);
  deleteStoryWithCascadeMutator(model, story.id, { cascade: true });
  expect(model.readStories).toEqual([]);
  expect(model.entities.some((e) => e.id === story.primaryContextRef)).toBe(
    false,
  );
  assertValidDomainModel(model);
});

it('rebinds a generated assembly when only its alternative provider is recycled', () => {
  const model = createProcurementModel();
  const payment = createPaymentStory();
  const alternate = { ...payment, id: 'alternate' };
  model.stories.push(payment, alternate, {
    ...payment,
    id: 'consumer',
    prerequisites: [{ storyId: payment.id, alias: 'first' }],
  });
  upsertStoryComposition(model, {
    type: 'journey',
    id: 'replay',
    title: '重演',
    rootStoryId: 'consumer',
    roleBindings: [],
    prerequisiteBindings: [
      { targetRef: 'first', providerStoryId: alternate.id },
    ],
  });
  const impact = analyzeStoryDeleteImpact(model, alternate.id);
  expect(impact.rebind).toEqual(['replay']);
  expect(impact.validationError).toBeUndefined();
  deleteStoryWithCascadeMutator(model, alternate.id);
  expect(model.businessStories).toMatchObject([
    {
      id: 'replay',
      assembly: {
        rootStoryRef: 'consumer',
        status: 'NEEDS_REBIND',
        prerequisiteBindings: [],
      },
    },
  ]);
  assertValidDomainModel(model);
});

it('retains shared requests and requires consent for a dependent query regardless of origin', () => {
  const model = createProcurementModel();
  const story = createPaymentStory();
  model.stories.push(story, {
    ...story,
    id: 'open',
    steps: story.steps.slice(0, 2),
  });
  model.readStories.push({
    id: 'read.payment',
    type: 'read_story',
    origin: 'ai_derived',
    title: '付款记录',
    primaryContextRef: story.primaryContextRef,
    prerequisites: [{ storyId: story.id }],
    steps: [
      {
        id: 'read',
        sequence: 1,
        actorRef: story.steps[0]!.actorRef,
        targetEntityRef: story.steps[2]!.workObjectRef,
        readKind: 'canonical_detail',
      },
    ],
  });
  expect(analyzeStoryDeleteImpact(model, story.id).hardBlockers).toContain(
    'read.payment',
  );
  expect(() => deleteStoryWithCascadeMutator(model, story.id)).toThrow();
  deleteStoryWithCascadeMutator(model, story.id, { cascade: true });
  expect(model.readStories).toEqual([]);
  expect(
    model.entities.some((e) => e.id === story.steps[1]!.workObjectRef),
  ).toBe(true);
  expect(model.rules.map((r) => r.id)).not.toContain('rule.payment-completed');
  assertValidDomainModel(model);
});
