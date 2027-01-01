import { z } from 'zod';

export const StoryOperationSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create') }),
  z.strictObject({
    action: z.literal('read'),
    cardinality: z.enum(['one', 'many']),
  }),
  z.strictObject({
    action: z.literal('update'),
    mode: z.enum(['partial', 'full']),
  }),
  z.strictObject({ action: z.literal('delete') }),
]);
export type StoryOperation = z.infer<typeof StoryOperationSchema>;

export function isStoryNavigationRead(step: {
  operation: string;
  readKind?: string | undefined;
  halRel?: string | undefined;
}): boolean {
  return (
    step.operation === 'read' &&
    (step.readKind === 'async_poll_result' ||
      (step.readKind !== undefined && step.halRel !== undefined))
  );
}

export function expectedStoryRejectionStatus(step: {
  expect?: Readonly<Record<string, unknown>> | undefined;
}): number | undefined {
  const status = step.expect?.['$.status'];
  return typeof status === 'number' && status >= 400 ? status : undefined;
}
