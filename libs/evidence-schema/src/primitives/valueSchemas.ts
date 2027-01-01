import { z } from 'zod';

export const JSON_VALUE_SCHEMAS = {
  bool: z.boolean(),
  double: z.number(),
  decimal: z.number(),
  money: z.strictObject({
    minorUnits: z.number().int(),
    currency: z.string().min(1),
  }),
  string: z.string(),
  bytes: z.string(),
  id: z.string(),
  enum: z.string(),
  list: z.array(z.unknown()),
  map: z.record(z.string(), z.unknown()),
  dynamic: z.unknown().refine((value) => value !== undefined),
};
