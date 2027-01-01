import { z } from 'zod';
import { isRecord } from '../json/json.js';

export const TimestampSchema = z.iso
  .datetime({ offset: true })
  .regex(/T\d{2}:\d{2}:\d{2}/, 'timestamp must include seconds');

export const isTimestampText = (value: unknown): value is string =>
  typeof value === 'string' &&
  TimestampSchema.safeParse(value.toUpperCase()).success;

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
