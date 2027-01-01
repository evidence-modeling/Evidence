import { expect, it } from 'vitest';
import {
  formatBusinessQuantity,
  formatBusinessTimestamp,
} from './businessQuantity.js';

it('formats safe integer cents without interpreting text as an amount', () => {
  const field = {
    name: 'amount',
    label: '金额',
    meaning: '单位为人民币分',
    valueType: 'int',
    required: true,
  } as const;
  expect(formatBusinessQuantity(field, Number.MAX_SAFE_INTEGER)).toBe(
    '90,071,992,547,409.91元',
  );
  expect(formatBusinessQuantity(field, '123')).toBeUndefined();
  expect(
    formatBusinessQuantity(field, Number.MAX_SAFE_INTEGER + 1),
  ).toBeUndefined();
});

it.each([
  ['2026-06-01T10:16:00+08:00', '2026年6月1日 10:16（UTC+08:00）'],
  [
    '2026-06-01T00:15:01.002030-03:30',
    '2026年6月1日 00:15:01.002030（UTC-03:30）',
  ],
  ['2026-06-01T00:15:00Z', '2026年6月1日 00:15（UTC+00:00）'],
  ['2026-06-01', undefined],
  ['2026-06-01T10:16:00', undefined],
])('preserves the timestamp offset and precision for %s', (raw, localized) => {
  expect(formatBusinessTimestamp(raw)).toBe(localized);
});
