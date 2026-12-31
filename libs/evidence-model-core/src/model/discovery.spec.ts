import { expect, it } from 'vitest';
import {
  discoveryKey,
  selectDiscovery,
  type DiscoveryCandidate,
} from './discovery.js';

const storyId = 'purchase';
const location = {
  storyId,
  stepRef: 'purchase#second/receipt',
  field: 'amount',
};
const gap = discoveryKey(storyId, location.stepRef, 'amount', 'source', 'v1');
const source: DiscoveryCandidate<string> = {
  id: 'missing-source',
  fingerprint: 'v1',
  action: 'ask',
  impact: 'located',
  reason: 'Where was this amount recorded?',
  locations: [location],
  evidenceRefs: ['receipt'],
  duplicates: [gap],
  target: 'source',
};

it('Q02 prefers the exact formal review, without swallowing another gap or another occurrence', () => {
  const review = {
    ...source,
    id: 'dispute',
    action: 'review' as const,
    impact: 'high' as const,
    target: 'dispute',
  };
  const otherGap = {
    ...source,
    id: 'rule',
    duplicates: [
      discoveryKey(storyId, location.stepRef, 'amount', 'exception', 'v1'),
    ],
    target: 'rule',
  };
  const otherStory = {
    ...review,
    id: 'elsewhere',
    locations: [{ ...location, storyId: 'refund' }],
    target: 'elsewhere',
  };
  expect(
    selectDiscovery([otherStory, otherGap, review, source], { location })
      ?.target,
  ).toBe('dispute');
  expect(
    selectDiscovery(
      [otherStory, otherGap, { ...review, handled: true }, source],
      { location },
    )?.target,
  ).toBe('rule');
  const first = {
    ...source,
    id: 'first',
    locations: [{ ...location, stepRef: 'purchase#first/receipt' }],
    target: 'first',
  };
  expect(selectDiscovery([first, source], { location })?.target).toBe('source');
});

it('Q01 checks required evidence before asking, only asks within a discovery task, and respects stop', () => {
  const page = {
    ...source,
    action: 'inspect' as const,
    id: 'page-2',
    impact: 'required' as const,
    target: 'page-2',
  };
  expect(selectDiscovery([source, page], { location })?.target).toBe('page-2');
  expect(
    selectDiscovery([source], { location, intent: 'answer' }),
  ).toBeUndefined();
  expect(
    selectDiscovery([source, page], { location, intent: 'stop' }),
  ).toBeUndefined();
});

it('prefers the higher impact within scope and does not depend on input order for a tie', () => {
  const near = {
    ...source,
    action: 'review' as const,
    id: 'near',
    impact: 'high' as const,
    target: 'near',
  };
  const far = { ...near, id: 'far', locations: [{ storyId }], target: 'far' };
  expect(selectDiscovery([far, source, near], { location })?.target).toBe(
    'near',
  );
  const tie = { ...near, id: 'tie', target: 'tie' };
  for (const rows of [
    [tie, near],
    [near, tie],
  ])
    expect(selectDiscovery(rows, { location })?.target).toBe('near');
});
