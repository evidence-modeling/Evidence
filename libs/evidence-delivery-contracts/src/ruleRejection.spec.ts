import { expect, it } from 'vitest';
import { ruleRejectionContract } from './ruleRejection.js';

it.each([
  ['eligibility', 422, 'guard.rejected'],
  ['precondition', 409, 'guard.rejected'],
  ['invariant', 409, 'invariant.violated'],
] as const)('derives the rejection for %s', (kind, status, code) => {
  expect(ruleRejectionContract(kind)).toEqual({ status, code });
});

it.each(['derivation', 'completion', 'breach'] as const)(
  'does not assign a rejection to %s',
  (kind) => {
    expect(ruleRejectionContract(kind)).toBeUndefined();
  },
);
