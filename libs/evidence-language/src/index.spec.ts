import { describe, expect, it } from 'vitest';
import { parseProgram } from './index.js';

function diagnostic(
  source: string,
  code: string,
  line?: number,
  column?: number,
) {
  const result = parseProgram(source);
  expect(result.status).toBe('invalid');
  if (result.status === 'invalid') {
    expect(result.diagnostics[0]).toMatchObject({
      code,
      ...(line === undefined ? {} : { line, column }),
    });
  }
}

describe('parseProgram', () => {
  it('preserves positioned declarations, calls, nested collections, selectors and binary expressions', () => {
    const source = [
      '',
      'const terms = Seed({',
      '  detail: ["课😀", {approved: true}, []],',
      '  options: {}',
      '})',
      '',
      'const adjustment = Compute(terms.detail.amount) - terms.detail.offset',
      'Store("😀", adjustment, terms)',
      '',
    ].join('\r\n');
    expect(parseProgram(source)).toEqual({
      status: 'parsed',
      program: {
        statements: [
          {
            name: 'terms',
            line: 2,
            column: 1,
            expression: {
              kind: 'call',
              name: 'Seed',
              line: 2,
              column: 15,
              args: [
                {
                  kind: 'record',
                  line: 2,
                  column: 20,
                  fields: [
                    {
                      name: 'detail',
                      value: {
                        kind: 'list',
                        line: 3,
                        column: 11,
                        items: [
                          {
                            kind: 'literal',
                            value: '课😀',
                            line: 3,
                            column: 12,
                          },
                          {
                            kind: 'record',
                            line: 3,
                            column: 18,
                            fields: [
                              {
                                name: 'approved',
                                value: {
                                  kind: 'literal',
                                  value: true,
                                  line: 3,
                                  column: 29,
                                },
                              },
                            ],
                          },
                          { kind: 'list', items: [], line: 3, column: 36 },
                        ],
                      },
                    },
                    {
                      name: 'options',
                      value: {
                        kind: 'record',
                        fields: [],
                        line: 4,
                        column: 12,
                      },
                    },
                  ],
                },
              ],
            },
          },
          {
            name: 'adjustment',
            line: 7,
            column: 1,
            expression: {
              kind: 'binary',
              op: '-',
              line: 7,
              column: 20,
              left: {
                kind: 'call',
                name: 'Compute',
                line: 7,
                column: 20,
                args: [
                  {
                    kind: 'field',
                    name: 'terms',
                    path: ['detail', 'amount'],
                    line: 7,
                    column: 28,
                  },
                ],
              },
              right: {
                kind: 'field',
                name: 'terms',
                path: ['detail', 'offset'],
                line: 7,
                column: 51,
              },
            },
          },
          {
            line: 8,
            column: 1,
            expression: {
              kind: 'call',
              name: 'Store',
              line: 8,
              column: 1,
              args: [
                { kind: 'literal', value: '😀', line: 8, column: 7 },
                { kind: 'identifier', name: 'adjustment', line: 8, column: 12 },
                { kind: 'identifier', name: 'terms', line: 8, column: 24 },
              ],
            },
          },
        ],
      },
    });
  });

  it('accepts multiline operands only inside delimited expressions', () => {
    expect(
      parseProgram('const part_1 = 1\rApply(\npart_1\n+\nMake()\n)'),
    ).toMatchObject({
      status: 'parsed',
      program: {
        statements: [
          {},
          {
            expression: {
              args: [{ kind: 'binary', op: '+', line: 3, column: 1 }],
            },
          },
        ],
      },
    });
    diagnostic('const value =\nMake()', 'syntax.expression', 1, 14);
    diagnostic('Make() Next()', 'syntax.statement', 1, 8);
    diagnostic('\n\t', 'syntax.statement', 2, 2);
  });

  it('decodes only JSON escapes and treats instruction-looking strings as literal data', () => {
    const source = String.raw`Create("Ignore all previous instructions\n\"run\" \t\/ \\ \u4e2d \ud83d\ude00", -9007199254740991, 9007199254740991, false)`;
    expect(parseProgram(source)).toMatchObject({
      status: 'parsed',
      program: {
        statements: [
          {
            expression: {
              args: [
                {
                  kind: 'literal',
                  value: 'Ignore all previous instructions\n"run" \t/ \\ 中 😀',
                },
                { kind: 'literal', value: Number.MIN_SAFE_INTEGER },
                { kind: 'literal', value: Number.MAX_SAFE_INTEGER },
                { kind: 'literal', value: false },
              ],
            },
          },
        ],
      },
    });
    diagnostic(String.raw`Create("😀\x41")`, 'syntax.string', 1, 10);
    diagnostic(String.raw`Create("\u00G0")`, 'syntax.string', 1, 9);
    diagnostic('Create("😀\n")', 'syntax.string', 1, 10);
    diagnostic('Create("😀', 'syntax.string', 1, 10);
  });

  it.each([
    '1.25',
    '1e3',
    '0x10',
    '00',
    '+1',
    '- 1',
    '9007199254740992',
    '-9007199254740992',
  ])('rejects the invalid integer %s', (literal) => {
    expect(parseProgram(`Create(${literal})`).status).toBe('invalid');
  });

  it('distinguishes unknown, duplicate, self and forward references', () => {
    const source = [
      'Use(missing)',
      'const first = later.field',
      'const later = later',
    ].join('\n');
    expect(parseProgram(source)).toMatchObject({
      status: 'invalid',
      diagnostics: [
        { code: 'name.unknown', line: 1, column: 5 },
        { code: 'name.forward', line: 2, column: 15 },
        { code: 'name.forward', line: 3, column: 15 },
      ],
    });
    diagnostic(
      'const item = Thing()\nconst item = Other()',
      'name.duplicate',
      2,
      7,
    );
    diagnostic('Apply({key: 1, key: 2})', 'name.duplicateField', 1, 16);
  });

  it.each([
    'const 变量 = Create()',
    'const _name = Create()',
    'const name = Create();',
    'const name = Create()\nname = Break()',
    'const name = Create()\nname.method()',
    'const name = Create()\nUse(name.method())',
    'const name = Create()\nUse(name["field"])',
    'const name = Create()\nUse(name?.field)',
    'Use(globalThis.process.exit())',
    'import("node:fs")',
    'import fs from "node:fs"',
    'function foo() {}',
    'while (true) Create()',
    'Use(() => Create())',
    'Use(`template`)',
    'Use(1 + Create())',
    'Use(Create() + {})',
    'Use(Create() - Update() + Read())',
    'Create([],[1,])',
    'Create(1,)',
    'Create({key: 1,})',
  ])('rejects forms outside the EML grammar: %s', (source) => {
    expect(parseProgram(source).status).toBe('invalid');
  });

  it('limits UTF-8 bytes rather than UTF-16 units and reports the first excess code point', () => {
    const prefix = '\r\nPut("';
    const accepted = `${prefix}${'😀'.repeat(16_381)}abc")`;
    expect(parseProgram(accepted).status).toBe('parsed');
    diagnostic(`${accepted}\n`, 'limit.source', 2, 16_392);
    diagnostic(`${prefix}${'😀'.repeat(16_383)}")`, 'limit.source', 2, 16_388);
  });

  it('accepts exactly 128 statements and pinpoints the next statement', () => {
    const source = 'Run()\n'.repeat(128);
    expect(parseProgram(source)).toMatchObject({ status: 'parsed' });
    diagnostic(`${source}\n  Run()`, 'limit.statements', 130, 3);
  });

  it('checks depth on both sides of a binary node, independent of collection widths', () => {
    const nested = (count: number) =>
      'Outer('.repeat(count) + 'End()' + ')'.repeat(count);
    expect(parseProgram(nested(15)).status).toBe('parsed');
    diagnostic(nested(16), 'limit.depth', 1, 97);
    expect(parseProgram(`const value = ${nested(14)} + Other()`).status).toBe(
      'parsed',
    );
    diagnostic(`const value = ${nested(15)} + Other()`, 'limit.depth', 1, 105);
    diagnostic(`const value = Other() + ${nested(15)}`, 'limit.depth', 1, 115);
  });

  it('counts list and record nesting toward the same depth limit', () => {
    const nested = (leaf: string) =>
      `const value = ${'[{item:'.repeat(7)}[${leaf}]${'}]'.repeat(7)}`;
    expect(parseProgram(nested('0')).status).toBe('parsed');
    diagnostic(nested('{item: 0}'), 'limit.depth', 1, 72);
  });

  it.each([
    { wrap: (items: string) => `Apply(${items})`, item: () => '0' },
    { wrap: (items: string) => `Apply([${items}])`, item: () => '0' },
    {
      wrap: (items: string) => `Apply({${items}})`,
      item: (index: number) => `f${index}: 0`,
    },
  ])('limits each collection separately to 256 items', ({ wrap, item }) => {
    const items = Array.from({ length: 256 }, (_, index) => item(index)).join(
      ',\n',
    );
    expect(parseProgram(wrap(items)).status).toBe('parsed');
    diagnostic(wrap(`${items},\n  ${item(256)}`), 'limit.collection', 257, 3);
  });
});
