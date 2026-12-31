import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyBoundary } from './boundary.mjs';

const source = 'stories/story--subscribe-core.json';
const issued = {
  id: 'paid-1',
  kind: 'operation',
  operation: { action: 'create' },
  objectRef: 'payment',
};
const scenes = (...steps) => [{ id: 'main', title: '订阅', steps }];
const subscriber = {
  id: 'read-subscriber',
  kind: 'operation',
  operation: { action: 'read', cardinality: 'one' },
  activity: '查阅到账确认',
  actorRef: 'subscriber',
  objectRef: 'payment',
  scope: 'authorized',
  readKind: 'canonical_detail',
  targetRef: 'subscribe-core#paid-1',
};
const publisher = {
  ...subscriber,
  id: 'read-publisher',
  actorRef: 'publisher',
};
const before = {
  subscriber: {
    type: 'entity',
    category: 'role',
    key: 'role.subscriber',
    id: 'subscriber',
  },
  agent: {
    type: 'entity',
    category: 'role',
    key: 'role.payment-agent',
    id: 'agent',
  },
  payment: {
    type: 'entity',
    category: 'evidence',
    key: 'confirmation.subscription-payment',
    id: 'payment',
    attributes: [{ name: 'amount' }],
  },
  journey: {
    type: 'story',
    composition: { rootStoryRef: 'subscribe-core' },
  },
  [source]: {
    type: 'story',
    id: 'subscribe-core',
    title: '订阅',
    inputs: {},
    contextRef: 'subscription',
    scenes: scenes(issued, publisher, subscriber),
  },
};
test('check the same receipt and preserve other readers through schema defaults', () => {
  const allowed = { ...subscriber, deniedActorRefs: ['agent'] };
  const after = {
    ...before,
    journey: {
      ...before.journey,
      composition: { ...before.journey.composition, prerequisiteBindings: [] },
    },
    payment: {
      ...before.payment,
      attributes: [{ name: 'amount', keyData: false }],
    },
    [source]: {
      ...before[source],
      scenes: scenes(issued, publisher, allowed),
    },
  };
  assert.equal(verifyBoundary(before, after).paymentAgent, 'agent');
  const added = {
    ...before,
    [source]: { ...before[source], scenes: scenes(issued, publisher) },
  };
  assert.equal(
    verifyBoundary(added, after).ref,
    'subscribe-core#read-subscriber',
  );
  for (const steps of [
    [issued, allowed],
    [issued, publisher, subscriber],
    [issued, publisher, { ...allowed, targetRef: 'other#paid' }],
    [
      issued,
      publisher,
      { ...allowed, operation: { action: 'read', cardinality: 'many' } },
    ],
    [issued, { ...publisher, scope: 'public' }, allowed],
    [issued, { ...publisher, deniedActorRefs: ['subscriber'] }, allowed],
    [
      issued,
      publisher,
      { ...allowed, deniedActorRefs: ['agent', 'publisher'] },
    ],
  ])
    assert.throws(() =>
      verifyBoundary(before, {
        ...after,
        [source]: { ...after[source], scenes: scenes(...steps) },
      }),
    );
  assert.throws(() =>
    verifyBoundary(before, {
      ...after,
      journey: {
        ...before.journey,
        composition: { ...before.journey.composition, rootStoryRef: 'other' },
      },
    }),
  );
});
