import { z } from 'zod';
import { JSON_VALUE_SCHEMAS } from '../primitives/valueSchemas.js';
import type { ValueType } from '../primitives/valueTypes.js';
import { DomainIdSchema, EntityIdSchema } from '../primitives/identifiers.js';
import { JsonObjectSchema } from '../json/json.js';
import { TimestampSchema } from '../primitives/timestamp.js';
import { StoryTextSchema } from './narration.js';
import {
  StoryStepIdSchema,
  StoryDependenciesSchema,
  StoryPathParametersSchema,
} from './references.js';

export const StoryForkAnchorSchema = z
  .object({
    storyId: DomainIdSchema,
    stepId: StoryStepIdSchema,
    asOf: TimestampSchema.optional(),
    triggerRuleRef: DomainIdSchema.optional(),
    reason: StoryTextSchema.optional(),
  })
  .strict();
export type StoryForkAnchor = z.infer<typeof StoryForkAnchorSchema>;

export const StoryFixtureASTSchema = z
  .object({
    id: StoryStepIdSchema,
    workObjectRef: EntityIdSchema,
    values: JsonObjectSchema,
    dependsOn: StoryDependenciesSchema.optional(),
    pathParameters: StoryPathParametersSchema.optional(),
  })
  .strict();
export type StoryFixtureAST = z.infer<typeof StoryFixtureASTSchema>;

export const StoryCastBindingSchema = z.strictObject({
  roleRef: EntityIdSchema,
  name: StoryTextSchema.trim(),
});
export type StoryCastBinding = z.infer<typeof StoryCastBindingSchema>;

export const StoryCastSchema = z
  .array(StoryCastBindingSchema)
  .superRefine((cast, ctx) => {
    const roles = new Set<string>();
    for (const [index, { roleRef }] of cast.entries()) {
      if (roles.has(roleRef))
        ctx.addIssue({
          code: 'custom',
          path: [index, 'roleRef'],
          message: `duplicate cast binding for role '${roleRef}'`,
        });
      roles.add(roleRef);
    }
  })
  .describe('本例中担当指定角色的人或机构的显示名。省略时显示角色称谓。');

export function isStoryValueOfType(value: unknown, type: ValueType): boolean {
  return JSON_VALUE_SCHEMAS[type].safeParse(value).success;
}
