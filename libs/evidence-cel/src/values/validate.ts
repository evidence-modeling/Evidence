import {
  DOMAIN_ID_PATTERN,
  EntityIdSchema,
  isCelDurationText,
  JSON_VALUE_SCHEMAS,
  isRecord,
  isTimestampText,
} from '@evidence/schema';

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function readFloatingPoint(value: unknown): number | string {
  if (typeof value === 'number')
    return Number.isFinite(value) ? value : 'must be finite';
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return 'must be numeric or a decimal string';
}

export const validateTypedValue = (
  value: unknown,
  valueType: string,
): string | null => {
  switch (valueType) {
    case 'bool':
      return typeof value === 'boolean' ? null : 'must be a boolean';
    case 'int':
      return JSON_VALUE_SCHEMAS.int.safeParse(value).success
        ? null
        : 'must be a safe integer';
    case 'uint':
      return JSON_VALUE_SCHEMAS.uint.safeParse(value).success
        ? null
        : 'must be a non-negative safe integer';
    case 'double':
    case 'decimal': {
      const result = readFloatingPoint(value);
      return typeof result === 'string' ? result : null;
    }
    case 'string':
    case 'bytes':
    case 'enum':
      return typeof value === 'string' ? null : 'must be a string';
    case 'timestamp':
      return isTimestampText(value) ? null : 'must be an RFC 3339 timestamp';
    case 'date':
      return typeof value === 'string' && ISO_DATE_PATTERN.test(value)
        ? null
        : 'must be an ISO date';
    case 'duration':
      return isCelDurationText(value) ? null : 'must be a CEL duration string';
    case 'id':
      return typeof value === 'string' &&
        (DOMAIN_ID_PATTERN.test(value) ||
          EntityIdSchema.safeParse(value).success)
        ? null
        : 'must be a stable FM id';
    case 'list':
      return Array.isArray(value) ? null : 'must be a list';
    case 'map':
      return isRecord(value) ? null : 'must be an object';
    case 'money': {
      if (!isRecord(value)) {
        return 'must be an object with minorUnits and currency';
      }
      if (!JSON_VALUE_SCHEMAS.int.safeParse(value['minorUnits']).success) {
        return 'minorUnits must be a safe integer';
      }
      if (
        typeof value['currency'] !== 'string' ||
        value['currency'].length === 0
      ) {
        return 'currency must be a non-empty string';
      }

      return null;
    }
    default:
      return null;
  }
};
