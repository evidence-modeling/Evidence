import { expect, it } from 'vitest';
import { usedOrderGuide } from './columnAssertions.js';

it('rejects a successful applicable guide read from the same generation as the draft', () => {
  expect(
    usedOrderGuide([
      { kind: 'guide', path: 'eml/fulfillment', generation: 2 },
      { kind: 'draft', generation: 2 },
    ]),
  ).toBe(false);
});

it('rejects a guide read between an invalid first submission and the corrected draft', () => {
  expect(
    usedOrderGuide([
      { kind: 'draft', generation: 1 },
      { kind: 'guide', path: 'eml/money', generation: 2 },
      { kind: 'draft', generation: 3 },
    ]),
  ).toBe(false);
});

it.each([
  'eml/fulfillment',
  'diagnostics/evidence',
  'methods/fulfillment',
  'methods/four-color',
  'patterns/subscription',
])('accepts applicable %s guidance before the first draft', (path) => {
  expect(
    usedOrderGuide([
      { kind: 'guide', path, generation: 2 },
      { kind: 'draft', generation: 3 },
    ]),
  ).toBe(true);
});

it('rejects an index-only consultation before drafting', () => {
  expect(
    usedOrderGuide([
      { kind: 'guide', path: 'index', generation: 1 },
      { kind: 'draft', generation: 2 },
    ]),
  ).toBe(false);
});
