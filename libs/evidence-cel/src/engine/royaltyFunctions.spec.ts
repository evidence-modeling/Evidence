import { expect, it } from 'vitest';
import {
  createEmptyDomainModel,
  type AttributeAST,
  type RuleAST,
} from '@evidence/schema';
import { analyzeRule } from '../analysis/ruleTypeCheck.js';
import { evaluateRuleOnExample } from './exampleEvaluator.js';

const asOf = '2026-09-02T00:00:00Z';
const contextRef = '5dd237a9-522f-5abd-aa26-5faf5610fba9';
const receiptRef = '186b3e07-8be8-5cea-ad93-f899c416d066';
const termsRef = '6f95bdde-3c9e-530c-a110-0eb3b699638a';
const attribute = (
  name: string,
  valueType: AttributeAST['valueType'],
): AttributeAST => ({
  name,
  label: name,
  meaning: name,
  valueType,
  required: true,
});
const model = createEmptyDomainModel();
const common = {
  type: 'entity',
  category: 'evidence',
  kind: 'fulfillment_confirmation',
  contextRef,
} as const;
model.entities.push(
  {
    ...common,
    id: receiptRef,
    key: 'receipt',
    name: 'Receipt',
    label: 'Receipt',
    attributes: [
      attribute('amount', 'money'),
      attribute('course', 'string'),
      attribute('transaction', 'string'),
      attribute('confirmed_at', 'timestamp'),
    ],
  },
  {
    ...common,
    id: termsRef,
    key: 'terms',
    name: 'Terms',
    label: 'Terms',
    attributes: [
      attribute('basis_points', 'int'),
      attribute('remaining', 'money'),
      attribute('course', 'string'),
    ],
  },
);
const cny = (minorUnits: number) => ({ currency: 'CNY', minorUnits });
const receipt = (minor: number, transaction: string) => ({
  amount: cny(minor),
  course: 'course-a',
  transaction,
  confirmed_at: asOf,
});
const terms = { basis_points: 3000, remaining: cny(1500), course: 'course-a' };
const bindings = {
  receipts: { ref: receiptRef, cardinality: 'many' },
  terms: { ref: termsRef },
} as const;
const base = {
  type: 'rule',
  id: 'rule.royalty',
  label: 'Royalty',
  description: 'Royalty',
  contextRef,
} as const;
const revenue = 'cnySum(receipts.map(item, item.amount))';
const earned = `cnyPercentage(${revenue}, terms.basis_points)`;
const offset = `cnyMin(${earned}, terms.remaining)`;
const formulas = [
  revenue,
  earned,
  offset,
  `cnySubtract(${earned}, ${offset})`,
  `cnySubtract(terms.remaining, ${offset})`,
];
const derivation = (expression: string): RuleAST => ({
  ...base,
  bindings,
  expression,
  kind: 'derivation',
  target: { entityRef: termsRef, attribute: 'remaining' },
  resultType: 'money',
});

it.each([
  { amounts: [3900, 3900], expected: [7800, 2340, 1500, 840, 0] },
  { amounts: [3900], expected: [3900, 1170, 1170, 0, 330] },
  { amounts: [3900, 2900], expected: [6800, 2040, 1500, 540, 0] },
])(
  'recalculates from stored CEL for receipts $amounts',
  ({ amounts, expected }) => {
    const stored = JSON.parse(
      JSON.stringify({ ...model, rules: formulas.map(derivation) }),
    ) as typeof model;
    const inputs = {
      asOf,
      bindings: {
        receipts: amounts.map((n, i) => receipt(n, `tx-${i}`)),
        terms,
      },
    };
    for (const rule of stored.rules)
      expect(analyzeRule(stored, rule)).toBeUndefined();
    expect(
      stored.rules.map((rule) => evaluateRuleOnExample(stored, rule, inputs)),
    ).toEqual(expected.map(cny));
  },
);

it.each([
  [[], /empty CNY collection/],
  [
    [{ ...receipt(3900, 'a'), amount: { minorUnits: 3900, currency: 'EUR' } }],
    /Expected CNY/,
  ],
  [[{ transaction: 'a' }], /amount/],
  [[receipt(3901, 'a')], /rounding agreement/],
  [[receipt(Number.MAX_SAFE_INTEGER + 1, 'a')], /safe integer/],
  [
    [receipt(Number.MAX_SAFE_INTEGER, 'a'), receipt(1, 'b')],
    /safe integer range/,
  ],
] as const)(
  'rejects invalid receipts rather than treating them as zero',
  (receipts, error) => {
    expect(() =>
      evaluateRuleOnExample(model, derivation(earned), {
        asOf,
        bindings: { receipts, terms },
      }),
    ).toThrow(error);
  },
);

