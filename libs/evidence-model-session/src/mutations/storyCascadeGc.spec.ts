import {
  createProcurementModel,
  createPaymentSource,
  evidenceScene,
} from '@evidence/model-core/testing';
import {
  analyzeStoryDeleteImpact,
  deleteStoryWithCascadeMutator,
} from './storyCascadeGc.js';
import {
  applyStoryCatalog,
  assertValidDomainModel,
  authoredStories,
  queryPrograms,
  storyCompositions,
} from '@evidence/model-core';
import type { Story } from '@evidence/schema';
import { replayStory } from '../testing/replayStory.js';

function paymentQuery(
  payment: Story,
  objectRef: string,
  origin: 'authored' | 'ai_derived',
): Story {
  return {
    type: 'story',
    id: 'read.payment',
    title: '付款记录',
    origin,
    contextRef: payment.contextRef,
    prerequisites: [{ storyId: payment.id }],
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: '付款记录',
        steps: [
          {
            kind: 'operation',
            id: 'read',
            operation: { action: 'read', cardinality: 'one' },
            actorRef: evidenceScene(payment).steps[0]!.actorRef,
            activity: '查看付款记录',
            objectRef,
            scope: 'authorized',
            readKind: 'canonical_detail',
          },
        ],
      },
    ],
  };
}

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

it('treats an activity as a user of the payment object, never its owner', () => {
  const model = createProcurementModel();
  const payment = createPaymentSource();
  const { objectRef } = evidenceScene(payment).steps[1]!;
  model.stories.push(payment, {
    type: 'story',
    id: 'notice',
    title: '账单通知',
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: '账单通知',
        steps: [
          {
            kind: 'narrative',
            id: 'read',
            text: '小林查看账单',
            activity: {
              actor: '小林',
              activity: '查看',
              workObject: '账单',
              objectRef,
            },
          },
        ],
      },
    ],
  });
  expect(analyzeStoryDeleteImpact(model, 'notice').entityIds).not.toContain(
    objectRef,
  );
  const impact = analyzeStoryDeleteImpact(model, payment.id);
  expect(impact.hardBlockers).toContain('notice');
  expect(impact.removedIds).toContain('notice');
  expect(impact.validationError).toBeUndefined();
});

it('previews dependent reads without mutating and requires consent for authored dependencies', () => {
  const model = createProcurementModel();
  const story = createPaymentSource();
  model.stories.push(
    story,
    paymentQuery(story, evidenceScene(story).steps[1]!.objectRef, 'authored'),
    replayStory(story, 'payment-replay'),
  );
  const before = structuredClone(model);
  const impact = analyzeStoryDeleteImpact(model, story.id);
  expect(impact.hardBlockers).toContain('read.payment');
  expect(impact.removedIds).toContain('payment-replay');
  expect(impact.validationError).toBeUndefined();
  expect(impact.autoRecycle).toContain('rule.payment-completed');
  expect(() => deleteStoryWithCascadeMutator(model, story.id)).toThrow();
  expect(model).toEqual(before);
  deleteStoryWithCascadeMutator(model, story.id, { cascade: true });
  expect(queryPrograms(model)).toEqual([]);
  expect(authoredStories(model)).toEqual([]);
  expect(model.entities.some((e) => e.id === story.contextRef)).toBe(false);
  assertValidDomainModel(model);
});

it('rebinds a generated composition when only its alternative provider is recycled', () => {
  const model = createProcurementModel();
  const payment = createPaymentSource();
  const alternate = { ...createPaymentSource(), id: 'alternate' };
  const scene = evidenceScene(payment);
  const consumer: Story = {
    ...payment,
    id: 'consumer',
    prerequisites: [{ storyId: payment.id, alias: alternate.id }],
    scenes: [
      {
        ...scene,
        steps: [{ ...scene.steps[2]!, basedOn: [`${alternate.id}#request`] }],
      },
    ],
  };
  const replay = replayStory(consumer);
  replay.composition!.prerequisiteBindings = [
    { targetRef: alternate.id, providerStoryId: alternate.id },
  ];
  model.stories.push(payment, alternate, consumer, replay);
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
  expect(storyCompositions(model)).toMatchObject([
    {
      id: 'replay',
      rootStoryId: consumer.id,
      status: 'NEEDS_REBIND',
      prerequisiteBindings: [],
    },
  ]);
  assertValidDomainModel(model);
});

it('retains shared requests and requires consent for a dependent query regardless of origin', () => {
  const model = createProcurementModel();
  const story = createPaymentSource();
  const scene = evidenceScene(story);
  model.stories.push(
    story,
    {
      ...story,
      id: 'open',
      scenes: [{ ...scene, steps: scene.steps.slice(0, 2) }],
    },
    paymentQuery(story, scene.steps[2]!.objectRef, 'ai_derived'),
  );
  expect(analyzeStoryDeleteImpact(model, story.id).hardBlockers).toContain(
    'read.payment',
  );
  expect(() => deleteStoryWithCascadeMutator(model, story.id)).toThrow();
  deleteStoryWithCascadeMutator(model, story.id, { cascade: true });
  expect(queryPrograms(model)).toEqual([]);
  expect(model.entities.some((e) => e.id === scene.steps[1]!.objectRef)).toBe(
    true,
  );
  expect(model.rules.map((r) => r.id)).not.toContain('rule.payment-completed');
  assertValidDomainModel(model);
});
