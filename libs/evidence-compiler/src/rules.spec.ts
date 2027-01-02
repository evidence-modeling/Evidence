import { expect, it } from 'vitest';
import { createEmptyDomainModel, digestCanonicalJson } from '@evidence/schema';
import { compileSource } from './index.js';

const model = createEmptyDomainModel();
const base = { revision: 0, digest: digestCanonicalJson(model) };
const scope = { contexts: 'all', createContexts: true } as const;
const declarations = `const domain = Context("课程", {kind:"domain"})
const sales = Context("稿酬", {kind:"contract"})
const seller = Role(sales, "平台", {kind:"party"})
const buyer = Role(sales, "购买方", {kind:"party"})
const course = Product("系统设计", {domain:domain})
const agreement = Contract(sales,"许可", {buyer:buyer, seller:seller, subject:course})
const claim = Request(agreement,"账单", {responsible:seller, debtor:buyer, course:Text(), basisPoints:Integer(), remaining:MoneyType("CNY")})
const receipt = Confirmation(claim,"实收", {responsible:buyer, transaction:Text(), course:Text(), receivedAmount:MoneyType("CNY")})
const settlement = Request(agreement,"结算", {responsible:seller, debtor:buyer, payable:MoneyType("CNY")})
const receipts = Collection(receipt)`;
const run = (source: string) =>
  compileSource(`${declarations}\n${source}`, { model, base, scope });

it('lowers money and guards to rules bound to actual definition IDs and storage fields', () => {
  const result =
    run(`Require("同一课程", {kind:"precondition", event:"before_write", subject:settlement}, SameCourse(receipts, claim.course))
Require("唯一交易", {kind:"precondition", event:"before_write", subject:settlement}, Unique(receipts, "transaction"))
Require("实收确认", {kind:"precondition", event:"before_write", subject:settlement}, AllConfirmed(receipts))
const earned = Percentage(Sum(receipts, "receivedAmount"), claim.basisPoints)
const offset = Min(earned, claim.remaining)
Derive(settlement.payable, earned - offset)`);
  expect(result).toMatchObject({ status: 'ready' });
  if (result.status !== 'ready') return;
  const rules = result.plan.commands.flatMap(({ command: cmd }) =>
    cmd.op === 'rule' ? [cmd.rule] : [],
  );
  const derive = rules.find(
    (rule) => rule.kind === 'derivation' && rule.target.attribute === 'payable',
  );
  expect(derive).toMatchObject({
    resultType: 'money',
    bindings: {
      source0: { cardinality: 'many' },
      source1: { ref: expect.any(String) },
    },
    expression: expect.stringContaining('item.received_amount'),
  });
  expect(derive?.expression).toContain('.basis_points');
  expect(
    rules.filter(({ label }) =>
      ['同一课程', '唯一交易', '实收确认'].includes(label),
    ),
  ).toMatchObject(
    Array.from({ length: 3 }, () => ({
      kind: 'precondition',
      resultType: 'bool',
      trigger: { event: 'before_write', subjectRef: derive?.target?.entityRef },
      bindings: {
        source0: {
          ref:
            derive?.bindings['source0'] && 'ref' in derive.bindings['source0']
              ? derive.bindings['source0'].ref
              : undefined,
          cardinality: 'many',
        },
      },
    })),
  );
});

it('lowers nested integer arithmetic and CNY scaling in either multiplication order', () => {
  const result = run(`DeclareFields(settlement, {count:Integer()})
const one = 1
const increased = claim.basisPoints + one
const delta = claim.basisPoints - increased
Derive(settlement.count, Divide(Multiply(delta, increased), 2))
const gross = Multiply(claim.basisPoints, receipt.receivedAmount)
Derive(settlement.payable, Divide(Multiply(gross, 2), 3))`);
  expect(result).toMatchObject({ status: 'ready' });
  if (result.status !== 'ready') return;
  expect(
    result.plan.commands.flatMap(({ command }) =>
      command.op === 'rule' && command.rule.kind === 'derivation'
        ? [command.rule]
        : [],
    ),
  ).toMatchObject([
    {
      resultType: 'int',
      target: { attribute: 'count' },
      expression:
        'intDivide(((source0.basis_points - (source0.basis_points + 1)) * (source0.basis_points + 1)), 2)',
    },
    {
      resultType: 'money',
      target: { attribute: 'payable' },
      expression:
        'cnyDivide(cnyMultiply(cnyMultiply(source0.basis_points, source1.received_amount), 2), 3)',
    },
  ]);
});

