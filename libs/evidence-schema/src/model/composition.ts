import { z } from 'zod';
import { DomainIdSchema } from '../primitives/identifiers.js';
import {
  StoryInstanceOverridesSchema,
  StoryStepIdSchema,
  StoryStepRefSchema,
} from './story.js';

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

/** Resolved bindings for one authored story, never a separate model source. */
export interface CompositionPlan {
  id: string;
  title: string;
  rootStoryId: string;
  status?: 'NEEDS_REBIND';
  prerequisites?: string[];
  prerequisiteBindings: CompositionPrerequisiteBinding[];
  roleBindings: CompositionRoleBinding[];
  tags?: string[];
  description?: string;
}
