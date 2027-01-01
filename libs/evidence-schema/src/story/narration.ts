import { z } from 'zod';
import { EntityIdSchema } from '../primitives/identifiers.js';
import { StoryStepIdSchema } from './references.js';

const nonBlank = /\S/u;
export const StorySourceTextSchema = z.string().regex(nonBlank);
export const StoryTextSchema = z
  .string()
  .regex(nonBlank, 'must be a non-empty string');
export const StoryNarrationSchema = StoryTextSchema.describe(
  '首稿用一句自然中文写本步进展，可沿用明确的指代。样本数值与时标写入 values 和 asOf。审阅修订时按需补充直接相关的单据、角色或关键数值。不提内部 role.domain 实现角色或计算动作。',
);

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
