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

export const storyStepNotes = {
  group: StoryTextSchema.optional(),
  annotation: StoryTextSchema.optional(),
};

const narrativeActivity = z.strictObject({
  actor: StoryTextSchema,
  activity: StoryTextSchema,
  workObject: StoryTextSchema,
  recipient: StoryTextSchema.optional(),
  objectRef: EntityIdSchema.optional(),
});

export function storyActivityText({
  actor,
  recipient,
  activity,
  workObject,
}: z.infer<typeof narrativeActivity>): string {
  return `${actor}${recipient ? `向${recipient}` : ''}${activity}${workObject}`;
}

export const NarrativeStepSchema = z.strictObject({
  kind: z.literal('narrative'),
  id: StoryStepIdSchema,
  text: StorySourceTextSchema,
  activity: narrativeActivity.optional(),
  ...storyStepNotes,
});
