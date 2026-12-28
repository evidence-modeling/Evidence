import { z } from 'zod';
import {
  DomainIdSchema,
  RuleASTSyntaxSchema,
  RuleBindingSchema,
  RuleCommonFieldsSchema,
  type RuleAST,
  RuleTriggerSchema,
  type DomainModelDocument,
  type RuleBinding,
} from '@evidence/schema';
import { EntityRefSchema, entityIdOf } from './resolveRef.js';
import {
  createRuleMutator,
  updateRuleMutator,
  deleteRuleMutator,
} from './ruleMutations.js';
import { fail } from './guards.js';

export const RuleBindingsDraftSchema = z.record(
  RuleCommonFieldsSchema.shape.bindings.keyType,
  z.union([
    RuleBindingSchema.options[0].extend({ ref: EntityRefSchema }),
    RuleBindingSchema.options[1],
  ]),
);
export const RuleTriggerDraftSchema = RuleTriggerSchema.extend({
  subjectRef: EntityRefSchema,
  requestRef: EntityRefSchema.optional(),
});
const [GuardRuleSchema, DecisionRuleSchema, DerivationRuleSchema] =
  RuleASTSyntaxSchema.options;
const draftRefs = {
  contextRef: EntityRefSchema,
  bindings: RuleBindingsDraftSchema,
};
export const RuleCommonDraftSchema = RuleCommonFieldsSchema.extend(draftRefs);
export const GuardRuleDraftSchema = GuardRuleSchema.extend({
  ...draftRefs,
  trigger: RuleTriggerDraftSchema,
});
const DecisionRuleDraftSchema = DecisionRuleSchema.extend({
  ...draftRefs,
  trigger: RuleTriggerDraftSchema,
});
export const DerivationRuleDraftSchema = DerivationRuleSchema.extend({
  ...draftRefs,
  target: DerivationRuleSchema.shape.target.extend({
    entityRef: EntityRefSchema,
  }),
});
export const RuleDraftSchema = z.discriminatedUnion('kind', [
  GuardRuleDraftSchema,
  DecisionRuleDraftSchema,
  DerivationRuleDraftSchema,
]);
// A patch identifies an existing rule by ID. Its saved kind is checked on merge.
export const RulePatchSchema = RuleCommonDraftSchema.omit({
  id: true,
  type: true,
  contextRef: true,
})
  .partial()
  .extend({
    resultType: DerivationRuleDraftSchema.shape.resultType.optional(),
    trigger: RuleTriggerDraftSchema.optional(),
    counterexamples: GuardRuleDraftSchema.shape.counterexamples.describe(
      '仅用于已保存的 precondition、eligibility 或 invariant 规则，且反例指向已保存的故事步骤。',
    ),
  });
export const MutateRulesInputSchema = z
  .strictObject({
    upsert: z
      .array(
        z.union([
          z.strictObject({
            rule: RuleDraftSchema,
            index: z.number().int().nonnegative().optional(),
          }),
          z.strictObject({ ruleId: DomainIdSchema, patch: RulePatchSchema }),
        ]),
      )
      .optional(),
    removeIds: z.array(DomainIdSchema).optional(),
    cascade: z.boolean().optional(),
  })
  .refine(
    ({ upsert, removeIds }) => Boolean(upsert?.length || removeIds?.length),
    '请提交待保存或删除的规则。',
  );

export function resolveRuleBindings(
  draft: DomainModelDocument,
  bindings: Record<string, RuleBinding>,
) {
  return Object.fromEntries(
    Object.entries(bindings).map(([name, binding]) => [
      name,
      'ref' in binding
        ? { ...binding, ref: entityIdOf(draft, binding.ref) }
        : binding,
    ]),
  );
}

export function resolveRuleTrigger(
  draft: DomainModelDocument,
  trigger: z.output<typeof RuleTriggerDraftSchema>,
) {
  return {
    ...trigger,
    subjectRef: entityIdOf(draft, trigger.subjectRef),
    ...(trigger.requestRef && {
      requestRef: entityIdOf(draft, trigger.requestRef),
    }),
  };
}

export function resolveRuleDefinition(
  draft: DomainModelDocument,
  source: z.output<typeof RuleDraftSchema>,
): RuleAST {
  const refs = {
    contextRef: entityIdOf(draft, source.contextRef),
    bindings: resolveRuleBindings(draft, source.bindings),
  };
  return source.kind === 'derivation'
    ? {
        ...source,
        ...refs,
        target: {
          ...source.target,
          entityRef: entityIdOf(draft, source.target.entityRef),
        },
      }
    : {
        ...source,
        ...refs,
        trigger: resolveRuleTrigger(draft, source.trigger),
      };
}

export function updateRuleDefinition(
  draft: DomainModelDocument,
  existing: RuleAST,
  rule: RuleAST,
  replaceOptionalFields: boolean,
): void {
  if (
    existing.contextRef !== rule.contextRef ||
    existing.kind !== rule.kind ||
    existing.target?.entityRef !== rule.target?.entityRef ||
    existing.target?.attribute !== rule.target?.attribute
  )
    fail('rule.context', `规则 ${rule.id} 的归属、种类和派生目标不能更改。`);
  updateRuleMutator(draft, rule.id, {
    label: rule.label,
    description: rule.description,
    bindings: rule.bindings,
    expression: rule.expression,
    resultType: rule.resultType,
    ...(rule.trigger && { trigger: rule.trigger }),
    ...((replaceOptionalFields || 'notes' in rule) && { notes: rule.notes }),
    ...((replaceOptionalFields || 'counterexamples' in rule) && {
      counterexamples: rule.counterexamples,
    }),
  });
}

export function mutateRules(
  draft: DomainModelDocument,
  {
    upsert = [],
    removeIds = [],
    cascade,
  }: z.output<typeof MutateRulesInputSchema>,
) {
  const createdIds: string[] = [];
  for (const item of upsert) {
    if ('ruleId' in item) {
      const { bindings, trigger, ...patch } = item.patch;
      updateRuleMutator(draft, item.ruleId, {
        ...patch,
        ...(bindings && { bindings: resolveRuleBindings(draft, bindings) }),
        ...(trigger && { trigger: resolveRuleTrigger(draft, trigger) }),
      });
      continue;
    }
    const rule = resolveRuleDefinition(draft, item.rule);
    const existing = draft.rules.find(({ id }) => id === rule.id);
    if (existing) updateRuleDefinition(draft, existing, rule, false);
    else createdIds.push(createRuleMutator(draft, rule, item.index).id);
  }
  for (const id of removeIds) deleteRuleMutator(draft, id, { cascade });
  return { createdIds };
}
