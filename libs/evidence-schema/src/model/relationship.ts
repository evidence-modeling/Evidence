import { z } from 'zod';
import { EntityIdSchema } from './entity.js';
import { DomainIdSchema } from '../primitives/identifiers.js';
import { defineVocabulary } from '../primitives/vocabulary.js';

export const RelationshipKind = defineVocabulary({
  plays_role: { label: '扮演角色（Plays Role）' },
  references: { label: '引用（References）' },
  signs: { label: '签约创建（Signs）' },
});
export type RelationshipKind = z.infer<typeof RelationshipKind.schema>;

export const RelationshipFlowKind = defineVocabulary({
  primary: { label: '正常履约' },
  breach_compensation: { label: '违约补偿' },
  escalation: { label: '争议升级' },
  automatic_expiry: { label: '自动失效' },
});
export type RelationshipFlowKind = z.infer<typeof RelationshipFlowKind.schema>;

export const TerminalRemedyKind = defineVocabulary({
  lawsuit: { label: '诉讼' },
  arbitration: { label: '仲裁' },
  contract_termination: { label: '解除合同' },
  auto_expire: { label: '自动失效' },
  auto_terminate: { label: '自动终止' },
  legal_remedy: { label: '法律救济' },
  no_further_remedy: { label: '无后续救济' },
});
export type TerminalRemedyKind = z.infer<typeof TerminalRemedyKind.schema>;

export const CardinalityASTSchema = z
  .object({
    min: z.number().int().nonnegative(),
    max: z.union([z.number().int().min(1), z.literal('many')]),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.max !== 'many' && value.min > value.max) {
      ctx.addIssue({
        code: 'custom',
        message: 'cardinality min must not exceed max',
        params: { validationCode: 'relationship.cardinality' },
      });
    }
  });
export type CardinalityAST = z.infer<typeof CardinalityASTSchema>;

export const RelationshipASTSchema = z
  .object({
    type: z.literal('relationship'),
    id: DomainIdSchema,
    kind: RelationshipKind.schema,
    flowKind: RelationshipFlowKind.schema.optional(),
    terminalRemedyKind: TerminalRemedyKind.schema.optional(),
    breachRuleRef: DomainIdSchema.optional(),
    sourceRef: EntityIdSchema,
    targetRef: EntityIdSchema,
    representativeRefs: z
      .array(EntityIdSchema)
      .optional()
      .describe(
        'Participant Parties allowed to act for the source Party in the target Party Role; absence grants no authority.',
      ),
    label: z.string().min(1),
    sourceCardinality: CardinalityASTSchema.optional(),
    targetCardinality: CardinalityASTSchema.optional(),
    notes: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((edge, ctx) => {
    if (edge.representativeRefs !== undefined) {
      if (edge.kind !== 'plays_role') {
        ctx.addIssue({
          code: 'custom',
          path: ['representativeRefs'],
          message: 'Only plays_role relationships can declare representatives.',
          params: { validationCode: 'relationship.representativeRefs.kind' },
        });
      } else if (edge.representativeRefs.length > 1) {
        const seen = new Set<string>();
        for (const [index, ref] of edge.representativeRefs.entries()) {
          if (seen.has(ref))
            ctx.addIssue({
              code: 'custom',
              path: ['representativeRefs', index],
              message: `Representative '${ref}' must be listed only once.`,
              params: {
                validationCode: 'relationship.representativeRefs.duplicate',
              },
            });
          seen.add(ref);
        }
      }
    }
    if (
      edge.flowKind === 'automatic_expiry' &&
      edge.terminalRemedyKind !== 'auto_expire'
    )
      ctx.addIssue({
        code: 'custom',
        path: ['terminalRemedyKind'],
        message: '自动失效关系必须指定 auto_expire。',
      });
    if (
      edge.terminalRemedyKind !== undefined &&
      (edge.kind !== 'references' ||
        (edge.flowKind !== 'escalation' &&
          edge.flowKind !== 'automatic_expiry'))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['terminalRemedyKind'],
        message: `创建或修改 ${edge.kind} 关系不允许填写 terminalRemedyKind（仅 references 的争议升级或自动失效关系可用），请移除 terminalRemedyKind 后重试。`,
      });
    if (
      edge.breachRuleRef !== undefined &&
      (edge.kind !== 'references' ||
        !(
          edge.flowKind === 'breach_compensation' ||
          edge.flowKind === 'automatic_expiry' ||
          (edge.flowKind === 'escalation' && edge.terminalRemedyKind)
        ))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['breachRuleRef'],
        message:
          'Only compensation, a terminal hand-off, or automatic expiry may specify its breach rule.',
      });
    if (edge.kind === 'references') return;
    if (edge.kind === 'plays_role') {
      for (const field of ['sourceCardinality', 'targetCardinality'] as const) {
        if (edge[field] !== undefined)
          ctx.addIssue({
            code: 'custom',
            path: [field],
            message: `plays_role 关系不支持基数约束，请移除 ${field} 后重试。`,
            params: { validationCode: 'relationship.cardinality' },
          });
      }
    }
    if (edge.flowKind !== undefined && edge.flowKind !== 'primary')
      ctx.addIssue({
        code: 'custom',
        path: ['flowKind'],
        message: `${edge.kind} 关系仅支持正常履约流向，请移除 flowKind 后重试。`,
        params: { validationCode: 'relationship.shape' },
      });
  });
export type RelationshipAST = z.infer<typeof RelationshipASTSchema>;
