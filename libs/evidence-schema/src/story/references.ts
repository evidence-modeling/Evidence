import { z } from 'zod';
import { EntityIdSchema } from '../primitives/identifiers.js';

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

export const StoryEntityRefSchema = z.union([
  EntityIdSchema,
  z
    .string()
    .regex(
      /^(?![0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$)[a-z0-9]+(?:-[a-z0-9]+)*$/u,
    ),
]);

export const StoryDependenciesSchema = z
  .array(StoryStepRefSchema)
  .refine((refs) => new Set(refs).size === refs.length, 'duplicate dependency');

export const StoryPathParametersSchema = z.record(
  z.string(),
  z
    .object({
      stepRef: StoryStepRefSchema,
      jsonpath: z.string().startsWith('$'),
    })
    .strict(),
);
