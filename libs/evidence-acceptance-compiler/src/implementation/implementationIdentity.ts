import { z } from 'zod';
import { name } from '../suiteProtocol.js';
export const implementationSliceKeySchema = z
  .string()
  .regex(/^cap-[a-z0-9-]{1,40}-[0-9a-f]{64}$/);
export const implementationOccurrenceSchema = z.strictObject({
  flowId: name,
  occurrenceId: name,
});
export const implementationSourceLocationSchema = z.strictObject({
  file: z.string().regex(
    // eslint-disable-next-line no-control-regex
    /^(?:(?!\.)[^/\\:\x00-\x1f\x7f]+\/)+(?!\.)[^/\\:\x00-\x1f\x7f]+\.json(?![\s\S])/,
  ),
  pointer: z.string().regex(/^#(?:\/(?:[^~#]|~[01])*)?$/),
});

export type ImplementationOccurrence = z.infer<
  typeof implementationOccurrenceSchema
>;

export const implementationOccurrenceKey = ({
  flowId,
  occurrenceId,
}: ImplementationOccurrence) => JSON.stringify([flowId, occurrenceId]);
