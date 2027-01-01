import { z } from 'zod';
import {
  AttributeNameSchema,
  EntityIdSchema,
  DomainIdSchema,
} from '../primitives/identifiers.js';
import { ValueTypeSchema } from '../primitives/valueTypes.js';
import { TimeRoleSchema } from './evidenceTime.js';

const AttributeSourceReferenceSchema = z
  .object({
    kind: z.literal('reference'),
    entityRef: EntityIdSchema,
    attribute: AttributeNameSchema,
  })
  .strict();

export const AttributeSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fact') }).strict(),
  AttributeSourceReferenceSchema,
  z
    .object({
      kind: z.literal('capability-output'),
      roleRef: EntityIdSchema,
      operation: AttributeNameSchema,
      output: AttributeNameSchema,
    })
    .strict(),
]);
export type AttributeSource = z.infer<typeof AttributeSourceSchema>;

export const isAttributeSourceReference = (
  source: unknown,
): source is z.infer<typeof AttributeSourceReferenceSchema> =>
  source !== undefined &&
  AttributeSourceReferenceSchema.safeParse(source).success;

export const AttributeASTSchema = z
  .object({
    name: AttributeNameSchema,
    label: z.string().min(1),
    meaning: z.string().min(1),
    valueType: ValueTypeSchema,
    timeRole: TimeRoleSchema.optional(),
    required: z.boolean(),
    immutable: z.literal(true).optional(),
    keyData: z.boolean().default(false).optional(),
    derivedByRuleRef: DomainIdSchema.optional(),
    source: AttributeSourceSchema.optional(),
    notes: z.string().min(1).optional(),
  })
  .strict();
export type AttributeAST = z.infer<typeof AttributeASTSchema>;
