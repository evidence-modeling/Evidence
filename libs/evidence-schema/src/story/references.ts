import { z } from 'zod';

export const canonicalStepRef = (storyId: string, stepRef: string): string =>
  stepRef.includes('#') ? stepRef : `${storyId}#${stepRef}`;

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
