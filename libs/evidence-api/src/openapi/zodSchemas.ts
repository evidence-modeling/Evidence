import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import {
  isValueType,
  JSON_VALUE_SCHEMAS,
  type ValueType,
} from '@evidence/schema';
import type { SchemaObject } from 'openapi3-ts/oas31';
import { z } from 'zod';

extendZodWithOpenApi(z);
export { z };

const transportKeywords: Partial<Record<ValueType, SchemaObject>> = {
  bytes: { contentEncoding: 'base64' },
  timestamp: { format: 'date-time' },
  map: { additionalProperties: true },
};

export const valueSchemaFor = (
  valueType: string,
  metadata?: SchemaObject,
): z.ZodType<unknown> => {
  const type = isValueType(valueType) ? valueType : 'string';
  return JSON_VALUE_SCHEMAS[type].clone().openapi({
    ...transportKeywords[type],
    ...metadata,
  });
};