it.each([
  [
    'Multiply(claim.remaining, receipt.receivedAmount)',
    'receipt.receivedAmount',
  ],
  ['Multiply(claim.course, 1)', 'claim.course'],
  ['Divide(claim.basisPoints, claim.remaining)', 'claim.remaining'],
  ['Divide(Clock(), 1)', 'Clock()'],
  ['Equal(claim.basisPoints - claim.remaining, 2)', 'claim.remaining'],
])('reports the incompatible operand in %s', (source, operand) => {
  expect(run(source)).toMatchObject({
    status: 'invalid',
    diagnostics: [
      { code: 'rule.type', line: 11, column: source.indexOf(operand) + 1 },
    ],
  });
});

it('compiles nested money selections with references in both branches', () => {
  expect(
    run(`const inCourse = Equal(receipt.course, claim.course)
const provisional = If(inCourse, receipt.receivedAmount, claim.remaining)
Derive(settlement.payable, If(GreaterThan(claim.basisPoints, 0), Percentage(provisional, claim.basisPoints), provisional))`),
  ).toMatchObject({ status: 'ready' });
});

it.each([
  [
    'Derive(settlement.payable, If(claim.basisPoints, claim.remaining, CNY(0)))',
    'claim.basisPoints',
    'rule.type',
    '需要 bool',
  ],
  [
    'Derive(settlement.payable, If(HasAny(receipts), claim.remaining, 0))',
    '0))',
    'rule.type',
    '需要 money',
  ],
  [
    'Derive(settlement.payable, If(HasAny(receipts), 1, 0))',
    'If(',
    'rule.type',
    '需要 money',
  ],
  [
    'Derive(settlement.payable, If(HasAny(receipts), CNY(0), settlement.payable))',
    'If(',
    'rule.cycle',
    '自身',
  ],
  [
    'Derive(settlement.payable, If(true, CNY(1), CNY(0)))',
    'If(',
    'rule.constant',
    '不能持久化固定结果',
  ],
  [
    'Derive(settlement.payable, If(Not(false), CNY(1), claim.remaining))',
    'If(',
    'rule.constant',
    '不能持久化固定结果',
  ],
  [
    'Derive(settlement.payable, If(Equal(If(true, 1, 2), 1), CNY(840), claim.remaining))',
    'If(',
    'rule.constant',
    '不能持久化固定结果',
  ],
  [
    'Derive(settlement.payable, If(Equal(Divide(2, 2), 1), CNY(840), claim.remaining))',
    'If(',
    'rule.constant',
    '不能持久化固定结果',
  ],
  [
    'Derive(settlement.payable, If(Or(Equal(Divide(2, 2), 1), HasAny(receipts)), CNY(840), CNY(0)))',
    'If(',
    'rule.constant',
    '不能持久化固定结果',
  ],
  [
    'Derive(settlement.payable, If(true, CNY(1), settlement.payable))',
    'If(',
    'rule.cycle',
    '自身',
  ],
  [
    'Derive(settlement.payable, Percentage(claim.remaining, If(HasAny(receipts), 500, If(Equal(claim.course, "Design"), 10001, 0))))',
    'Percentage(',
    'rule.percentage',
    '0 至 10000',
  ],
  [
    'Derive(settlement.payable, If(HasAny(receipts), CNY(1)))',
    'If(',
    'builtin.arity',
    '需要 3',
  ],
  [
    'Derive(settlement.payable, Choose(HasAny(receipts), CNY(1), CNY(0)))',
    'Choose(',
    'builtin.unknown',
    'If(条件, 成立值, 不成立值)',
  ],
  [
    'Derive(settlement.payable, IfElse(HasAny(receipts), CNY(1), CNY(0)))',
    'IfElse(',
    'builtin.unknown',
    'If(条件, 成立值, 不成立值)',
  ],
  [
    'Derive(settlement.payable, HasAny(receipts) ? CNY(1) : CNY(0))',
    '?',
    'syntax.character',
    'If(条件, 成立值, 不成立值)',
  ],
  [
    'Derive(settlement.payable, "true ? CNY(1) : CNY(0)")',
    '"true',
    'rule.type',
    '引号内是文本，不会执行',
  ],
])(
  'diagnoses an invalid conditional expression: %s',
  (source, at, code, message) => {
    expect(run(source)).toMatchObject({
      status: 'invalid',
      diagnostics: [
        {
          code,
          line: 11,
          column: source.indexOf(at) + 1,
          message: expect.stringContaining(message),
        },
      ],
    });
  },
);

