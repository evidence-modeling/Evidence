import { z } from 'zod';
import {
  EntityIdSchema,
  JsonObjectSchema,
  StoryStepIdSchema,
  TimestampSchema,
} from '@evidence/schema';

export const StoryDeniedActorsSchema = z
  .array(EntityIdSchema)
  .refine((ids) => new Set(ids).size === ids.length, 'Duplicate denied actor');

export const storyOperationFields = {
  id: StoryStepIdSchema,
  actorRef: EntityIdSchema,
  objectRef: EntityIdSchema,
  asOf: TimestampSchema.optional(),
  expect: JsonObjectSchema.optional(),
  deniedActorRefs: StoryDeniedActorsSchema.optional(),
};

export const StoryInputSlotSchema = z.strictObject({
  id: StoryStepIdSchema,
  entityRef: EntityIdSchema,
  sourceId: StoryStepIdSchema.optional(),
});
export type StoryInputSlot = z.infer<typeof StoryInputSlotSchema>;
