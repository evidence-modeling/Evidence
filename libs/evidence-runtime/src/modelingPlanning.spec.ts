import { expect, it } from 'vitest';
import { compileSource } from '@evidence/compiler';
import {
  createPlanBuilder,
  createContract,
  createFulfillment,
  createProduct,
  setDeadline,
} from '@evidence/model-core/planning';
import type { AuthoringPlan } from '@evidence/model-core/change-plan';
import { applyModelPatches, createModelSession } from '@evidence/model-session';
import { createEmptyDomainModel } from '@evidence/schema';

const scope = { contexts: 'all', createContexts: true } as const;
const ui = { kind: 'ui', action: '建立销售合同' } as const;
function semantics(plan: AuthoringPlan) {
  return { ...plan, commands: plan.commands.map(({ command }) => command) };
}

it('plans the same sale, currency rules and deadline from typed operations and EML', () => {
  const session = createModelSession({ document: createEmptyDomainModel() });
  const request = {
    model: session.getDocument(),
    base: session.version(),
    scope,
  };
  const builder = createPlanBuilder(request);
  const domain = builder.createContext(ui, { label: '业务', kind: 'domain' });
  const platform = builder.createParty(ui, { label: '平台', domain });
  const sales = builder.createContext(ui, { label: '销售', kind: 'contract' });
  const seller = builder.createRole(ui, {
    label: '卖家',
    context: sales,
    kind: 'party',
  });
  const buyer = builder.createRole(ui, {
    label: '买家',
    context: sales,
    kind: 'party',
  });
  builder.assign(ui, platform, seller);
  const course = createProduct(builder, ui, {
    label: '课程',
    domain,
    price: 3900,
  });
  const sale = createContract(builder, ui, {
    label: '购买',
    context: sales,
    buyer,
    seller,
    subject: course,
  });
  const bill = createFulfillment(builder, ui, {
    label: '账单',
    kind: 'fulfillment_request',
    parent: sale,
    responsible: seller,
    debtor: buyer,
    fields: [{ name: 'amount', type: 'money' }],
  });
  setDeadline(builder, ui, {
    request: bill,
    after: { owner: bill, name: 'started_at' },
    minutes: 60,
  });
  expect(session.preparePlan(builder.build(), scope)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: ui, code: 'entity.fulfillmentPair.required' }],
  });
  createFulfillment(builder, ui, {
    label: '付款',
    kind: 'fulfillment_confirmation',
    parent: bill,
    responsible: buyer,
  });
  const direct = builder.build();
  const compiled = compileSource(
    `const d = Context("业务",{kind:"domain"})
const p = Party("平台",{domain:d})
const sales = Context("销售",{kind:"contract"})
const seller = Role(sales,"卖家",{kind:"party"})
const buyer = Role(sales,"买家",{kind:"party"})
Assign(p,seller)
const course = Product("课程",{domain:d,price:CNY(3900)})
const sale = Contract(sales,"购买",{buyer:buyer,seller:seller,subject:course})
const bill = Request(sale,"账单",{responsible:seller,debtor:buyer,amount:MoneyType("CNY")})
Deadline(bill,{after:bill.startedAt,within:Hours(1)})
Confirmation(bill,"付款",{responsible:buyer})`,
    request,
  );
  if (compiled.status !== 'ready') throw Error(JSON.stringify(compiled));
  expect(semantics(direct)).toEqual(semantics(compiled.plan));
  expect(
    session.preparePlan(direct, { ...scope, createContexts: false }),
  ).toMatchObject({ status: 'invalid', diagnostics: [{ origin: ui }] });
  const result = session.preparePlan(direct, scope);
  if (result.status !== 'prepared') throw Error(JSON.stringify(result));
  const id = (label: string) => {
    const entity = result.document.entities.find((e) => e.label === label);
    if (!entity) throw Error(label);
    return entity.id;
  };
  expect(id('账单')).not.toBe(bill.key);
  expect(result.changes.createdEntities).toContainEqual({
    id: id('账单'),
    key: bill.key,
  });
  expect(result.changes.affectedIds).toContain(id('卖家'));
  expect(applyModelPatches(request.model, result.patches)).toEqual(
    result.document,
  );
  expect(applyModelPatches(result.document, result.inversePatches)).toEqual(
    request.model,
  );
  expect(result.document.rules).toContainEqual(
    expect.objectContaining({
      target: { entityRef: id('账单'), attribute: 'expired_at' },
      bindings: { origin: { ref: id('账单') } },
    }),
  );
  expect(result.document.relationships).toContainEqual(
    expect.objectContaining({
      kind: 'plays_role',
      sourceRef: id('平台'),
      targetRef: id('卖家'),
    }),
  );
  expect(session.getDocument()).toBe(request.model);
  expect(session.canUndo()).toBe(false);
});

it('a requested representation is not a grant, even for a direct caller', () => {
  const session = createModelSession({ document: createEmptyDomainModel() });
  const requested: string[] = [];
  const builder = createPlanBuilder({
    model: session.getDocument(),
    base: session.version(),
    scope: {
      ...scope,
      requestRepresentation: (_, question) => requested.push(question),
    },
  });
  const domain = builder.createContext(ui, { label: '业务', kind: 'domain' });
  const principal = builder.createParty(ui, { domain, label: '平台' });
  const representative = builder.createParty(ui, { domain, label: '小林' });
  const context = builder.createContext(ui, {
    label: '销售',
    kind: 'pre_contract',
  });
  const role = builder.createRole(ui, {
    context,
    label: '卖家',
    kind: 'party',
  });
  builder.assign(ui, principal, role);
  const origin = {
    kind: 'operator',
    name: '分工',
    inputPath: '经办人',
  } as const;
  builder.represent(origin, representative, principal, role);
  const plan = builder.build();
  expect(requested[0]).toContain('小林');
  expect(session.applyPlan(plan, scope)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin }],
  });
  expect(session.getDocument().entities).toEqual([]);
  expect(session.canUndo()).toBe(false);
  const granted = session.preparePlan(plan, {
    ...scope,
    grants: [
      {
        principal: { label: '平台', context: '业务' },
        representative: { label: '小林', context: '业务' },
        role: { label: '卖家', context: '销售' },
      },
    ],
  });
  if (granted.status !== 'prepared') throw Error(JSON.stringify(granted));
  expect(granted.document.relationships[0].representativeRefs).toEqual([
    granted.document.entities.find((e) => e.label === '小林')?.id,
  ]);
});