it('offers the stored transaction and amount selectors instead of guessing aliases', () => {
  expect(
    run(
      'Require("唯一", {kind:"precondition", event:"before_write", subject:settlement}, Unique(receipts,"payment_transaction"))',
    ),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [
      {
        code: 'rule.field',
        candidates: expect.arrayContaining(['transaction']),
      },
    ],
  });
  expect(
    run('Derive(settlement.payable, Sum(receipts,"received_amount"))'),
  ).toMatchObject({ status: 'ready' });
});

it.each([
  ['receivedAmount', 'received_amount'],
  ['received_amount', 'received_amount'],
  ['实收金额', 'other_amount'],
  ['receiptValue', 'other_amount'],
])('selects the intended collection field for %s', (selector, attribute) => {
  const result =
    run(`const current = DeclareFields(receipt,{otherAmount:{type:MoneyType("CNY"),label:"${selector}"}})
Derive(settlement.payable, Sum(Collection(current),"${selector}"))`);
  if (result.status !== 'ready') throw Error(JSON.stringify(result));
  expect(
    result.plan.commands.find(
      ({ command }) =>
        command.op === 'rule' && command.rule.kind === 'derivation',
    )?.command,
  ).toMatchObject({
    rule: {
      expression: `cnySum(source0.map(item, item.${attribute}))`,
    },
  });
});

it.each([
  ['transaction', 'otherAmount:{type:MoneyType("CNY"),label:"transaction"}'],
  [
    '实收金额',
    'otherAmount:{type:MoneyType("CNY"),label:"实收金额"},thirdAmount:{type:MoneyType("CNY"),label:"实收金额"}',
  ],
])(
  'rejects an incompatible or ambiguous collection selector %s',
  (selector, fields) => {
    expect(
      run(`const current = DeclareFields(receipt,{${fields}})
Derive(settlement.payable, Sum(Collection(current),"${selector}"))`),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'rule.field' }],
    });
  },
);

it('uses only the standard confirmation clock key even with a matching display label', () => {
  const result =
    run(`const current = DeclareFields(receipt,{receivedAt:{type:Timestamp(),label:"confirmed_at"}})
Require("实收确认",{kind:"precondition",event:"before_write",subject:settlement},AllConfirmed(Collection(current)))`);
  if (result.status !== 'ready') throw Error(JSON.stringify(result));
  expect(
    result.plan.commands.find(
      ({ command }) =>
        command.op === 'rule' && command.rule.label === '实收确认',
    )?.command,
  ).toMatchObject({
    rule: {
      expression:
        'size(source0) > 0 && source0.all(item, has(item.confirmed_at))',
    },
  });
});

it('does not join collection fields that only share a display label', () => {
  expect(
    run(`const order = DeclareFields(claim,{courseId:Text()})
const current = DeclareFields(receipt,{itemId:{type:Text(),label:"course_id"}})
Require("课程相同",{kind:"precondition",event:"before_write",subject:settlement}, SameCourse(Collection(current),order.courseId))`),
  ).toMatchObject({ status: 'invalid', diagnostics: [{ code: 'rule.field' }] });
});

