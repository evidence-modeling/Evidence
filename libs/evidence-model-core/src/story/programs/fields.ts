import { z } from 'zod';
import { EntityIdSchema, StoryStepIdSchema } from '@evidence/schema';

export const StoryDeniedActorsSchema = z
  .array(EntityIdSchema)
  .refine((ids) => new Set(ids).size === ids.length, 'Duplicate denied actor');

export const StoryInputSlotSchema = z.strictObject({
  id: StoryStepIdSchema,
  entityRef: EntityIdSchema,
  sourceId: StoryStepIdSchema.optional(),
});
export type StoryInputSlot = z.infer<typeof StoryInputSlotSchema>;
