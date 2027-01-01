import { z } from 'zod';
import { isRecord } from '../json/json.js';

// JSON Schema patterns cannot carry the case-insensitive flag. Accept both
// RFC 3339 separators without rewriting the caller's offset or precision.
const timestampPattern = new RegExp(
  z.regexes
    .datetime({ offset: true })
    .source.replace('T', '[Tt]')
    .replace('Z', '[Zz]'),
);
export const TimestampSchema = z
  .string()
  .regex(timestampPattern)
  .meta({ format: 'date-time' });

export const isTimestampText = (value: unknown): value is string =>
  typeof value === 'string' && TimestampSchema.safeParse(value).success;

const toUtcSeconds = (text: string): string | null => {
  if (!isTimestampText(text)) {
    return null;
  }

  const iso = new Date(text).toISOString();

  return `${iso.slice(0, 19)}Z`;
};

export const normalizeJsonValue = (value: unknown): unknown => {
  if (typeof value === 'string') {
    const normalized = toUtcSeconds(value);

    return normalized ?? value;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeJsonValue(item));
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        normalizeJsonValue(item),
      ]),
    );
  }

  return value;
};