it.each([
  ['Derive(settlement.payable, CNY(840))', 'rule.constant'],
  [
    'Require("拒绝创建账单",{kind:"precondition",event:"before_write",subject:claim},false)',
    'rule.constant',
  ],
  [
    'Require("总是违约",{kind:"breach",event:"on_deadline",subject:claim},true)',
    'rule.constant',
  ],
  ['Derive(settlement.payable, settlement.payable)', 'rule.cycle'],
  ['Derive(settlement.payable, Clock())', 'rule.type'],
  ['Equal(Clock(), claim.basisPoints)', 'rule.type'],
  ['GreaterThan(claim.remaining, CNY(0))', 'rule.type'],
  ['LessThan(Clock(), "2026-01-02T00:00:00Z")', 'rule.type'],
  ['And(HasAny(receipts), MinorUnits(claim.remaining))', 'rule.type'],
  ['AnyEqual(receipts, "receivedAmount", claim.course)', 'rule.type'],
  ['AnyEqual(receipts, "missing", claim.course)', 'rule.field'],
  ['HasAny(receipt)', 'rule.collection'],
  [
    'Require("规则", {kind:"precondition", event:"before_write", subject:settlement}, CEL("true"))',
    'builtin.unknown',
  ],
  [
    'Channel(sales, "不是签约后渠道", {kind:"rfp", responsible:buyer})',
    'type.entity',
  ],
  [
    'Derive(settlement.payable, Sum([receipt], "receivedAmount"))',
    'rule.collection',
  ],
  [
    'Derive(settlement.payable, Sum(receipts, "received_amount_missing"))',
    'rule.field',
  ],
  ['Derive(settlement.payable, claim.basisPoints)', 'rule.type'],
  [
    'Derive(settlement.payable, Percentage(claim.remaining, claim.course))',
    'rule.type',
  ],
  [
    'Derive(settlement.payable, Percentage(claim.remaining, 10001))',
    'rule.percentage',
  ],
  [
    'Require("已确认", {kind:"precondition", event:"before_write", subject:settlement}, AllConfirmed(Collection(claim)))',
    'rule.confirmation',
  ],
  [
    'Require("唯一", {kind:"precondition", event:"on_write", subject:settlement}, Unique(receipts,"transaction"))',
    'rule.invalid',
  ],
  [
    'Require("超时", {kind:"breach", event:"on_deadline", subject:receipt}, Equal(receipt.course,claim.course))',
    'rule.trigger',
  ],
  [
    'Require("完成", {kind:"completion", event:"on_write", subject:settlement, request:claim}, Equal(receipt.course,claim.course))',
    'rule.trigger',
  ],
])('rejects invalid rule: %s', (source, code) => {
  expect(run(source)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code, line: 11 }],
  });
});

it.each([
  [
    'Counterexample(confirmation,{id:"late",title:"Late",inputs:{transaction:1}})',
    'story.value',
  ],
  [
    'Require("wrong subject",{kind:"precondition",event:"before_write",subject:claim,counterexamples:[sample]},Equal(claim.course,"Design"))',
    'rule.counterexample.subject',
  ],
  [
    'Require("not a guard",{kind:"completion",event:"on_write",subject:receipt,request:claim,counterexamples:[sample]},Equal(receipt.course,claim.course))',
    'rule.counterexamples.kind',
  ],
  [
    'Require("duplicate ID",{kind:"precondition",event:"before_write",subject:receipt,counterexamples:[sample,sample]},Equal(receipt.course,claim.course))',
    'rule.counterexample.duplicate',
  ],
])('rejects invalid refusal examples: %s', (source, code) => {
  expect(
    run(`const flow = Story("Delivery",{context:sales,provenance:"simulation"})
const confirmation = Create(flow,receipt,{id:"received",actor:buyer,target:seller,activity:"Confirm"})
const sample = Counterexample(confirmation,{id:"late",title:"Late",inputs:{transaction:"other"}})
${source}`),
  ).toMatchObject({ status: 'invalid', diagnostics: [{ code }] });
});
