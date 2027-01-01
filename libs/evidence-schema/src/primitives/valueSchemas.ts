import { z } from 'zod';
import { TimestampSchema } from './timestamp.js';
import type { ValueType } from './valueTypes.js';

const integer = z.int();
const durationPattern =
  /^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:ns|us|µs|ms|s|m|h))+$/;

export const JSON_VALUE_SCHEMAS = {
  bool: z.boolean(),
  int: integer,
  uint: integer.nonnegative(),
  double: z.number(),
  decimal: z.number(),
  money: z.strictObject({
    minorUnits: integer,
    currency: z.string().min(1),
  }),
  string: z.string(),
  bytes: z.string(),
  date: z.iso.date(),
  timestamp: TimestampSchema,
  duration: z.string().regex(durationPattern),
  id: z.string(),
  enum: z.string(),
  list: z.array(z.unknown()),
  map: z.record(z.string(), z.unknown()),
  dynamic: z.unknown().refine((value) => value !== undefined),
} satisfies Record<ValueType, z.ZodType>;
