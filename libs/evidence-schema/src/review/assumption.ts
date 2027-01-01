import { z } from 'zod';
import { DomainIdSchema, EntityIdSchema } from '../primitives/identifiers.js';
import { ReviewTextSchema, StoryReviewTargetSchema } from './shared.js';

export const AssumptionSchema = z
  .strictObject({
    type: z.literal('assumption'),
    id: DomainIdSchema,
    category: z.enum([
      'rights_direction',
      'pre_contract_boundary',
      'pricing_and_derivation',
      'deadline_and_breach',
      'evidence_sufficiency',
      'variation_point',
    ]),
    status: z.enum([
      'ai_assumed',
      'user_confirmed',
      'user_overridden',
      'dismissed',
    ]),
    impact: z.enum(['high', 'medium', 'low']),
    summary: ReviewTextSchema,
    rationale: ReviewTextSchema,
    currentChoice: ReviewTextSchema,
    alternatives: z
      .array(
        z.strictObject({
          id: DomainIdSchema,
          label: ReviewTextSchema,
          businessEffect: ReviewTextSchema,
        }),
      )
      .min(1)
      .max(3)
      .refine(
        (items) => new Set(items.map(({ id }) => id)).size === items.length,
        'Alternative IDs must be unique.',
      ),
    targetRefs: z
      .array(
        StoryReviewTargetSchema.extend({
          entityIds: z.array(EntityIdSchema).optional(),
          ruleIds: z.array(DomainIdSchema).optional(),
        }),
      )
      .min(1),
  })
  .refine(
    ({ alternatives, currentChoice, impact }) =>
      impact !== 'high' ||
      alternatives.some(({ label }) => label !== currentChoice),
    {
      path: ['alternatives'],
      message: 'A high-impact assumption needs a distinct alternative.',
    },
  );
export type Assumption = z.infer<typeof AssumptionSchema>;
