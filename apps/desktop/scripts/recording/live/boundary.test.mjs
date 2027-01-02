import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyBoundary } from './boundary.mjs';

const source = 'stories/story--subscribe-core.json';
const payment = {
  id: 'paid-1',
  kind: 'operation',
  actorRef: 'publisher',
  activity: '确认到账',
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
  checkout: {
    type: 'story',
    id: 'checkout',
    title: '订阅结算',
    inputs: {},
    scenes: scenes({
      kind: 'reference',
      id: 'root',
      storyRef: 'subscribe-core',
      bindings: {},
    }),
    composition: { rootStoryRef: 'subscribe-core' },
  },
  [source]: {
    type: 'story',
    id: 'subscribe-core',
    title: '订阅',
    inputs: {},
    contextRef: 'subscription',
    scenes: scenes(payment, publisher, subscriber),
  },
};
test('check the same receipt and preserve other readers through schema defaults', () => {
  const allowed = { ...subscriber, deniedActorRefs: ['agent'] };
  const after = {
    ...before,
    checkout: {
      ...before.checkout,
      composition: { ...before.checkout.composition, prerequisiteBindings: [] },
    },
    payment: {
      ...before.payment,
      attributes: [{ name: 'amount', keyData: false }],
    },
    [source]: {
      ...before[source],
      scenes: scenes(payment, publisher, allowed),
    },
  };
  assert.equal(verifyBoundary(before, after).paymentAgent, 'agent');
  const added = {
    ...before,
    [source]: { ...before[source], scenes: scenes(payment, publisher) },
  };
  assert.equal(
    verifyBoundary(added, after).ref,
    'subscribe-core#read-subscriber',
  );
  for (const steps of [
    [payment, allowed],
    [payment, publisher, subscriber],
    [payment, publisher, { ...allowed, targetRef: 'other#paid' }],
    [
      payment,
      publisher,
      { ...allowed, operation: { action: 'read', cardinality: 'many' } },
    ],
    [payment, { ...publisher, scope: 'public' }, allowed],
    [payment, { ...publisher, deniedActorRefs: ['subscriber'] }, allowed],
    [
      payment,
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
      checkout: {
        ...before.checkout,
        composition: { ...before.checkout.composition, rootStoryRef: 'other' },
      },
    }),
  );
});
