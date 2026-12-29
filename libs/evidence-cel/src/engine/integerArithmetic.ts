const MIN_CEL_INT = -(1n << 63n);
const MAX_CEL_INT = (1n << 63n) - 1n;

export function requireCelInt(value: unknown): bigint {
  if (typeof value !== 'bigint') throw new TypeError('Expected CEL int');
  if (value < MIN_CEL_INT || value > MAX_CEL_INT)
    throw new RangeError('CEL int overflow: exceeds signed 64-bit range');
  return value;
}

export function requireDivisor(value: unknown): bigint {
  const divisor = requireCelInt(value);
  if (divisor === 0n) throw new RangeError('division by zero');
  return divisor;
}

export function intDivide(left: unknown, right: unknown): bigint {
  // BigInt truncates toward zero; the signed minimum divided by -1 overflows.
  return requireCelInt(requireCelInt(left) / requireDivisor(right));
}
