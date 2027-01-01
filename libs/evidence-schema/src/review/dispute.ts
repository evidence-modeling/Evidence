import { z } from 'zod';
import {
  AttributeNameSchema,
  DomainIdSchema,
} from '../primitives/identifiers.js';
import { isJsonValue } from '../json/json.js';
import { ReviewTextSchema, StoryReviewTargetSchema } from './shared.js';

const proofField = z.union([AttributeNameSchema, z.literal('asOf')]);
export const DisputeFieldTargetSchema = z.strictObject({
  targetStepRef: StoryReviewTargetSchema.required(),
  fieldName: proofField,
});

export const DisputePlaybackSchema = z.strictObject({
  type: z.literal('dispute_playback'),
  id: DomainIdSchema,
  title: ReviewTextSchema,
  challengerRole: ReviewTextSchema,
  claim: ReviewTextSchema,
  fieldTarget: DisputeFieldTargetSchema.optional(),
  evidenceChain: z
    .array(
      z.strictObject({
        stepRef: StoryReviewTargetSchema.required(),
        evidenceLabel: ReviewTextSchema,
        proofField,
        proofValue: z
          .unknown()
          .refine((value) => isJsonValue(value))
          .optional(),
        explanation: ReviewTextSchema,
      }),
    )
    .min(1),
  verdict: ReviewTextSchema,
  suggestedGapFix: ReviewTextSchema.optional(),
  status: z.enum(['pending_review', 'accepted', 'gap_reported']),
});
export type DisputePlayback = z.infer<typeof DisputePlaybackSchema>;
