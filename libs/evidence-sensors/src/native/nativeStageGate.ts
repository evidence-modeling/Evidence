import {
  evaluateFmCheckContract,
  type StageGateReport,
} from '@evidence/model-core';

const unique = <TItem>(values: readonly TItem[]): TItem[] => [
  ...new Set(values),
];

export interface StageGateInput {
  target: 'api';
  fmCheck: unknown;
  scopes: readonly string[];
}

export const checkNativeStageGate = (
  input: StageGateInput,
): StageGateReport => {
  const errors: string[] = [];

  if (input.scopes.length === 0) {
    errors.push(
      'no scope supplied; downstream never consumes an unbounded model',
    );
  }

  const fm = evaluateFmCheckContract(input.fmCheck, {
    requiredScopes: input.scopes,
    requireComplete: true,
  });
  errors.push(...fm.errors);
  if (fm.stale && !fm.errors.length) errors.push('FM check evidence is stale');

  return {
    passed: errors.length === 0,
    target: input.target,
    scopeRefs: [...input.scopes],
    errors: unique(errors),
  };
};
