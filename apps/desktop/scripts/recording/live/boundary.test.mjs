import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyBoundary } from './boundary.mjs';

const inferred =
  'fulfillment-stories/fulfillment-story--subscription-payment.json';
const authored =
  'fulfillment-stories/fulfillment-story--subscription-payment-boundary.json';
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
  [inferred]: {
    type: 'fulfillment_story',
    id: 'read.subscription-payment',
    title: '查阅订阅凭证',
    inputs: {},
    contextRef: 'subscription',
    origin: 'ai_derived',
    prerequisites: [{ storyId: 'subscribe-core' }],
    steps: [subscriber, publisher],
  },
};
test('check the same receipt and preserve other readers through schema defaults', () => {
  const allowed = { ...subscriber, deniedActorRefs: ['agent'] };
  const { [inferred]: originalRead, ...otherFiles } = before;
  const after = {
    ...otherFiles,
    journey: {
      ...before.journey,
      assembly: { ...before.journey.assembly, prerequisiteBindings: [] },
    },
    payment: {
      ...before.payment,
      attributes: [{ name: 'amount', keyData: false }],
    },
    [authored]: {
      ...originalRead,
      origin: 'authored',
      id: 'read.subscription-payment-boundary',
      steps: [allowed, publisher],
    },
  };
  assert.equal(verifyBoundary(before, after).paymentAgent, 'agent');
  for (const steps of [
    [allowed],
    [subscriber, publisher],
    [{ ...allowed, targetRef: 'other#paid' }, publisher],
    [allowed, { ...publisher, scope: 'public' }],
    [allowed, { ...publisher, deniedActorRefs: ['subscriber'] }],
  ])
    assert.throws(() =>
      verifyBoundary(before, {
        ...after,
        [authored]: { ...after[authored], steps },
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
