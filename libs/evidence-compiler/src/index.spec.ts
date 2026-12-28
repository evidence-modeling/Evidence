import { describe, expect, it } from 'vitest';
import { createEmptyDomainModel, digestCanonicalJson } from '@evidence/schema';
import { compileSource } from './index.js';

const model = createEmptyDomainModel();
const request = {
  model,
  scope: { contexts: 'all', createContexts: true },
  base: { revision: 0, digest: digestCanonicalJson(model) },
} as const;
const domain = 'const d = Context("业务", {kind:"domain"})';
const party = 'const p = Party("平台", {domain:d})';
const intro = `${domain}\n${party}`;
const sales = `${intro}
const shop = Context("销售",{kind:"contract"})
const seller = Role(shop,"卖家",{kind:"party"})
const buyer = Role(shop,"买家",{kind:"party"})
const course = Product("课程",{domain:d,price:CNY(3900)})`;
const sale = `${sales}
const contract = Contract(shop,"购买",{buyer:buyer,seller:seller,subject:course})
const bill = Request(contract,"账单",{issuer:seller,debtor:buyer})`;
const run = (source: string) => compileSource(source, request);

describe('M1 typed lowering', () => {
  it.each([
    ['eval("x")', 'builtin.unknown'],
    ['require("fs")', 'builtin.unknown'],
    ['const CNY = 1', 'name.reserved'],
    ['Ref("made-up")', 'reference.invalid'],
    ['CNY("39")', 'type.integer'],
    ['MoneyType("EUR")', 'money.currency'],
    ['const n = CNY(3900) + Minutes(20)', 'type.arithmetic'],
    ['const n = CNY(9007199254740991) + CNY(1)', 'number.overflow'],
    ['Party("A", {domain:d, id:"fake"})', 'field.unknown'],
    ['Assign(d,p)', 'relationship.endpoint'],
    ['Sign(p,d)', 'relationship.endpoint'],
    ['Reference(p,d)', 'relationship.endpoint'],
    ['const n = p.constructor', 'field.invalid'],
    ['const n = p.missing', 'field.unknown'],
    ['Change(p,{kind:"thing"})', 'field.unknown'],
    ['Party("A", {domain:p})', 'type.entity'],
    ['Assign(p)', 'builtin.arity'],
    ['Role(d,"外部",{kind:"third_party"})', 'role.context'],
  ])('rejects %s', (expression, code) => {
    expect(run(`${intro}\n${expression}`)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code, line: 3 }],
    });
  });
  it('reports absent role names in their own context, with a useful candidate', () => {
    const source = `${sales}\nAssign(p, FindRole(shop, "店家"))`;
    expect(run(source)).toMatchObject({
      status: 'invalid',
      diagnostics: [
        {
          code: 'role.notFound',
          line: 7,
          column: 26,
          candidates: ['卖家', '买家'],
        },
      ],
    });
  });
  it('does not merge a second person even within one program', () => {
    expect(
      run(`${domain}\nPerson("小林",{domain:d})\nPerson("小林",{domain:d})`),
    ).toMatchObject({
      status: 'needs_facts',
      questions: [{ code: 'identity.ambiguous', line: 3 }],
    });
  });
  it('does not infer an agency grant from Assign', () => {
    expect(
      run(
        `${sales}\nAssign(p,seller)\nRepresent(Person("小林",{domain:d}),p,seller)`,
      ),
    ).toMatchObject({
      status: 'needs_facts',
      questions: [{ code: 'representation.unconfirmed' }],
    });
  });
  it('rejects conflicting parties, clocks and a missing counterparty receipt', () => {
    expect(
      run(
        `${sales}\nContract(shop,"购买",{seller:seller,buyer:seller,subject:course})`,
      ),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'contract.roles' }],
    });
    expect(
      run(
        `${sales}\nContract(shop,"购买",{seller:seller,buyer:Role(d,"外域",{kind:"party"}),subject:course})`,
      ),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'role.foreign' }],
    });
    expect(
      run(`${sale}\nDeadline(bill,{after:bill.expiredAt,within:Hours(1)})`),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'deadline.basis' }],
    });
    expect(
      run(`${sale}\nConfirmation(bill,"实收",{issuer:seller})`),
    ).toMatchObject({
      status: 'needs_facts',
      questions: [{ code: 'confirmation.intermediate' }],
    });
  });
  it('evaluates closed record fields and typed arithmetic, with no host IDs in a repeatable plan', () => {
    const source = `${intro}\nconst fees = {price:CNY(4000), discount:CNY(100)}\nProduct("课程", {domain:d, price:fees.price - fees.discount})`;
    const result = run(source);
    expect(result).toEqual(run(source));
    if (result.status !== 'ready') throw Error(JSON.stringify(result));
    expect(result.plan.commands.at(-1)?.command).toMatchObject({
      op: 'rule',
      rule: { expression: expect.stringContaining('3900') },
    });
    for (const { command } of result.plan.commands)
      if (command.op === 'create')
        expect(command.entity).not.toHaveProperty('id');
    expect(model.entities).toEqual([]);
  });
  it('bounds expansion independently of AST depth and statement count', () => {
    const products = (start: number, n: number) =>
      Array.from(
        { length: n },
        (_, i) => `Product("P${start + i}",{domain:d,price:CNY(1)})`,
      ).join(',');
    const source = `${domain}\nconst a = [${products(0, 255)}]\nconst b = [${products(255, 1)}]`;
    expect(run(source)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'limit.operations', line: 3 }],
    });
  });
});
