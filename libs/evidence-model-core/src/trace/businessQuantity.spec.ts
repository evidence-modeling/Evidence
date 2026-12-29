import { expect, it } from 'vitest';
import { formatBusinessTimestamp } from './businessQuantity.js';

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
