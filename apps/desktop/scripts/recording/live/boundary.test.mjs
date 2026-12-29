import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyBoundary } from './boundary.mjs';

const source = 'fulfillment-stories/fulfillment-story--subscribe-core.json';
const issued = { id: 'paid-1', operation: 'issue', evidenceRef: 'payment' };
const subscriber = {
  id: 'read-subscriber',
  operation: 'read',
  activity: '查阅到账确认',
  actorRef: 'subscriber',
  evidenceRef: 'payment',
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
  subscriber: { type: 'entity', key: 'role.subscriber', id: 'subscriber' },
  agent: { type: 'entity', key: 'role.payment-agent', id: 'agent' },
  payment: {
    type: 'entity',
    key: 'confirmation.subscription-payment',
    id: 'payment',
    attributes: [{ name: 'amount' }],
  },
  journey: {
    type: 'business_story',
    assembly: { rootStoryRef: 'subscribe-core' },
  },
  [source]: {
    type: 'fulfillment_story',
    id: 'subscribe-core',
    title: '订阅',
    inputs: {},
    contextRef: 'subscription',
    steps: [issued, publisher, subscriber],
  },
};
test('check the same receipt and preserve other readers through schema defaults', () => {
  const allowed = { ...subscriber, deniedActorRefs: ['agent'] };
  const after = {
    ...before,
    journey: {
      ...before.journey,
      assembly: { ...before.journey.assembly, prerequisiteBindings: [] },
    },
    payment: {
      ...before.payment,
      attributes: [{ name: 'amount', keyData: false }],
    },
    [source]: {
      ...before[source],
      steps: [issued, publisher, allowed],
    },
  };
  assert.equal(verifyBoundary(before, after).paymentAgent, 'agent');
  const added = {
    ...before,
    [source]: { ...before[source], steps: [issued, publisher] },
  };
  assert.equal(
    verifyBoundary(added, after).ref,
    'subscribe-core#read-subscriber',
  );
  for (const steps of [
    [issued, allowed],
    [issued, publisher, subscriber],
    [issued, publisher, { ...allowed, targetRef: 'other#paid' }],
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
        [source]: { ...after[source], steps },
      }),
    );
  assert.throws(() =>
    verifyBoundary(before, {
      ...after,
      journey: {
        ...before.journey,
        assembly: { ...before.journey.assembly, rootStoryRef: 'other' },
      },
    }),
  );
});
