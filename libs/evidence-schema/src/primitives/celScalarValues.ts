const INTEGER_TEXT = /^(?:0|-?[1-9][0-9]*)$/;
const INT64_MAX = '9223372036854775807';
const INT64_MIN_MAGNITUDE = '9223372036854775808';
const UINT64_MAX = '18446744073709551615';

export function isExactIntegerValue(
  value: unknown,
  unsigned: boolean,
): value is number | string {
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && (!unsigned || value >= 0);
  if (typeof value !== 'string' || !INTEGER_TEXT.test(value)) return false;
  const negative = value.startsWith('-');
  if (unsigned && negative) return false;
  const digits = negative ? value.slice(1) : value;
  const max = unsigned
    ? UINT64_MAX
    : negative
      ? INT64_MIN_MAGNITUDE
      : INT64_MAX;
  return (
    digits.length < max.length ||
    (digits.length === max.length && digits <= max)
  );
}

const CEL_DURATION_TEXT =
  /^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:ns|us|µs|ms|s|m|h))+$/u;

export function isCelDurationText(value: unknown): value is string {
  return typeof value === 'string' && CEL_DURATION_TEXT.test(value);
}
