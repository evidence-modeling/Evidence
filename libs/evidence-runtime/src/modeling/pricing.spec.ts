import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import {
  buildAcceptancePlan,
  consumeAcceptancePlan,
  projectAcceptanceTests,
  projectCompiledExample,
  serializeAcceptancePlan,
} from '@evidence/acceptance-compiler';
import { buildDeliveryWithExamples } from '@evidence/api';
import { compileSource } from '@evidence/compiler';
import { evaluateScenario } from '@evidence/fulfillment';
import { strictValidateDomainModel } from '@evidence/model-core';
import { readModelDirectory, writeModelDirectory } from '@evidence/model-io';
import { createModelSession, type ModelSession } from '@evidence/model-session';
import {
  createEmptyDomainModel,
  equalJsonData,
  type DomainModelDocument,
} from '@evidence/schema';
import { References } from './inspect.js';
import { rehearse } from './rehearse.js';

// Announce both editions before checkout: the newest publication is not
// necessarily in force. Only this offer's stated window is half-open.
const pricing = `const domain = Context("课程目录",{kind:"domain"})
const course = Product("摄影入门",{domain:domain})
const platform = Party("课堂平台",{domain:domain})
const lin = Person("小林",{domain:domain})
const wang = Person("小王",{domain:domain})
const market = Context("课程公开报价",{kind:"pre_contract"})
const publisher = Role(market,"报价方",{kind:"party"})
const shopper = Role(market,"选课人",{kind:"party"})
Assign(platform,publisher)
Assign(lin,shopper)
Assign(wang,shopper)
const offer = Channel(market,"销售报价",{kind:"proposal",issuer:publisher,id:Id(),validFrom:Timestamp(),price:MoneyType("CNY")})
Reference(offer,course)
const sales = Context("购课",{kind:"contract"})
const seller = Role(sales,"销售方",{kind:"party"})
const buyer = Role(sales,"购买人",{kind:"party"})
Assign(platform,seller)
Assign(lin,buyer)
Assign(wang,buyer)
const order = Contract(sales,"购课订单",{buyer:buyer,seller:seller,subject:course,id:Id(),customer:Text(),agreedPrice:MoneyType("CNY")})
Sign(offer,order)
const bill = Request(order,"付款请求",{issuer:seller,debtor:buyer,id:Id(),due:MoneyType("CNY")})
Derive(bill.due,order.agreedPrice)
Deadline(bill,{after:bill.startedAt,within:Hours(1)})
const payment = Confirmation(bill,"付款凭证",{issuer:buyer,id:Id(),paid:MoneyType("CNY")})
const published = FulfillmentStory("发布公开报价",{context:market,provenance:"simulation"})
Perform(published,offer,{id:"original",actor:publisher,activity:"发布原价",asOf:"2026-09-01T10:00:00+08:00",values:{validFrom:"2026-09-01T10:00:00+08:00",expiredAt:"2026-09-01T14:00:00+08:00",price:CNY(19900)}})
Perform(published,offer,{id:"promo",actor:publisher,activity:"预告促销",asOf:"2026-09-01T13:30:00+08:00",values:{validFrom:"2026-09-01T14:00:00+08:00",expiredAt:"2026-09-01T15:00:00+08:00",price:CNY(9900)}})
const flow = FulfillmentStory("促销切换时购课",{context:sales,provenance:"simulation"})
const quotes = Use(flow,published,{as:"quotes"})
const original = Step(quotes,"original")
const promo = Step(quotes,"promo")
const early = Perform(flow,order,{id:"early",actor:shopper,target:publisher,activity:"小林下单",asOf:"2026-09-01T13:59:00+08:00",basedOn:[original],values:{customer:"小林",agreedPrice:CNY(19900)}})
const firstBill = Perform(flow,bill,{id:"first-bill",actor:seller,target:buyer,activity:"请小林付款",asOf:"2026-09-01T13:59:00+08:00",basedOn:[early]})
const boundary = Perform(flow,order,{id:"boundary",actor:shopper,target:publisher,activity:"整点下单",asOf:"2026-09-01T14:00:00+08:00",basedOn:[promo],values:{customer:"小王",agreedPrice:CNY(9900)}})
Perform(flow,bill,{id:"boundary-bill",actor:seller,target:buyer,activity:"整点出账",asOf:"2026-09-01T14:00:00+08:00",basedOn:[boundary]})
const later = Perform(flow,order,{id:"later",actor:shopper,target:publisher,activity:"小王下单",asOf:"2026-09-01T14:01:00+08:00",basedOn:[promo],values:{customer:"小王",agreedPrice:CNY(9900)}})
Perform(flow,bill,{id:"later-bill",actor:seller,target:buyer,activity:"请小王付款",asOf:"2026-09-01T14:01:00+08:00",basedOn:[later]})
const paid = Perform(flow,payment,{id:"pay",actor:buyer,target:seller,activity:"小林支付原单",asOf:"2026-09-01T14:01:00+08:00",basedOn:[firstBill],values:{paid:CNY(19900)}})
const premature = Counterexample(early,{id:"premature",title:"小林提前采用促销报价",basedOn:[promo],inputs:{agreedPrice:CNY(9900)}})
const expired = Counterexample(boundary,{id:"expired",title:"整点仍用原报价",basedOn:[original],inputs:{agreedPrice:CNY(19900)}})
Require("采纳下单时有效的报价",{kind:"precondition",event:"before_emit",subject:order,counterexamples:[premature,expired]},And(GreaterOrEqual(Clock(),offer.validFrom),LessThan(Clock(),offer.expiredAt)))
const mismatch = Counterexample(early,{id:"mismatch",title:"采纳原报价却提交促销价",inputs:{agreedPrice:CNY(9900)}})
Require("成交价与采纳的报价一致",{kind:"precondition",event:"before_emit",subject:order,counterexamples:[mismatch]},Equal(order.agreedPrice,offer.price))
const short = Counterexample(paid,{id:"underpaid",title:"按付款时的新价支付旧单",inputs:{paid:CNY(9900)}})
Require("按本笔订单足额付款",{kind:"precondition",event:"before_emit",subject:payment,counterexamples:[short]},Equal(payment.paid,bill.due))
Require("足额付款完成本笔请求",{kind:"completion",event:"on_emit",subject:payment,request:bill},Equal(payment.paid,bill.due))`;

