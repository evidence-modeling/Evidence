import { z } from 'zod';

export const ValueTypeSchema = z.enum([
  'bool',
  'int',
  'uint',
  'double',
  'decimal',
  'string',
  'bytes',
  'timestamp',
  'duration',
  'date',
  'money',
  'enum',
  'id',
  'list',
  'map',
  'dynamic',
]);
export const VALUE_TYPE_NAMES = ValueTypeSchema.options;
export type ValueType = z.infer<typeof ValueTypeSchema>;

export function isValueType(value: unknown): value is ValueType {
  return ValueTypeSchema.safeParse(value).success;
}

export const BindingCardinalitySchema = z.enum(['one', 'many']);
