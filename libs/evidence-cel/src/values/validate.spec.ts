import { validateTypedValue } from './validate.js';

describe('CEL JSON typed values', () => {
  it('accepts generated UUID identities for every possible leading hex digit', () => {
    for (const prefix of '0123456789abcdef') {
      const uuid = `${prefix}1234567-1234-4234-8234-123456789abc`;
      expect(validateTypedValue(uuid, 'id')).toBeNull();
    }
    expect(validateTypedValue('1.invalid', 'id')).toBe(
      'must be a stable FM id',
    );
  });

  it.each([Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER])(
    'accepts safe money minor units %s',
    (minorUnits) => {
      expect(
        validateTypedValue({ currency: 'CNY', minorUnits }, 'money'),
      ).toBeNull();
    },
  );

  it.each([
    '123',
    Number.MIN_SAFE_INTEGER - 1,
    Number.MAX_SAFE_INTEGER + 1,
    1.5,
  ])('rejects invalid money minor units %s', (minorUnits) => {
    expect(validateTypedValue({ currency: 'CNY', minorUnits }, 'money')).toBe(
      'minorUnits must be a safe integer',
    );
  });

  it.each([
    ['int', 0],
    ['int', Number.MIN_SAFE_INTEGER],
    ['int', Number.MAX_SAFE_INTEGER],
    ['uint', 0],
    ['uint', Number.MAX_SAFE_INTEGER],
  ])('accepts %s value %s without precision loss', (type, value) => {
    expect(validateTypedValue(value, type)).toBeNull();
  });

  it.each([
    ['int', Number.MAX_SAFE_INTEGER + 1],
    ['int', Number.MIN_SAFE_INTEGER - 1],
    ['int', '10'],
    ['int', '-9223372036854775808'],
    ['int', '9223372036854775807'],
    ['int', Infinity],
    ['int', 1.5],
    ['int', '9223372036854775808'],
    ['int', '-9223372036854775809'],
    ['int', '1e3'],
    ['int', '1\n'],
    ['int', '01'],
    ['int', '+1'],
    ['int', '-0'],
    ['int', ''],
    ['int', true],
    ['int', 1n],
    ['uint', -1],
    ['uint', '0'],
    ['uint', '18446744073709551615'],
    ['uint', Number.MAX_SAFE_INTEGER + 1],
    ['uint', 1.5],
    ['uint', '-1'],
    ['uint', '18446744073709551616'],
  ])('rejects %s value %s outside the JSON integer contract', (type, value) => {
    expect(validateTypedValue(value, type)).not.toBeNull();
  });

  it.each([
    ['2024-02-29', true],
    ['2026-02-29', false],
    ['2026-04-31', false],
    ['2026-01', false],
    ['2026-01-15T12:30:00Z', false],
  ] as const)(
    'checks calendar dates without converting them to instants: %s',
    (date, valid) => {
      expect(validateTypedValue(date, 'date')).toBe(
        valid ? null : 'must be an ISO date',
      );
    },
  );

  it.each(['1ns', '1us', '1µs', '300ms', '-1.5h', '2h45m', '0.000000001s'])(
    'accepts native duration syntax %s',
    (value) => {
      expect(validateTypedValue(value, 'duration')).toBeNull();
    },
  );

  it.each(['', '1d', '1', 'seconds', '1s trailing', '1s\n', 's', '1hs', 1000])(
    'rejects invalid native duration %s',
    (value) => {
      expect(validateTypedValue(value, 'duration')).toBe(
        'must be a CEL duration string',
      );
    },
  );
});
