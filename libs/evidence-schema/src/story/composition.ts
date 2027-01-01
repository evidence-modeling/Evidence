import { z } from 'zod';
import { DomainIdSchema } from '../primitives/identifiers.js';
import { JsonObjectSchema } from '../json/json.js';
import { TimestampSchema } from '../primitives/timestamp.js';
import { StoryCastSchema } from './context.js';
import { StorySourceTextSchema } from './narration.js';
import { StoryStepIdSchema, StoryStepRefSchema } from './references.js';

export const StoryPrerequisiteSchema = z.strictObject({
  storyId: DomainIdSchema,
  stepId: StoryStepIdSchema.optional(),
  alias: StoryStepIdSchema.optional(),
});
export type StoryPrerequisite = z.infer<typeof StoryPrerequisiteSchema>;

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

const instanceSteps = StoryInstanceOverridesSchema.shape.steps.unwrap();
export const StoryReferenceOverridesSchema =
  StoryInstanceOverridesSchema.extend({
    narratives: z.record(StoryStepIdSchema, StorySourceTextSchema).optional(),
    steps: z
      .record(
        StoryStepIdSchema,
        instanceSteps.valueType.extend({
          text: StorySourceTextSchema.optional(),
        }),
      )
      .optional(),
  });

export const CompositionRoleBindingSchema = z.strictObject({
  slotStepRef: StoryStepRefSchema,
  providerStoryId: DomainIdSchema,
  returnStepId: StoryStepIdSchema,
  inputBindings: z.record(StoryStepIdSchema, StoryStepRefSchema).default({}),
  alias: StoryStepIdSchema.optional(),
});
export type CompositionRoleBinding = z.infer<
  typeof CompositionRoleBindingSchema
>;

export const CompositionPrerequisiteBindingSchema = z
  .strictObject({
    targetRef: StoryStepRefSchema,
    providerStoryId: DomainIdSchema.optional(),
    stepId: StoryStepIdSchema.optional(),
    instanceOverrides: StoryInstanceOverridesSchema.optional(),
  })
  .refine(
    ({ providerStoryId, stepId, instanceOverrides }) =>
      providerStoryId !== undefined ||
      stepId !== undefined ||
      instanceOverrides !== undefined,
    'prerequisiteBinding must specify providerStoryId, stepId, or instanceOverrides',
  );
export type CompositionPrerequisiteBinding = z.infer<
  typeof CompositionPrerequisiteBindingSchema
>;

export const StoryCompositionSchema = z.strictObject({
  rootStoryRef: DomainIdSchema,
  prerequisites: z.array(DomainIdSchema).optional(),
  prerequisiteBindings: z
    .array(CompositionPrerequisiteBindingSchema)
    .optional(),
  roleBindings: z.array(CompositionRoleBindingSchema).optional(),
  status: z.literal('NEEDS_REBIND').optional(),
});
