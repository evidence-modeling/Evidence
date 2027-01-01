import {
  isRecord,
  NarrativeStepSchema,
  storyActivityText,
  StorySchema,
  StoryStepIdSchema,
  type Story,
  type StoryContent,
} from '@evidence/schema';
import { z } from 'zod';

const { activity, group, annotation } = NarrativeStepSchema.shape;
const legacyActivity = activity.unwrap().extend({
  id: StoryStepIdSchema,
  afterStepId: StoryStepIdSchema.optional(),
  group,
  annotation,
});
const legacyStory = StorySchema.safeExtend({
  storytelling: z.strictObject({
    granularity: z.enum(['overview', 'detail']).optional(),
    activities: z.array(legacyActivity).optional(),
    steps: z
      .array(z.strictObject({ stepId: StoryStepIdSchema, group, annotation }))
      .optional(),
  }),
}).transform(({ storytelling, ...story }, ctx): Story => {
  const { activities = [], steps = [] } = storytelling;
  if (!activities.length && !steps.length) return story;
  const anchors = new Map<string, StoryContent>();
  for (const scene of story.scenes)
    for (const step of scene.steps) anchors.set(step.id, step);

  const noted = new Set<string>();
  for (const [index, note] of steps.entries()) {
    const step = anchors.get(note.stepId);
    const path = ['storytelling', 'steps', index];
    if (!step || noted.has(note.stepId)) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'stepId'],
        message: step
          ? `Duplicate step note: ${note.stepId}`
          : `Unknown step: ${note.stepId}`,
      });
      continue;
    }
    noted.add(note.stepId);
    for (const field of ['group', 'annotation'] as const) {
      if (note[field] === undefined) continue;
      if (step[field] !== undefined && step[field] !== note[field])
        ctx.addIssue({
          code: 'custom',
          path: [...path, field],
          message: `Conflicting ${field} on step: ${note.stepId}`,
        });
      else step[field] = note[field];
    }
  }

  if (!activities.length) return story;
  // Activity IDs used to live in a separate namespace. Never rename a step
  // or claim the ID of a later activity when resolving a collision.
  const reserved = new Set<string>();
  for (const [index, { id }] of activities.entries()) {
    if (reserved.has(id))
      ctx.addIssue({
        code: 'custom',
        path: ['storytelling', 'activities', index, 'id'],
        message: `Duplicate activity: ${id}`,
      });
    reserved.add(id);
  }
  const used = new Set(anchors.keys());
  for (const fixture of story.fixtures ?? []) used.add(fixture.id);
  const insertions = new Map<string | undefined, StoryContent[]>();
  for (const [index, item] of activities.entries()) {
    const { id, afterStepId, group, annotation, ...activity } = item;
    if (afterStepId !== undefined && !anchors.has(afterStepId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['storytelling', 'activities', index, 'afterStepId'],
        message: `Unknown step: ${afterStepId}`,
      });
      continue;
    }
    let stepId = id;
    if (used.has(id) || id.startsWith('input.')) {
      const base = `activity-${id}`;
      stepId = base;
      let suffix = 2;
      while (used.has(stepId) || reserved.has(stepId))
        stepId = `${base}-${suffix++}`;
    }
    used.add(stepId);
    const bucket = insertions.get(afterStepId) ?? [];
    bucket.push({
      kind: 'narrative',
      id: stepId,
      text: storyActivityText(activity),
      activity,
      ...(group !== undefined && { group }),
      ...(annotation !== undefined && { annotation }),
    });
    insertions.set(afterStepId, bucket);
  }
  for (const [index, scene] of story.scenes.entries()) {
    const ordered: StoryContent[] =
      (index === 0 && insertions.get(undefined)) || [];
    for (const step of scene.steps) {
      ordered.push(step);
      const after = insertions.get(step.id);
      if (after) ordered.push(...after);
    }
    scene.steps = ordered;
  }
  return story;
});

export function migrateStorytelling(stories: Story[], prefix: string[] = []) {
  let migrated: Story[] | undefined;
  for (const [index, story] of stories.entries()) {
    if (!isRecord(story) || !('storytelling' in story)) continue;
    const result = legacyStory.safeParse(story);
    if (!result.success)
      throw new z.ZodError(
        result.error.issues.map((issue) => ({
          ...issue,
          path: [...prefix, index, ...issue.path],
        })),
      );
    (migrated ??= stories.slice())[index] = result.data;
  }
  return migrated ?? stories;
}
