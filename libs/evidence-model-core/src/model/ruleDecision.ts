import {
  decisionRequestRef,
  equalJsonData,
  type RuleAST,
} from '@evidence/schema';

export function sameBreachDecision(left: RuleAST, right: RuleAST): boolean {
  return (
    left.kind === 'breach' &&
    right.kind === 'breach' &&
    decisionRequestRef(left) === decisionRequestRef(right) &&
    left.trigger.event === right.trigger.event &&
    left.trigger.subjectRef === right.trigger.subjectRef &&
    left.expression.trim() === right.expression.trim() &&
    equalJsonData(left.bindings, right.bindings)
  );
}
