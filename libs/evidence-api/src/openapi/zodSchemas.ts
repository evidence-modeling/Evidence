import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { HTTP_VALUE_SCHEMAS } from '@evidence/delivery-contracts';
import { isValueType, type ValueType } from '@evidence/schema';
import type { SchemaObject } from 'openapi3-ts/oas31';
import { z } from 'zod';

extendZodWithOpenApi(z);
export { z };

const transportKeywords: Partial<Record<ValueType, SchemaObject>> = {
  bytes: { contentEncoding: 'base64' },
  timestamp: { format: 'date-time' },
  date: { format: 'date' },
  map: { additionalProperties: true },
};

export const valueSchemaFor = (
  valueType: string,
  metadata?: SchemaObject,
): z.ZodType<unknown> => {
  const type = isValueType(valueType) ? valueType : 'string';
  return HTTP_VALUE_SCHEMAS[type].clone().openapi({
    ...transportKeywords[type],
    ...metadata,
  });
};
