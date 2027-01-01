import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import { defineVocabulary } from './vocabulary.js';

const sample = defineVocabulary({
  first: { label: '第一个', rank: 1 },
  second: { label: '第二个', rank: 2 },
});

describe('vocabulary declaration', () => {
  it('preserves the declared order, literal ids and entry metadata', () => {
    expect(sample.ids).toEqual(['first', 'second']);
    expectTypeOf<z.infer<typeof sample.schema>>().toEqualTypeOf<
      'first' | 'second'
    >();
    expectTypeOf(sample.entries.first.rank).toEqualTypeOf<1>();
    expect(sample.labels).toEqual({ first: '第一个', second: '第二个' });
  });

  it.each(['third', 1, undefined, null])(
    'rejects unknown ids in guards and schemas: %s',
    (value) => {
      expect(sample.is(value)).toBe(false);
      expect(sample.schema.safeParse(value).success).toBe(false);
    },
  );

  it('only accepts Object.prototype names when explicitly declared', () => {
    for (const id of Object.getOwnPropertyNames(Object.prototype)) {
      expect(sample.is(id)).toBe(false);
      expect(sample.schema.safeParse(id).success).toBe(false);
      const own = defineVocabulary({ [id]: { label: id } });
      expect(own.is(id)).toBe(true);
      expect(own.schema.parse(id)).toBe(id);
      expect(own.labels[id]).toBe(id);
    }
  });
});