const nextEdition = `const market = FindContext("课程公开报价")
const offer = FindEvidence(market,"销售报价")
const publisher = FindRole(market,"报价方")
const flow = FindFulfillmentStory("发布公开报价")
Perform(flow,offer,{id:"next",actor:publisher,activity:"发布下一版报价",asOf:"2026-09-01T15:00:00+08:00",values:{validFrom:"2026-09-01T15:00:00+08:00",expiredAt:"2026-09-02T15:00:00+08:00",price:CNY(12900)}})`;

const cny = (minorUnits: number) => ({ currency: 'CNY', minorUnits });
async function save(session: ModelSession, program: string) {
  const scope = { contexts: 'all', createContexts: true } as const;
  const compiled = compileSource(program, {
    base: session.version(),
    model: session.getDocument(),
    scope,
  });
  if (compiled.status !== 'ready') throw Error(JSON.stringify(compiled));
  const applied = session.applyPlan(compiled.plan, scope);
  if (applied.status !== 'applied') throw Error(JSON.stringify(applied));
  const root = await mkdtemp(join(tmpdir(), 'evidence-pricing-'));
  try {
    await writeModelDirectory(root, applied.document);
    const { document, issues } = await readModelDirectory(root);
    expect(issues).toEqual([]);
    expect(strictValidateDomainModel(document).issues).toEqual([]);
    return document;
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

let model: DomainModelDocument;
let storyId: string;
const ref = (id: string) =>
  `${['original', 'promo', 'next'].includes(id) ? 'quotes' : storyId}#${id}`;
beforeAll(async () => {
  model = await save(
    createModelSession({ document: createEmptyDomainModel() }),
    pricing,
  );
  const story = model.stories.find(({ title }) => title === '促销切换时购课');
  if (!story) throw Error('Missing checkout');
  storyId = story.id;
});

function replay(document: DomainModelDocument) {
  const results = evaluateScenario(document, storyId);
  expect(results.flatMap(({ gaps }) => gaps)).toEqual([]);
  return (id: string) => {
    const result = results.find((step) => step.ref === ref(id));
    if (!result?.evidence?.instanceId) throw Error(`Missing ${id}`);
    return result;
  };
}

it('traces payment through its own bill and signed order to the selected offer, not the latest offer or bill', async () => {
  const revised = await save(
    createModelSession({ document: model }),
    nextEdition,
  );
  expect(replay(revised)('next').values.price).toEqual(cny(12900));
  for (const document of [model, revised]) {
    const step = replay(document);
    for (const [child, parent] of [
      ['pay', 'first-bill'],
      ['first-bill', 'early'],
      ['early', 'original'],
      ['boundary-bill', 'boundary'],
      ['boundary', 'promo'],
      ['later-bill', 'later'],
      ['later', 'promo'],
    ]) {
      expect(step(child).evidence?.parentInstanceIds).toEqual([
        step(parent).evidence?.instanceId,
      ]);
    }
    expect(step('original').values.price).toEqual(cny(19900));
    expect(step('early').values).toMatchObject({
      customer: '小林',
      agreed_price: cny(19900),
    });
    expect(step('first-bill').values.due).toEqual(cny(19900));
    expect(step('pay').values.paid).toEqual(cny(19900));
    expect(step('pay').evidence?.requestTransitions).toMatchObject([
      {
        requestInstanceId: step('first-bill').evidence?.instanceId,
        previousState: 'open',
        nextState: 'completed',
      },
    ]);
    expect(step('promo').values.price).toEqual(cny(9900));
    for (const id of ['boundary', 'later']) {
      expect(step(id).values).toMatchObject({
        customer: '小王',
        agreed_price: cny(9900),
      });
      expect(step(`${id}-bill`).values.due).toEqual(cny(9900));
    }
  }
});

it('keeps delayed payment at the signed price and exposes the missing original without rewriting simulation history', () => {
  const refs = new References();
  const base = createModelSession({ document: model }).version();
  const story = { kind: 'story' as const, id: refs.issue('story', storyId).id };
  const baseline = rehearse(model, { mode: 'replay', base, ref: story }, refs);
  if (!('mode' in baseline) || baseline.mode !== 'replay' || !baseline.passed)
    throw Error(JSON.stringify(baseline));
  const step = (field: string) => {
    const source = baseline.sources.find(
      (s) => s.field === field && equalJsonData(s.value, cny(19900)),
    );
    if (source?.ref.kind !== 'step') throw Error(`Missing ${field}`);
    return { kind: 'step' as const, id: source.ref.id };
  };
  const pay = step('values.paid');
  const original = step('values.price');
  const early = step('values.agreed_price');
  const delayed = rehearse(
    model,
    {
      mode: 'what_if',
      base,
      ref: story,
      changes: [{ kind: 'time', ref: pay, asOf: '2026-09-01T14:30:00+08:00' }],
    },
    refs,
  );
  expect(delayed).toMatchObject({
    status: 'ok',
    passed: true,
    provenance: 'simulation',
    gaps: [],
  });
  if (!('mode' in delayed) || delayed.mode !== 'what_if')
    throw Error(JSON.stringify(delayed));
  expect(delayed.data.diff).toContainEqual(
    expect.objectContaining({
      ref: pay,
      field: 'asOf',
      before: '2026-09-01T14:01:00+08:00',
      after: '2026-09-01T14:30:00+08:00',
    }),
  );
  expect(
    delayed.data.diff.some(({ field }) =>
      ['values.agreed_price', 'values.due', 'values.paid'].includes(field),
    ),
  ).toBe(false);
  const missing = rehearse(
    model,
    {
      mode: 'what_if',
      base,
      ref: story,
      changes: [{ kind: 'missing_evidence', ref: original }],
    },
    refs,
  );
  expect(missing).toMatchObject({
    passed: false,
    gaps: expect.arrayContaining([
      expect.objectContaining({ code: 'missing_evidence', ref: original }),
      expect.objectContaining({ code: 'execution_failed', ref: early }),
    ]),
  });
  expect(
    rehearse(model, { mode: 'replay', base, ref: story }, refs),
  ).toMatchObject({
    passed: true,
    provenance: 'simulation',
    sources: expect.arrayContaining([
      expect.objectContaining({
        ref: pay,
        field: 'values.paid',
        value: cny(19900),
      }),
      expect.objectContaining({
        ref: pay,
        field: 'asOf',
        value: '2026-09-01T14:01:00+08:00',
      }),
    ]),
  });
});

it('binds HTTP signing to the captured proposal and rejects wrong versions, altered terms and underpayment', () => {
  const { delivery, value: projection } = buildDeliveryWithExamples(
    model,
    {},
    (candidate) => {
      const value = projectAcceptanceTests(
        model,
        candidate.routes,
        storyId,
        candidate.openapi,
        { delivery: candidate },
      );
      return { value, includeExample: projectCompiledExample(value) };
    },
  );
  expect(
    delivery.diagnostics.filter(({ severity }) => severity === 'error'),
  ).toEqual([]);
  const proposal = model.entities.find(({ kind }) => kind === 'proposal');
  const product = model.entities.find(({ kind }) => kind === 'thing');
  expect(model.entities.some(({ kind }) => kind === 'rfp')).toBe(false);
  for (const source of [
    proposal,
    model.entities.find(
      ({ category, kind }) => category === 'evidence' && kind === 'contract',
    ),
  ])
    expect(model.relationships).toContainEqual(
      expect.objectContaining({
        kind: 'references',
        sourceRef: source?.id,
        targetRef: product?.id,
      }),
    );
  const { suite } = consumeAcceptancePlan(
    serializeAcceptancePlan(buildAcceptancePlan(model, projection)),
  );
  expect(projection.incompleteStories).toEqual([]);
  expect(projection.partialStories).toEqual([]);
  const flow = projection.flows.find(({ id }) => id === storyId);
  const step = (id: string) => {
    const item = flow?.steps.find((s) => s.ref === ref(id));
    if (!item) throw Error(`Missing HTTP ${id}`);
    return item;
  };
  for (const [order, offer] of [
    ['early', 'original'],
    ['boundary', 'promo'],
    ['later', 'promo'],
  ]) {
    const publication = step(offer);
    expect(publication.route).toMatchObject({
      purpose: 'propose',
      method: 'POST',
      entityRef: proposal?.id,
    });
    expect(publication.route.channelBasisRef).toBeUndefined();
    expect(delivery.openapi.paths[publication.route.path]?.post).toBeDefined();
    const sign = step(order);
    expect(sign.route).toMatchObject({
      purpose: 'sign',
      channelBasisRef: proposal?.id,
    });
    expect(delivery.openapi.paths[sign.route.path]?.post).toBeDefined();
    const [capture] = Object.values(sign.parameters);
    expect(publication.captures[capture]).toBe('$.id');
    expect(sign.inputs.agreed_price).toEqual(publication.inputs.price);
  }
  for (const [id, price] of [
    ['first-bill', 19900],
    ['boundary-bill', 9900],
    ['later-bill', 9900],
  ] as const) {
    expect(step(id).inputs).not.toHaveProperty('due');
    expect(step(id).assertions['$["due"]']).toEqual(cny(price));
  }
  expect(step('pay').inputs.paid).toEqual(cny(19900));
  for (const [id, basis, expectedRule] of [
    ['premature', 'promo', '采纳下单时有效的报价'],
    ['expired', 'original', '采纳下单时有效的报价'],
    ['mismatch', 'original', '成交价与采纳的报价一致'],
    ['underpaid', 'first-bill', '按本笔订单足额付款'],
  ]) {
    const refusal = suite.flows.find(
      ({ counterexample }) => counterexample?.counterexampleId === id,
    );
    const rejected = refusal?.steps.at(-1);
    const guard = model.rules.find(({ label }) => label === expectedRule);
    if (!guard) throw Error(`Missing ${expectedRule}`);
    expect(rejected, id).toMatchObject({
      status: 409,
      dependencies: expect.arrayContaining([ref(basis)]),
      assertions: {
        '$.code': 'guard.rejected',
        '$.failedRuleRef': guard.id,
      },
    });
    const producer = refusal?.steps.find(({ ref: key }) => key === ref(basis));
    const captures = Object.values(rejected?.parameters ?? {});
    expect(
      captures.some((name) => producer?.captures[name] === '$.id'),
      id,
    ).toBe(true);
  }
});
