import type { RuleAST } from '@evidence/schema';
import type { AuthoringCommand } from '@evidence/model-core/change-plan';
import {
  createRuleMutator,
  updateRuleMutator,
} from '../mutations/ruleMutations.js';
import { uniqueId } from '../mutations/uniqueId.js';
import { fail, modelIds } from '../mutations/guards.js';
import type { ExecutionContext } from './context.js';
export function applyRule(
  ctx: ExecutionContext,
  cmd: Extract<AuthoringCommand, { op: 'rule' | 'change_rule' }>,
) {
  const {
    draft,
    id,
    locations: { positions, at },
  } = ctx;
  const requireExampleScope = (examples: RuleAST['counterexamples']) => {
    if (examples !== undefined && ctx.allowed)
      fail('transaction.invalidSource', '未授权修改可能跨上下文的规则反例。');
  };
  const resolveBindings = (bindings: RuleAST['bindings']) =>
    Object.fromEntries(
      Object.entries(bindings).map(([alias, binding]) => [
        alias,
        'ref' in binding ? { ...binding, ref: id(binding.ref) } : binding,
      ]),
    );

  switch (cmd.op) {
    case 'rule': {
      const rule = cmd.rule;
      requireExampleScope(rule.counterexamples);
      const bindings = resolveBindings(rule.bindings);
      const owner = ctx.resolve(
        rule.kind === 'derivation'
          ? rule.target.entityRef
          : rule.trigger.subjectRef,
      );
      const ruleId = uniqueId(
        'rule',
        `${owner.key}-${rule.kind}-${rule.target?.attribute ?? rule.label}`,
        modelIds(draft),
      );
      const common = {
        id: ruleId,
        contextRef: id(rule.contextRef),
        bindings,
      };
      const bound: RuleAST =
        rule.kind === 'derivation'
          ? {
              ...rule,
              ...common,
              target: { ...rule.target, entityRef: owner.id },
            }
          : {
              ...rule,
              ...common,
              trigger: {
                ...rule.trigger,
                subjectRef: owner.id,
                ...(rule.trigger.requestRef && {
                  requestRef: id(rule.trigger.requestRef),
                }),
              },
            };
      createRuleMutator(draft, bound);
      positions.set(ruleId, at);
      break;
    }
    case 'change_rule': {
      requireExampleScope(cmd.counterexamples);
      const found = draft.rules.find(({ id }) => id === cmd.ref);
      if (!found) fail('rule.notFound', '找不到此规则。');
      ctx.resolve(found.contextRef);
      ctx.resolve(
        found.kind === 'derivation'
          ? found.target.entityRef
          : found.trigger.subjectRef,
      );
      updateRuleMutator(draft, found.id, {
        ...(cmd.expression !== undefined && {
          expression: cmd.expression,
          bindings: resolveBindings(cmd.bindings),
        }),
        ...(cmd.counterexamples !== undefined && {
          counterexamples: cmd.counterexamples,
        }),
      });
      positions.set(found.id, at);
      break;
    }
  }
}
