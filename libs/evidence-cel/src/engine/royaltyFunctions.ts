import type { Environment } from '@marcbachmann/cel-js';
import { isRecord } from '@evidence/schema';
import { requireCelInt, requireDivisor } from './integerArithmetic.js';

const MAX_MINOR_UNITS = BigInt(Number.MAX_SAFE_INTEGER);
const BASIS_POINTS = 10_000n;

function cnyMinorUnits(value: unknown): bigint {
  const currency =
    value instanceof Map
      ? value.get('currency')
      : isRecord(value)
        ? value['currency']
        : undefined;
  if (currency !== 'CNY') throw new TypeError('Expected CNY money');
  const minor =
    value instanceof Map
      ? value.get('minorUnits')
      : (value as Record<string, unknown>)['minorUnits'];
  if (
    typeof minor === 'bigint' &&
    minor >= -MAX_MINOR_UNITS &&
    minor <= MAX_MINOR_UNITS
  )
    return minor;
  if (typeof minor === 'number' && Number.isSafeInteger(minor))
    return BigInt(minor);
  throw new RangeError('CNY minorUnits must be a safe integer');
}

function cnyResult(minor: bigint) {
  if (minor < -MAX_MINOR_UNITS || minor > MAX_MINOR_UNITS)
    throw new RangeError('CNY result exceeds safe integer range');
  return new Map<string, unknown>([
    ['currency', 'CNY'],
    ['minorUnits', minor],
  ]);
}

function cnySum(values: readonly unknown[]) {
  if (values.length === 0)
    throw new RangeError('Cannot sum an empty CNY collection');
  let total = 0n;
  for (const value of values) total += cnyMinorUnits(value);
  return cnyResult(total);
}

function cnyExactQuotient(minor: bigint, divisor: bigint) {
  if (minor % divisor !== 0n)
    throw new RangeError(
      'Fractional CNY minor unit requires a rounding agreement',
    );
  return cnyResult(minor / divisor);
}

function cnyMultiply(money: unknown, factor: unknown) {
  return cnyResult(cnyMinorUnits(money) * requireCelInt(factor));
}

function cnyPercentage(value: unknown, basisPoints: bigint) {
  if (
    typeof basisPoints !== 'bigint' ||
    basisPoints < 0n ||
    basisPoints > BASIS_POINTS
  )
    throw new RangeError(
      'Percentage requires integer basis points in 0..10000',
    );
  // The multiplication can exceed int64 even when the final amount fits in JSON.
  return cnyExactQuotient(cnyMinorUnits(value) * basisPoints, BASIS_POINTS);
}

function uniqueKeys(values: readonly string[]) {
  if (values.length === 0) return false;
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string' || value.trim() === '' || seen.has(value))
      return false;
    seen.add(value);
  }
  return true;
}

// Register the exact operations in both the CEL checker and the CEL evaluator.
export const royaltyFunctions: Parameters<
  Environment['registerFunction']
>[0][] = [
  {
    signature: 'cnyExact(map): map',
    handler: (money: unknown) => cnyResult(cnyMinorUnits(money)),
  },
  { signature: 'cnySum(list): map', handler: cnySum },
  {
    signature: 'cnyPercentage(map, int): map',
    handler: cnyPercentage,
  },
  {
    signature: 'cnyMin(map, map): map',
    handler: (left: unknown, right: unknown) => {
      const a = cnyMinorUnits(left),
        b = cnyMinorUnits(right);
      return cnyResult(a < b ? a : b);
    },
  },
  {
    signature: 'cnyAdd(map, map): map',
    handler: (left: unknown, right: unknown) =>
      cnyResult(cnyMinorUnits(left) + cnyMinorUnits(right)),
  },
  {
    signature: 'cnySubtract(map, map): map',
    handler: (left: unknown, right: unknown) =>
      cnyResult(cnyMinorUnits(left) - cnyMinorUnits(right)),
  },
  { signature: 'cnyMultiply(map, int): map', handler: cnyMultiply },
  {
    signature: 'cnyMultiply(int, map): map',
    handler: (factor: unknown, money: unknown) => cnyMultiply(money, factor),
  },
  {
    signature: 'cnyDivide(map, int): map',
    handler: (money: unknown, divisor: unknown) =>
      cnyExactQuotient(cnyMinorUnits(money), requireDivisor(divisor)),
  },
  {
    signature: 'uniqueKeys(list): bool',
    handler: uniqueKeys,
  },
  {
    signature: 'sameKeys(list, string): bool',
    handler: (values: readonly string[], expected: string) =>
      expected.trim() !== '' &&
      values.length !== 0 &&
      values.every((value) => value === expected),
  },
];
