import type { ValueType } from '@evidence/schema';
import { Duration, UnsignedInt, parse } from '@marcbachmann/cel-js/evaluator';
import { readFloatingPoint, validateTypedValue } from './validate.js';

export const CEL_TYPE_NAMES: Record<ValueType, string> = {
  bool: 'bool',
  int: 'int',
  uint: 'uint',
  double: 'double',
  decimal: 'double',
  string: 'string',
  bytes: 'string',
  timestamp: 'google.protobuf.Timestamp',
  duration: 'google.protobuf.Duration',
  date: 'string',
  money: 'map',
  enum: 'string',
  id: 'string',
  list: 'list',
  map: 'map',
  dynamic: 'dyn',
};

const parseDuration = parse('duration(value)');

export function prepareTypedValue(
  value: unknown,
  type: string,
  label: string,
): unknown {
  if (type === 'double' || type === 'decimal') {
    const result = readFloatingPoint(value);
    if (typeof result === 'string') throw new Error(`${label} ${result}`);
    return result;
  }
  const problem = validateTypedValue(value, type);
  if (problem !== null) throw new Error(`${label} ${problem}`);
  if (type === 'timestamp') return new Date(value as string);
  if (type === 'duration') return parseDuration({ value });
  if (type === 'int') return BigInt(value as number);
  if (type === 'uint') return new UnsignedInt(BigInt(value as number));
  return value !== null && typeof value === 'object'
    ? structuredClone(value)
    : value;
}

function durationToJson(value: Duration): string {
  const totalNanos = value.seconds * 1_000_000_000n + BigInt(value.nanos);
  const negative = totalNanos < 0n;
  const magnitude = negative ? -totalNanos : totalNanos;
  const seconds = magnitude / 1_000_000_000n;
  const nanos = magnitude % 1_000_000_000n;
  const fraction =
    nanos === 0n ? '' : `.${String(nanos).padStart(9, '0').replace(/0+$/, '')}`;
  return `${negative ? '-' : ''}${seconds}${fraction}s`;
}

export const celValueToJson = (value: unknown): unknown => {
  if (value instanceof Date) return `${value.toISOString().slice(0, 19)}Z`;
  if (value instanceof Duration) return durationToJson(value);
  if (value instanceof UnsignedInt) return celValueToJson(value.value);
  if (typeof value === 'bigint') {
    const number = Number(value);
    if (!Number.isSafeInteger(number))
      throw new RangeError('CEL integer result exceeds the safe integer range');
    return number;
  }
  if (Array.isArray(value)) return value.map(celValueToJson);
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value].map(([key, item]) => [
        String(celValueToJson(key)),
        celValueToJson(item),
      ]),
    );
  }
  if (value instanceof Uint8Array) {
    return btoa(
      Array.from(value, (byte) => String.fromCharCode(byte)).join(''),
    );
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, celValueToJson(item)]),
    );
  }
  return value;
};
