import isEqualWith from 'lodash-es/isEqualWith.js';
import { z } from 'zod';

export const isJsonValue = (
  value: unknown,
  ancestors = new Set<object>(),
): boolean => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || ancestors.has(value)) return false;
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    return false;
  ancestors.add(value);
  const valid = Object.values(value).every((child) =>
    isJsonValue(child, ancestors),
  );
  ancestors.delete(value);
  return valid;
};

export const JsonObjectSchema = z
  .unknown()
  .refine(
    (value): value is Record<string, unknown> =>
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      isJsonValue(value),
    'must be a JSON object containing only finite, acyclic JSON values',
  )
  .meta({ type: 'object' });

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasWrapperMarker = (value: unknown) =>
  isRecord(value) && Object.hasOwn(value, '__wrapped__');
const sortedEntries = (value: Record<string, unknown>) =>
  Object.keys(value)
    .sort()
    .map((key) => [key, value[key]]);

export const equalJsonData = (left: unknown, right: unknown): boolean =>
  isEqualWith(left, right, (a: unknown, b: unknown) => {
    if (!hasWrapperMarker(a) && !hasWrapperMarker(b)) return undefined;
    return (
      isRecord(a) &&
      isRecord(b) &&
      equalJsonData(sortedEntries(a), sortedEntries(b))
    );
  });