it('multiplies before division without int64 overflow or rounding, and bounds the addition result', () => {
  const receipts = [receipt(Number.MAX_SAFE_INTEGER, 'max')];
  const inputs = {
    asOf,
    bindings: { receipts, terms: { ...terms, basis_points: 10000 } },
  };
  expect(evaluateRuleOnExample(model, derivation(earned), inputs)).toEqual(
    cny(Number.MAX_SAFE_INTEGER),
  );
  expect(() =>
    evaluateRuleOnExample(
      model,
      derivation(`cnyAdd(${earned}, terms.remaining)`),
      inputs,
    ),
  ).toThrow(/safe integer range/);
  expect(() =>
    evaluateRuleOnExample(model, derivation(earned), {
      ...inputs,
      bindings: {
        ...inputs.bindings,
        terms: { ...terms, basis_points: 10001 },
      },
    }),
  ).toThrow(/basis points/);
  expect(() =>
    evaluateRuleOnExample(model, derivation(earned), {
      ...inputs,
      bindings: { ...inputs.bindings, terms: { remaining: cny(1500) } },
    }),
  ).toThrow(/basis_points/);
  expect(
    evaluateRuleOnExample(
      model,
      derivation(
        `cnyAdd(${earned}, {"currency": dyn("CNY"), "minorUnits": dyn(1)})`,
      ),
      {
        asOf,
        bindings: { receipts: [receipt(3900, 'a')], terms },
      },
    ),
  ).toEqual(cny(1171));
});

it.each([
  ['cnyMultiply(terms.remaining, terms.basis_points)', cny(1500), 3, 4500],
  ['cnyMultiply(terms.basis_points, terms.remaining)', cny(1500), -3, -4500],
  [
    'cnyMultiply(terms.remaining, terms.basis_points)',
    cny(0),
    Number.MAX_SAFE_INTEGER,
    0,
  ],
  ['cnyDivide(terms.remaining, terms.basis_points)', cny(1500), -3, -500],
] as const)(
  'uses exact CNY cents in %s with %j and %s',
  (expression, remaining, basisPoints, expected) => {
    const rule = derivation(expression);
    expect(analyzeRule(model, rule)).toBeUndefined();
    expect(
      evaluateRuleOnExample(model, rule, {
        asOf,
        bindings: {
          receipts: [],
          terms: { remaining, basis_points: basisPoints },
        },
      }),
    ).toEqual(cny(expected));
  },
);

it.each([
  ['cnyDivide', cny(5), 2, /Fractional CNY minor unit/],
  ['cnyDivide', cny(-5), 2, /Fractional CNY minor unit/],
  ['cnyDivide', cny(0), 0, /division by zero/],
  ['cnyMultiply', cny(Number.MAX_SAFE_INTEGER), 2, /safe integer range/],
  ['cnyMultiply', cny(Number.MIN_SAFE_INTEGER), 2, /safe integer range/],
  ['cnyMultiply', { ...cny(1), currency: 'USD' }, 1, /Expected CNY/],
  ['cnyDivide', cny(1.5), 1, /safe integer/],
  ['cnyMultiply', cny(1), 1.5, /must be a safe integer/],
  ['cnyMultiply', cny(1), '3', /must be a safe integer/],
  ['cnyMultiply', cny(0), '9223372036854775808', /must be a safe integer/],
] as const)(
  'rejects invalid %s operands %j and %s',
  (name, remaining, basisPoints, error) => {
    expect(() =>
      evaluateRuleOnExample(
        model,
        derivation(`${name}(terms.remaining, terms.basis_points)`),
        {
          asOf,
          bindings: {
            receipts: [],
            terms: { remaining, basis_points: basisPoints },
          },
        },
      ),
    ).toThrow(error);
  },
);

it('guards original transaction identity, stable course identity, and confirmation presence', () => {
  const a = receipt(3900, 'a');
  const b = receipt(3900, 'b');
  const evaluate = (expression: string, receipts: readonly unknown[]) => {
    const rule: RuleAST = {
      ...base,
      bindings,
      expression,
      kind: 'precondition',
      trigger: { event: 'before_write', subjectRef: termsRef },
      resultType: 'bool',
    };
    expect(analyzeRule(model, rule)).toBeUndefined();
    return evaluateRuleOnExample(model, rule, {
      asOf,
      bindings: { receipts, terms },
    });
  };
  const unique = 'uniqueKeys(receipts.map(item, item.transaction))';
  const same = 'sameKeys(receipts.map(item, item.course), terms.course)';
  const confirmed =
    'size(receipts) > 0 && receipts.all(item, has(item.confirmed_at))';
  expect(evaluate(`${unique} && ${same} && ${confirmed}`, [a, b])).toBe(true);
  expect(evaluate(unique, [a, a])).toBe(false);
  expect(evaluate(same, [a, { ...b, course: 'course-b' }])).toBe(false);
  expect(evaluate(confirmed, [a, { transaction: 'b' }])).toBe(false);
  expect(evaluate(confirmed, [])).toBe(false);
});
