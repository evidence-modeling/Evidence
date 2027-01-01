import { z } from 'zod';
import { JSON_VALUE_SCHEMAS, type ValueType } from '@evidence/schema';

export const HTTP_VALUE_SCHEMAS = {
  ...JSON_VALUE_SCHEMAS,
  timestamp: z.string(),
  date: z.string(),
  duration: z.string(),
} satisfies Record<ValueType, z.ZodType>;
