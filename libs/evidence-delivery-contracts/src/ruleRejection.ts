import {
  isGuardRuleKind,
  type GuardRuleKind,
  type RuleKind,
} from '@evidence/schema';

export const RULE_REJECTION_CONTRACT = {
  eligibility: { status: 422, code: 'guard.rejected' },
  precondition: { status: 409, code: 'guard.rejected' },
  invariant: { status: 409, code: 'invariant.violated' },
} as const satisfies Record<GuardRuleKind, { status: number; code: string }>;

export type RuleRejectionContract =
  (typeof RULE_REJECTION_CONTRACT)[GuardRuleKind];

export function ruleRejectionContract(
  kind: RuleKind,
): RuleRejectionContract | undefined {
  return isGuardRuleKind(kind) ? RULE_REJECTION_CONTRACT[kind] : undefined;
}
