import { z } from 'zod';
import { DomainIdSchema } from '../primitives/identifiers.js';
import { StoryTargetIdSchema } from '../story/references.js';

export const ReviewTextSchema = z.string().trim().min(1);
export const StoryReviewTargetSchema = z.strictObject({
  storyId: DomainIdSchema,
  stepId: StoryTargetIdSchema.optional(),
});
