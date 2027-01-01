import { z } from 'zod';

const CEL_DURATION_TEXT =
  /^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:ns|us|µs|ms|s|m|h))+$/u;

export const DurationSchema = z.string().regex(CEL_DURATION_TEXT);

export function isCelDurationText(value: unknown): value is string {
  return DurationSchema.safeParse(value).success;
}
