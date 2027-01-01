import {
  isCelDurationText,
  isExactIntegerValue,
} from '../primitives/celScalarValues.js';
import { JSON_VALUE_SCHEMAS } from '../primitives/jsonValueSchemas.js';
import type { ValueType } from '../primitives/valueTypes.js';
import { z } from 'zod';
import { EntityIdSchema } from './entity.js';
import { DomainIdSchema } from '../primitives/identifiers.js';
import {
  isRecord,
  JsonObjectSchema,
  TimestampSchema,
} from '../primitives/json.js';
import { vocabularyIds } from '../primitives/vocabulary.js';

export const canonicalStepRef = (storyId: string, stepRef: string): string =>
  stepRef.includes('#') ? stepRef : `${storyId}#${stepRef}`;

const storyValueSchemas = {
  ...JSON_VALUE_SCHEMAS,
  date: z.iso.date(),
  timestamp: TimestampSchema,
};

export function isStoryValueOfType(value: unknown, type: ValueType): boolean {
  if (type === 'int' || type === 'uint')
    return isExactIntegerValue(value, type === 'uint');
  if (type === 'duration') return isCelDurationText(value);
  return storyValueSchemas[type].safeParse(value).success;
}

export const StoryTextSchema = z
  .string()
  .regex(/\S/u, 'must be a non-empty string');
export const StoryNarrationSchema = StoryTextSchema.describe(
  '首稿用一句自然中文写本步进展，可沿用明确的指代。样本数值与时标写入 values 和 asOf。审阅修订时按需补充直接相关的单据、角色或关键数值。不提内部 role.domain 实现角色或计算动作。',
);
export const StoryStepIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/u);
export const StoryTargetIdSchema = z
  .string()
  .regex(
    /^(?:[a-z0-9][a-z0-9._-]*(?:\/@?[a-z0-9][a-z0-9._-]*)*#)?[a-z0-9][a-z0-9._-]*$/u,
  );
export const StoryStepRefSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*(?:#[a-z0-9][a-z0-9._-]*)?$/u);

export const StoryLocalBindingsSchema = z.record(
  StoryStepIdSchema,
  StoryStepRefSchema,
);
export const StoryQueryScopeSchema = z.enum(['public', 'own', 'authorized']);
export const StoryReadKindSchema = z.enum([
  'canonical_detail',
  'contextual_detail',
  'contextual_collection',
  'top_level_collection',
  'async_poll_result',
]);
export const StoryReadOriginSchema = z.enum(['ai_derived', 'authored']);
export const StoryQueryParametersSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);
export const StorySourcePositionSchema = z.number().int().positive();

export const StoryDependenciesSchema = z
  .array(StoryStepRefSchema)
  .refine((refs) => new Set(refs).size === refs.length, 'duplicate dependency');

export const StoryPathParametersSchema = z.record(
  z.string(),
  z
    .object({
      stepRef: StoryStepRefSchema,
      jsonpath: z.string().startsWith('$'),
    })
    .strict(),
);

export const STORY_KIND_DEFINITIONS = {
  primary: { label: '主故事（Primary）' },
  breach_branch: { label: '违约处置分支（Breach Branch）' },
} as const satisfies Record<string, { readonly label: string }>;

export type StoryKind = keyof typeof STORY_KIND_DEFINITIONS;
export const STORY_KINDS = vocabularyIds(STORY_KIND_DEFINITIONS);
export const StoryKindSchema = z.enum(
  STORY_KINDS as unknown as [StoryKind, ...StoryKind[]],
);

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

export const StoryTimeShiftPattern =
  /^([+-]?)P(?=\d+D|T\d)(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d{1,3})?)S)?)?$/u;

export const StoryInstanceOverridesSchema = z.strictObject({
  label: z
    .string()
    .trim()
    .regex(/^(?!''')[^\r\n\t\u2028\u2029]+$/u)
    .optional(),
  timeShift: z.string().regex(StoryTimeShiftPattern).optional(),
  cast: StoryCastSchema.optional(),
  steps: z
    .record(
      StoryStepIdSchema,
      z.strictObject({
        asOf: TimestampSchema.optional(),
        values: JsonObjectSchema.optional(),
      }),
    )
    .optional(),
});

export type StoryInstanceOverrides = z.infer<
  typeof StoryInstanceOverridesSchema
>;

export const StoryProvenanceSchema = z.literal('simulation');
export type StoryProvenance = z.infer<typeof StoryProvenanceSchema>;

export const StoryPrerequisiteSchema = z.strictObject({
  storyId: DomainIdSchema,
  stepId: StoryStepIdSchema.optional(),
  alias: StoryStepIdSchema.optional(),
});
export type StoryPrerequisite = z.infer<typeof StoryPrerequisiteSchema>;

export const storyStepError: z.core.$ZodErrorMap = (issue) => {
  if (
    issue.code !== 'unrecognized_keys' ||
    !issue.keys.includes('observations')
  )
    return undefined;
  const id = isRecord(issue.input) ? issue.input['id'] : undefined;
  const step =
    typeof id === 'string' ? `story step '${id}'` : 'this story step';
  return `Unrecognized keys ${issue.keys.join(', ')} on ${step}. Move UI checks to downstream tests and remove observations. Use expect for HTTP results and role permissions or read operations for business access.`;
};

export const StoryActivitySchema = z.strictObject({
  id: StoryStepIdSchema,
  actor: StoryTextSchema,
  activity: StoryTextSchema,
  workObject: StoryTextSchema,
  recipient: StoryTextSchema.optional(),
  objectRef: EntityIdSchema.optional(),
  afterStepId: StoryStepIdSchema.optional(),
  group: StoryTextSchema.optional(),
  annotation: StoryTextSchema.optional(),
});
const StoryStepNoteSchema = z.strictObject({
  stepId: StoryStepIdSchema,
  group: StoryTextSchema.optional(),
  annotation: StoryTextSchema.optional(),
});
export const StorytellingSchema = z.strictObject({
  granularity: z.enum(['overview', 'detail']).optional(),
  activities: z.array(StoryActivitySchema).optional(),
  steps: z.array(StoryStepNoteSchema).optional(),
});
export type Storytelling = z.infer<typeof StorytellingSchema>;
export type StoryActivity = z.infer<typeof StoryActivitySchema>;
