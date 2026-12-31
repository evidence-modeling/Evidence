import {
  createProcurementModel,
  createPaymentStory,
  createPaymentSource,
  storyExecutionIndex,
} from '@evidence/model-core/testing';
import {
  analyzeStoryDeleteImpact,
  deleteStoryWithCascadeMutator,
} from './storyCascadeGc.js';
import {
  applyStoryCatalog,
  assertValidDomainModel,
  migrateExecutionStories,
  authoredStories,
  upsertStoryComposition,
} from '@evidence/model-core';

it('recycles only the evidence owned by local inline operations, not by called stories', () => {
  const model = createProcurementModel();
  const payment = createPaymentSource();
  const [sign, request, confirmation] = payment.scenes[0]!.steps;
  if (confirmation?.kind !== 'operation' || !('basedOn' in confirmation))
    throw Error('Expected confirmation operation');
  const original = {
    ...payment,
    scenes: [{ ...payment.scenes[0]!, steps: [sign!, request!] }],
  };
  model.stories.push(original, {
    type: 'story',
    id: 'settlement',
    title: '结清',
    inputs: {},
    scenes: [
      {
        id: 'pay',
        title: '付款',
        steps: [
          { kind: 'reference', storyRef: payment.id, id: 'open', bindings: {} },
          { ...confirmation, basedOn: ['open#request'] },
        ],
      },
    ],
  });
  assertValidDomainModel(model);
  const impact = analyzeStoryDeleteImpact(model, 'settlement');
  expect(impact.removedIds).toEqual(['settlement']);
  expect(impact.entityIds).toContain(confirmation.objectRef);
  expect(impact.validationError).toBeUndefined();
  deleteStoryWithCascadeMutator(model, 'settlement', { cascade: true });
  expect(model.stories).toEqual([original]);
  expect(
    model.entities.some((entity) => entity.id === confirmation.objectRef),
  ).toBe(false);
  assertValidDomainModel(model);
});

it('previews dependent reads without mutating and requires consent for authored dependencies', () => {
  const model = createProcurementModel();
  const story = createPaymentStory();
  model.stories = migrateExecutionStories(model, {
    stories: [story],
    readStories: [
      {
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
      },
    ],
  });
  upsertStoryComposition(model, {
    type: 'journey',
    id: 'payment-replay',
    title: '重演付款',
    rootStoryId: story.id,
    roleBindings: [],
    prerequisiteBindings: [],
  });
  const before = structuredClone(model);
  const impact = analyzeStoryDeleteImpact(model, story.id);
  expect(impact.hardBlockers).toContain('read.payment');
  expect(impact.removedIds).toContain('payment-replay');
  expect(impact.validationError).toBeUndefined();
  expect(impact.autoRecycle).toContain('rule.payment-completed');
  expect(() => deleteStoryWithCascadeMutator(model, story.id)).toThrow();
  expect(model).toEqual(before);
  deleteStoryWithCascadeMutator(model, story.id, { cascade: true });
  expect(storyExecutionIndex(model).readStories).toEqual([]);
  expect(authoredStories(model)).toEqual([]);
  expect(model.entities.some((e) => e.id === story.primaryContextRef)).toBe(
    false,
  );
  assertValidDomainModel(model);
});

it('rebinds a generated assembly when only its alternative provider is recycled', () => {
  const model = createProcurementModel();
  const payment = createPaymentStory();
  const alternate = { ...payment, id: 'alternate' };
  model.stories = migrateExecutionStories(model, {
    stories: [
      payment,
      alternate,
      {
        ...payment,
        id: 'consumer',
        prerequisites: [{ storyId: payment.id, alias: alternate.id }],
        steps: [{ ...payment.steps[2]!, basedOn: [`${alternate.id}#request`] }],
      },
    ],
  });
  upsertStoryComposition(model, {
    type: 'journey',
    id: 'replay',
    title: '重演',
    rootStoryId: 'consumer',
    roleBindings: [],
    prerequisiteBindings: [
      { targetRef: alternate.id, providerStoryId: alternate.id },
    ],
  });
  const sources = authoredStories(model);
  const original = sources.find((s) => s.id === payment.id)!;
  original.scenes[0]!.title = '保留独立幕名';
  applyStoryCatalog(model, sources);
  const impact = analyzeStoryDeleteImpact(model, alternate.id);
  expect(impact.rebind).toEqual(['replay']);
  expect(impact.validationError).toBeUndefined();
  deleteStoryWithCascadeMutator(model, alternate.id);
  const remaining = authoredStories(model);
  expect(remaining).toContainEqual(original);
  expect(remaining.find((s) => s.id === 'consumer')).toEqual(
    sources.find((s) => s.id === 'consumer'),
  );
  expect(remaining.some((s) => s.id === alternate.id)).toBe(false);
  expect(remaining.find((s) => s.id === 'replay')?.composition).toMatchObject({
    status: 'NEEDS_REBIND',
    prerequisiteBindings: [],
  });
  expect(storyExecutionIndex(model).businessStories).toMatchObject([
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
  model.stories = migrateExecutionStories(model, {
    stories: [
      story,
      {
        ...story,
        id: 'open',
        steps: story.steps.slice(0, 2),
      },
    ],
    readStories: [
      {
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
      },
    ],
  });
  expect(analyzeStoryDeleteImpact(model, story.id).hardBlockers).toContain(
    'read.payment',
  );
  expect(() => deleteStoryWithCascadeMutator(model, story.id)).toThrow();
  deleteStoryWithCascadeMutator(model, story.id, { cascade: true });
  expect(storyExecutionIndex(model).readStories).toEqual([]);
  expect(
    model.entities.some((e) => e.id === story.steps[1]!.workObjectRef),
  ).toBe(true);
  expect(model.rules.map((r) => r.id)).not.toContain('rule.payment-completed');
  assertValidDomainModel(model);
});
