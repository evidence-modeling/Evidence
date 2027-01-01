import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from '@asteasolutions/zod-to-openapi';
import { VALUE_TYPE_NAMES } from '@evidence/schema';
import { compileSchema } from '../schemas/jsonSchema.js';
import { valueSchemaFor, z } from './zodSchemas.js';

it('projects unambiguous JSON scalar and object constraints', () => {
  const registry = new OpenAPIRegistry();
  for (const type of VALUE_TYPE_NAMES)
    registry.register(type, valueSchemaFor(type));
  registry.register(
    'requiredDynamic',
    z.object({ value: valueSchemaFor('dynamic') }),
  );
  const schemas = new OpenApiGeneratorV31(
    registry.definitions,
  ).generateComponents().components?.schemas;
  expect(schemas).toBeDefined();
  const check = (key: string, valid: unknown[], invalid: unknown[]) => {
    const { validate } = compileSchema(schemas![key]);
    for (const value of valid) expect(validate(value), key).toBe(true);
    for (const value of invalid) expect(validate(value), key).toBe(false);
  };
  check('int', [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER], ['-1', 1.5]);
  check('uint', [Number.MAX_SAFE_INTEGER, 0], [-1, '1']);
  expect(schemas!.int).toEqual({ type: 'integer' });
  expect(schemas!.uint).toEqual({ type: 'integer', minimum: 0 });
  for (const type of ['int', 'uint', 'money']) {
    const schema = valueSchemaFor(type);
    for (const amount of [
      '123',
      Number.MAX_SAFE_INTEGER + 1,
      Number.MIN_SAFE_INTEGER - 1,
    ]) {
      const value =
        type === 'money' ? { minorUnits: amount, currency: 'CNY' } : amount;
      expect(schema.safeParse(value).success).toBe(false);
    }
  }
  expect(schemas!.bytes).toEqual({ type: 'string', contentEncoding: 'base64' });
  check('decimal', [1.5], ['1.5']);
  check(
    'money',
    [{ minorUnits: 1, currency: 'CNY' }],
    [
      { minorUnits: 1, currency: '' },
      { minorUnits: 1, currency: 'CNY', note: 'extra' },
    ],
  );
  expect(schemas!.date).toMatchObject({ type: 'string', format: 'date' });
  expect(schemas!.timestamp).toMatchObject({
    type: 'string',
    format: 'date-time',
  });
  check(
    'date',
    ['2024-02-29'],
    ['2026-02-29', '2026-04-31', '2026-01', '2026-01-01T00:00:00Z'],
  );
  check(
    'timestamp',
    ['2026-11-27T12:00:00+08:00', '2024-02-29t12:00:00.123z'],
    [
      '2026-11-27',
      '2026-11-27T12:00Z',
      '2026-11-27T12:00:00',
      '2026-11-27T12:00:00+24:00',
      '2026-11-27 12:00:00Z',
      '2026-02-29T12:00:00Z',
    ],
  );
  check(
    'duration',
    ['1ns', '1µs', '1h30m', '-0.25s'],
    ['1 day', 'PT1H', '30', '1s trailing', 3600],
  );
  check('list', [[null, 'a', { nested: true }]], [1]);
  check('map', [{ key: ['a'] }], [null, []]);
  check('requiredDynamic', [{ value: null }, { value: ['a'] }], [{}]);
});
