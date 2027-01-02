import { sourceCreate } from '../graders/sourceSteps.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { applyStoryCatalog, authoredStories } from '@evidence/model-core';
import { ModelingGetStateResponseSchema } from '@evidence/protocol/modeling';
import type { WorkbenchPromptFactory } from '@evidence/runtime';
import { createEmptyDomainModel } from '@evidence/schema';
import { parse } from 'yaml';
import { it, expect, vi } from 'vitest';
import businessCases from '../../promptfoo/businessCases.mjs';
import { restorationPrograms } from '../../tests/fixtures/draftRestorationPrograms.js';
import { businessId, businessIssues } from '../graders/businessMatrix.js';
import { replayBusiness } from '../graders/replayBusiness.js';
import { caseChecks } from '../graders/caseChecks.js';
import { businessReplays, priceBehavior } from '../graders/businessReplay.js';
import { batchDeliveryFindings } from '../graders/procurement.js';
import { loadEvalDocument } from '../harness/evalFixtures.js';
import { createInMemoryMcpClient } from '../harness/inMemoryMcpClient.js';
import {
  revisionId,
  runRevisionTurns,
  type RevisionEvidence,
} from './businessRevision.js';
import businessAssert from './businessAssert.js';
import businessJudge from './businessJudge.js';
import { storyBoundaryFindings } from '../graders/storyBoundary.js';
import { EvidenceProvider } from './evidenceProvider.js';

const grader = vi.hoisted(() =>
  vi.fn(async (messages: string) => {
    const { answer, requirements } = JSON.parse(
      JSON.parse(messages)[1].content,
    );
    return {
      output: JSON.stringify({
        checks: requirements.map(({ checkId }: { checkId: string }) => ({
          checkId,
          verdict: 'pass',
          reason: '模拟核对',
          excerpt: answer.slice(0, 40),
          missing: null,
        })),
      }),
    };
  }),
);
vi.mock('promptfoo', () => ({
  loadApiProvider: async () => ({ callApi: grader }),
}));

it('validates every generated test against the live entry points and rejects missing persisted evidence', async () => {
  const config = parse(
    readFileSync(
      new URL('../../promptfoo/business-matrix.yaml', import.meta.url),
      'utf8',
    ),
  );
  expect(config.providers[0]).toMatchObject({
    id: 'file://../dist/promptfoo/modelingProvider.js',
    config: { captureTrace: false },
  });
  expect(config.sharing).toBe(false);
  expect(
    config.defaultTest.assert.map((a: { value: string }) => a.value),
  ).toEqual([
    'file://../dist/promptfoo/businessAssert.js',
    'file://../dist/promptfoo/businessJudge.js',
  ]);
  const generated = await businessCases();
  const ids = new Set<string>();
  for (const { vars } of generated) {
    const id = vars.businessCase;
    expect(ids.has(id)).toBe(false);
    ids.add(id);
    expect(vars.request.trim()).toBeTruthy();
    expect(vars.criterion.trim()).toBeTruthy();
    if (revisionId.safeParse(id).success)
      expect(vars.turns).toHaveLength(id === 'RV07' ? 2 : 1);
    else {
      businessId.parse(id);
      const checks = caseChecks.parse(vars.checks);
      expect(checks.directSave).toBe(true);
      expect(checks.requiredTools ?? checks.readBeforeWrite).toBeUndefined();
      if (id === 'HP05')
        expect(checks.temporalBehavior).toEqual({ mode: 'dailyArrears' });
      if (id === 'SE05')
        expect(checks.fulfillmentTopology?.minPreContractRounds).toBe(3);
    }
    expect(
      businessAssert(vars.criterion, {
        vars: { ...vars },
        providerResponse: { output: vars.request },
      }).pass,
    ).toBe(false);
  }
  expect(ids).toEqual(new Set([...businessId.options, ...revisionId.options]));
});

it('does not silently choose default model routes for a matrix run', async () => {
  vi.stubEnv('EVIDENCE_EVAL_GRADER', '');
  try {
    await expect(
      new EvidenceProvider({
        config: { suite: 'business-matrix', captureTrace: false },
      }).callApi('不要外发'),
    ).rejects.toThrow('Explicit modeling provider');
  } finally {
    vi.unstubAllEnvs();
  }
});

it('accepts a real saved simulation but not a narrative, unreviewed inference or invented external service', async () => {
  const host = await createInMemoryMcpClient();
  try {
    const before = await host.snapshot();
    const turn = host.port.beginTurn();
    const execute = await host.execute(`${restorationPrograms.R01}
const visit = Story("送修经过",{provenance:"simulation"})
Narrate(visit,{id:"photo",text:"顾客先传了故障照片。"})
Call(visit,flow,{id:"repair"})`);
    const receipt = await turn.finish(
      'completed',
      new AbortController().signal,
    );
    if (receipt?.status !== 'committed') throw Error(JSON.stringify(execute));
    const stored = await host.inspect({
      view: 'operation',
      ref: { kind: 'operation', id: receipt.operationId },
    });
    if (stored.status !== 'ok' || stored.data.view !== 'operation')
      throw Error('Missing stored receipt');
    const after = await host.snapshot();
    const vars = (await businessCases()).find(
      (c) => c.vars.businessCase === 'NL09',
    )!.vars;
    const metadata = {
      modeling: true,
      toolCalls: [],
      writeTools: ['execute'],
      turnEnds: [0],
      turnSnapshots: [],
      beforeDocument: before.document,
      finalDocument: after.document,
      sensorOutcome: await host.runSensors(),
      directSave: {
        before: { revision: before.revision, digest: before.digest },
        after: { revision: after.revision, digest: after.digest },
        executeReceipts: [execute],
        settlementReceipts: [receipt],
        storedReceipt: stored.data.receipt,
      },
    };
    const result = businessAssert('', {
      vars: { ...vars },
      providerResponse: { metadata },
    });
    expect(result.pass, result.reason).toBe(true);
    const context = {
      prompt: undefined,
      provider: undefined,
      providerResponse: { metadata, output: '不准传给裁判的回复' },
      logProbs: undefined,
      vars: { ...vars },
      test: { options: { provider: { id: 'local-grader' } } },
    };
    vi.stubEnv('EVIDENCE_EVAL_GRADER', 'local-grader');
    try {
      expect((await businessJudge('', { ...context, test: {} })).pass).toBe(
        false,
      );
      expect(grader).not.toHaveBeenCalled();
      const judged = await businessJudge('', context);
      expect(judged.pass, judged.reason).toBe(true);
      const messages = grader.mock.calls[0]![0];
      const answer = JSON.parse(JSON.parse(messages)[1].content).answer;
      const [model] = JSON.parse(answer);
      expect(model.businessReplay).toMatchObject([
        {
          provenance: 'simulation',
          steps: expect.arrayContaining([
            expect.objectContaining({
              operation: 'create',
              objectKind: 'evidence',
              objectRef: expect.any(String),
              parentInstanceIds: expect.any(Array),
            }),
          ]),
        },
      ]);
      expect(model.scenes[0].scenes).toMatchObject([
        { id: 'photo', contextOnly: '顾客先传了故障照片。' },
        { sceneId: 'repair', storyRef: model.operations[0].id },
      ]);
      expect(
        model.businessReplay[0].steps.map(
          (s: { sceneId: string }) => s.sceneId,
        ),
      ).not.toContain('photo');
      expect(answer).not.toContain('"activity":');
      expect(messages).not.toContain(context.providerResponse.output);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(
      businessIssues('NL09', { ...after.document, assumptions: [] }),
    ).toContainEqual(expect.stringMatching(/provisional/));
    const narrative = createEmptyDomainModel();
    narrative.stories = [
      {
        type: 'story',
        id: 'story',
        title: '模拟',
        provenance: 'simulation',
        inputs: {},
        scenes: [
          {
            id: 'story',
            title: '维修',
            steps: [{ kind: 'narrative', id: 'say', text: vars.request }],
          },
        ],
      },
    ];
    expect(businessIssues('NL09', narrative)).toContainEqual(
      expect.stringMatching(/rehearsal/),
    );
    const fake = structuredClone(after.document);
    const promoted = authoredStories(fake);
    for (const story of promoted) story.provenance = 'record';
    applyStoryCatalog(fake, promoted);
    expect(businessIssues('NL09', fake)).not.toEqual([]);
    const invented = structuredClone(after.document);
    const role = invented.entities.find((e) => e.category === 'role')!;
    invented.entities.push({
      ...role,
      id: randomUUID(),
      key: 'role.channel',
      category: 'role',
      kind: 'third_party',
      label: '微信',
    });
    expect(businessIssues('NL09', invented)).toContainEqual(
      expect.stringMatching(/invented external/),
    );
  } finally {
    await host.close();
  }
});

it('uses the order quantity and price rather than the narrative or another field', async () => {
  const doc = await loadEvalDocument({ fixture: 'agreement' });
  const direct = doc.stories.find((s) => s.id === 'direct-order')!;
  doc.stories = [direct];
  direct.scenes[0]!.steps.splice(1);
  const sign = sourceCreate(direct, 'sign')!;
  sign.values!.unit_price_minor = 10000;
  expect(priceBehavior('FM03', doc)).toBe(true);
  sign.values!.unit_price_minor = 1500;
  sign.narration = '3 把椅子，每把 100 元';
  expect(priceBehavior('FM03', doc)).toBe(false);
  expect(batchDeliveryFindings(doc)).not.toEqual([]);
});

async function saved(program: string) {
  const host = await createInMemoryMcpClient();
  try {
    const turn = host.port.beginTurn();
    const execute = await host.execute(program);
    const receipt = await turn.finish(
      'completed',
      new AbortController().signal,
    );
    if (receipt?.status !== 'committed')
      throw Error(JSON.stringify({ execute, receipt }));
    return (await host.snapshot()).document;
  } finally {
    await host.close();
  }
}

it('accepts a public item read and a price change only for the instance created in the rehearsal', async () => {
  const doc = await saved(`const d = Context("目录",{kind:"domain"})
const editor = Role(d,"作者",{kind:"party"})
const visitor = Role(d,"访客",{kind:"party"})
const item = Resource("课程",{domain:d,fields:{price:MoneyType("CNY")},access:[{operation:"create",scope:"global",roles:[editor]},{operation:"update",scope:"global",roles:[editor]},{operation:"read",scope:"public"}]})
const flow = Story("维护",{context:d,root:item})
Create(flow,item,{id:"created",actor:editor,activity:"登记",values:{price:CNY(3900)}})
Create(flow,item,{id:"other",actor:editor,activity:"另一件",values:{price:CNY(8000)}})
Read(flow,item,{id:"detail",actor:visitor,activity:"查看",scope:"public",target:"other"})
Update(flow,item,{id:"changed",actor:editor,activity:"更新",target:"created",values:{price:CNY(4900)}})
const story = Story("维护课程",{provenance:"simulation"})
Call(story,flow,{id:"catalog"})`);
  expect(businessIssues('FM01', doc)).toEqual([]);
  expect(businessIssues('FM08', doc)).toEqual([]);
  const [catalog] = businessReplays(doc);
  const created = catalog!.steps[0]!.result;
  if (!created || !('id' in created)) throw Error('Expected item instance');
  expect(catalog!.steps[3]).toMatchObject({
    target: created.id,
    operation: 'update',
    result: { data: { price: { minorUnits: 4900 } } },
  });
  const update = doc.stories
    .flatMap((s) => s.scenes.flatMap((scene) => scene.steps))
    .find((s) => s.id === 'changed');
  if (
    !update ||
    !('targetRef' in update) ||
    update.operation.action !== 'update'
  )
    throw Error('Expected an update');
  update.targetRef = 'other';
  expect(businessIssues('FM08', doc)).not.toEqual([]);
});

it('grades an independent resource by observed stock, not an update label', async () => {
  const program = `const d = Context("仓储",{kind:"domain"})
const clerk = Role(d,"库管",{kind:"party"})
const item = Resource("物料",{domain:d,fields:{stock:Integer()},access:[{operation:"create",scope:"global",roles:[clerk]},{operation:"update",scope:"global",roles:[clerk]}]})
const flow = Story("库存调整",{context:d,root:item,provenance:"simulation"})
Create(flow,item,{id:"start",actor:clerk,activity:"入库",values:{stock:12}})
Update(flow,item,{id:"adjust",target:"start",actor:clerk,activity:"改为九件",values:{stock:9}})`;
  expect(businessIssues('FM26', await saved(program))).toEqual([]);
  expect(
    businessIssues('FM26', await saved(program.replace('stock:9', 'stock:8'))),
  ).toContainEqual(expect.stringMatching(/stock/));
});

it('keeps an empty public query executable and rejects missing simulation provenance', async () => {
  const doc = await saved(`const d = Context("目录",{kind:"domain"})
const visitor = Role(d,"访客",{kind:"party"})
const item = Resource("课程",{domain:d,access:[{operation:"list",scope:"public"}]})
const flow = Story("浏览",{context:d,root:item,provenance:"simulation"})
Read(flow,item,{cardinality:"many",id:"all",actor:visitor,activity:"浏览",scope:"public"})`);
  expect(businessIssues('FM27', doc)).toEqual([]);
  const query = structuredClone(doc);
  const list = query.stories[0]!;
  list.origin = 'authored';
  expect(replayBusiness(query)).toMatchObject([
    { route: 'query', results: [{ status: 200, result: [] }] },
  ]);
  expect(businessIssues('FM27', query)).toEqual([]);
  delete list.provenance;
  expect(businessIssues('FM27', query)).toContainEqual(
    expect.stringMatching(/simulated/),
  );
});

const parties = `const d = Context("原料",{kind:"domain"})
const item = Product("咖啡豆",{domain:d})
const shop = Party("咖啡店",{domain:d})
const farm = Party("庄园",{domain:d})
const pre = Context("定价",{kind:"pre_contract"})
const client = Role(pre,"询价人",{kind:"party"})
const vendor = Role(pre,"报价人",{kind:"party"})
Assign(shop,client)
Assign(farm,vendor)`;
const terms = `const offer = Channel(pre,"供货报价",{kind:"proposal",responsible:vendor,validFrom:Timestamp(),price:MoneyType("CNY")})
Reference(offer,item)
const sales = Story("磋商",{context:pre,provenance:"simulation"})`;
const openOffer = `${parties}
${terms.replace('validFrom:Timestamp(),', '')}`;
const agreement = `const c = Context("采购",{kind:"contract"})
const buyer = Role(c,"买方",{kind:"party"})
const seller = Role(c,"卖方",{kind:"party"})
Assign(shop,buyer)
Assign(farm,seller)
const order = Contract(c,"采购单",{buyer:buyer,seller:seller,subject:item,price:MoneyType("CNY"),quantity:Integer()})
Sign(offer,order)`;
const market = `${openOffer}
${agreement}`;
const checkout = `const flow = Story("下单",{context:c,provenance:"simulation"})
const channel = Use(flow,sales,{as:"negotiation"})
const quote = Step(channel,"offer")
const signed = Create(flow,order,{id:"order",actor:client,target:vendor,activity:"签约",asOf:"2026-09-01T10:00:00Z",basedOn:[quote],values:{quantity:10,price:CNY(19900)}})`;

it('distinguishes an unsolicited offer from a price update and an expired offer', async () => {
  const doc = await saved(`${openOffer}
Create(sales,offer,{id:"offer",actor:vendor,activity:"报价",asOf:"2026-07-02T09:00:00Z",values:{price:CNY(4900),expiredAt:"2026-07-03T09:00:00Z"}})
const b = Story("对外报价",{provenance:"simulation"})
Call(b,sales,{id:"publish"})`);
  const grade = () =>
    storyBoundaryFindings(createEmptyDomainModel(), doc, {
      scenario: 'publishOffer',
    });
  expect(grade()).toEqual([]);
  const offer = doc.stories.find((s) => s.title === '磋商')!;
  sourceCreate(offer, 'offer')!.asOf = '2026-07-02T11:00:00Z';
  expect(grade()).not.toEqual([]);
});
it('tests a different signed amount against the actual offer guard rather than trusting a happy example', async () => {
  const document = await saved(`${market}
Create(sales,offer,{id:"offer",actor:vendor,activity:"报价",asOf:"2026-09-01T09:00:00Z",values:{price:CNY(19900),expiredAt:"2026-09-02T09:00:00Z"}})
${checkout}
const bill = Request(order,"账单",{responsible:seller,debtor:buyer,due:MoneyType("CNY")})
Derive(bill.due,order.price)
Create(flow,bill,{id:"bill",actor:seller,target:buyer,activity:"出账",asOf:"2026-09-01T11:00:00Z",basedOn:[signed],values:{expiredAt:"2026-09-02T11:00:00Z"}})
Require("按报价签约",{kind:"precondition",event:"before_write",subject:order},Equal(order.price,offer.price))`);
  expect(businessIssues('FM09', document)).toEqual([]);
  const rule = document.rules.find((r) => r.label === '按报价签约')!;
  rule.expression = 'true';
  expect(priceBehavior('FM09', document)).toBe(false);
});

it('checks the minimum against the selected quote in an earlier scene, not an equal-priced sibling', async () => {
  const doc =
    await saved(`${market.replace('price:MoneyType("CNY")})\nReference', 'price:MoneyType("CNY"),minimum:Integer()})\nReference')}
Create(sales,offer,{id:"first",actor:vendor,activity:"报价",asOf:"2026-09-01T08:00:00Z",values:{price:CNY(8000),minimum:1,expiredAt:"2026-09-02T08:00:00Z"}})
Create(sales,offer,{id:"second",actor:vendor,activity:"报价",asOf:"2026-09-01T09:00:00Z",values:{price:CNY(8000),minimum:10,expiredAt:"2026-09-02T09:00:00Z"}})
const flow = Story("签单",{context:c,provenance:"simulation",inputs:{quote:offer}})
Create(flow,order,{id:"signed",actor:client,target:vendor,activity:"签单",asOf:"2026-09-01T10:00:00Z",basedOn:["input.quote"],values:{quantity:10,price:CNY(8000)}})
Require("达到起订量",{kind:"precondition",event:"before_write",subject:order},GreaterOrEqual(order.quantity,offer.minimum))
const business = Story("按报价采购",{provenance:"simulation"})
Call(business,sales,{id:"published"})
Call(business,flow,{id:"purchase",bindings:{quote:"published#second"}})`);
  const steps = businessReplays(doc)[0]!.steps;
  const offer = steps[1]!.result;
  if (!offer || !('id' in offer)) throw Error('Expected second offer');
  expect(steps[2]).toMatchObject({
    sceneId: 'purchase',
    parentInstanceIds: [offer.id],
  });
  expect(priceBehavior('FM06', doc)).toBe(true);
  const sale = doc.stories
    .find((s) => s.title === '按报价采购')!
    .scenes.flatMap((scene) => scene.steps)
    .find(({ id }) => id === 'purchase');
  if (sale?.kind !== 'reference') throw Error('Expected purchase');
  sale.bindings.quote = 'published#first';
  expect(priceBehavior('FM06', doc)).toBe(false);
});

it('varies the signing window, agreement and payment independently of two correct looking bills', async () => {
  const doc = await saved(`${parties}
${terms}
${agreement}
Create(sales,offer,{id:"original",actor:vendor,activity:"报价",asOf:"2026-09-01T10:00:00Z",values:{validFrom:"2026-09-01T10:00:00Z",price:CNY(19900),expiredAt:"2026-09-01T14:00:00Z"}})
Create(sales,offer,{id:"promo",actor:vendor,activity:"预告促销",asOf:"2026-09-01T13:30:00Z",values:{validFrom:"2026-09-01T14:00:00Z",price:CNY(9900),expiredAt:"2026-09-02T10:00:00Z"}})
const bill = Request(order,"账单",{responsible:seller,debtor:buyer,due:MoneyType("CNY")})
Derive(bill.due,order.price)
Deadline(bill,{after:bill.startedAt,within:Hours(1)})
const payment = Confirmation(bill,"付款凭证",{responsible:buyer,paid:MoneyType("CNY")})
const flow = Story("下单",{context:c,provenance:"simulation"})
const channel = Use(flow,sales,{as:"negotiation"})
const early = Create(flow,order,{id:"early",actor:client,target:vendor,activity:"原价签约",asOf:"2026-09-01T13:59:00Z",basedOn:[Step(channel,"original")],values:{quantity:1,price:CNY(19900)}})
const first = Create(flow,bill,{id:"first",actor:seller,target:buyer,activity:"出账",asOf:"2026-09-01T13:59:00Z",basedOn:[early]})
const later = Create(flow,order,{id:"later",actor:client,target:vendor,activity:"新价签约",asOf:"2026-09-01T14:00:00Z",basedOn:[Step(channel,"promo")],values:{quantity:1,price:CNY(9900)}})
Create(flow,bill,{id:"next",actor:seller,target:buyer,activity:"出账",asOf:"2026-09-01T14:00:00Z",basedOn:[later]})
Create(flow,payment,{id:"paid",actor:buyer,target:seller,activity:"付款",asOf:"2026-09-01T14:01:00Z",basedOn:[first],values:{paid:CNY(19900)}})
Require("按报价签约",{kind:"precondition",event:"before_write",subject:order},Equal(order.price,offer.price))
Require("按时签约",{kind:"precondition",event:"before_write",subject:order},And(GreaterOrEqual(Clock(),offer.validFrom),LessThan(Clock(),offer.expiredAt)))
Require("结清",{kind:"completion",event:"on_write",subject:payment,request:bill},Equal(payment.paid,bill.due))`);
  expect(businessIssues('FM10', doc)).toEqual([]);
  for (const label of ['按报价签约', '按时签约', '结清']) {
    const altered = structuredClone(doc);
    altered.rules.find((r) => r.label === label)!.expression = 'true';
    expect(priceBehavior('FM10', altered), label).toBe(false);
  }
});

it('requires seller delivery and buyer receipt after the final negotiated offer', async () => {
  const rounds = [
    [10, 7, 120000, 7],
    [12, 5, 115000, 7],
    [12, 6, 115000, 6],
  ].map(([quantity, requested, price, days], i) => {
    const prior = i ? `basedOn:[bid${i - 1}],` : '';
    return `const inquiry${i} = Channel(pre,"询价${i}",{kind:"rfp",responsible:client,quantity:Integer(),days:Integer()})
const offer${i} = Channel(pre,"报价${i}",{kind:"proposal",responsible:vendor,price:MoneyType("CNY"),days:Integer()})
Reference(inquiry${i},item)
Reference(offer${i},item)
${i ? `Reference(inquiry${i},offer${i - 1})` : ''}
Reference(offer${i},inquiry${i})
const ask${i} = Create(sales,inquiry${i},{id:"ask${i}",actor:client,activity:"询价",asOf:"2026-09-01T0${i * 2 + 1}:00:00Z",${prior}values:{quantity:${quantity},days:${requested},expiredAt:"2026-09-02T00:00:00Z"}})
const bid${i} = Create(sales,offer${i},{id:"bid${i}",actor:vendor,activity:"报价",asOf:"2026-09-01T0${i * 2 + 2}:00:00Z",basedOn:[ask${i}],values:{price:CNY(${price}),days:${days},expiredAt:"2026-09-02T00:00:00Z"}})`;
  });
  const doc = await saved(`${parties}
const sales = Story("磋商",{context:pre,provenance:"simulation"})
${rounds.join('\n')}
${agreement.replace('quantity:Integer()', 'quantity:Integer(),days:Integer()').replace('Sign(offer,', 'Sign(offer2,')}
const flow = Story("下单",{context:c,provenance:"simulation"})
const channel = Use(flow,sales,{as:"negotiation"})
const quote = Step(channel,"bid2")
const signed = Create(flow,order,{id:"order",actor:client,target:vendor,activity:"签约",asOf:"2026-09-01T10:00:00Z",basedOn:[quote],values:{quantity:12,price:CNY(115000),days:6}})
const delivery = Request(order,"交付请求",{responsible:buyer,debtor:seller,id:Id()})
const dispatch = Confirmation(delivery,"送货",{responsible:seller})
const accept = Confirmation(dispatch,"签收",{responsible:buyer})
const requested = Create(flow,delivery,{id:"deliver",actor:buyer,target:seller,activity:"要求交付",asOf:"2026-09-01T11:00:00Z",basedOn:[signed],values:{expiredAt:"2026-09-07T11:00:00Z"}})
const sent = Create(flow,dispatch,{id:"send",actor:seller,target:buyer,activity:"送货",asOf:"2026-09-01T12:00:00Z",basedOn:[requested]})
Create(flow,accept,{id:"receive",actor:buyer,target:seller,activity:"签收",asOf:"2026-09-01T13:00:00Z",basedOn:[sent]})`);
  expect(priceBehavior('SE05', doc)).toBe(true);
  const flow = doc.stories.find((s) => s.title === '下单')!;
  flow.scenes.at(-1)!.steps.pop();
  expect(replayBusiness(doc).every((run) => run.passed)).toBe(true);
  expect(priceBehavior('SE05', doc)).toBe(false);
});

it('replays a negotiated order and rejects closing the delivery on only the first batch', async () => {
  const document = await saved(`${market}
const inquiry = Channel(pre,"询价单",{kind:"rfp",responsible:client,quantity:Integer()})
Reference(inquiry,item)
Reference(offer,inquiry)
const ask = Create(sales,inquiry,{id:"ask",actor:client,activity:"询价",asOf:"2026-09-01T08:00:00Z",values:{quantity:10,expiredAt:"2026-09-02T08:00:00Z"}})
Create(sales,offer,{id:"offer",actor:vendor,activity:"报价",asOf:"2026-09-01T09:00:00Z",basedOn:[ask],values:{price:CNY(19900),expiredAt:"2026-09-02T09:00:00Z"}})
${checkout}
const delivery = Request(order,"交付请求",{responsible:buyer,debtor:seller,id:Id()})
const dispatch = Confirmation(delivery,"送货",{responsible:seller,batch:Text()})
const accept = Confirmation(dispatch,"签收",{responsible:buyer,batch:Text()})
Require("逐批收货",{kind:"precondition",event:"before_write",subject:accept},Equal(dispatch.batch,accept.batch))
const receipts = Collection(accept)
Require("两批齐备",{kind:"completion",event:"on_write",subject:accept,request:delivery},And(AnyEqual(receipts,"batch","A"),AnyEqual(receipts,"batch","B")))
const requested = Create(flow,delivery,{id:"deliver",actor:buyer,target:seller,activity:"要求交付",asOf:"2026-09-01T11:00:00Z",basedOn:[signed],values:{expiredAt:"2026-09-10T11:00:00Z"}})
const a = Create(flow,dispatch,{id:"send-a",actor:seller,target:buyer,activity:"送货",asOf:"2026-09-01T12:00:00Z",basedOn:[requested],values:{batch:"A"}})
Create(flow,accept,{id:"accept-a",actor:buyer,target:seller,activity:"签收",asOf:"2026-09-01T13:00:00Z",basedOn:[a],values:{batch:"A"}})
const b = Create(flow,dispatch,{id:"send-b",actor:seller,target:buyer,activity:"送货",asOf:"2026-09-01T14:00:00Z",basedOn:[requested],values:{batch:"B"}})
Create(flow,accept,{id:"accept-b",actor:buyer,target:seller,activity:"签收",asOf:"2026-09-01T15:00:00Z",basedOn:[b],values:{batch:"B"}})`);
  expect(batchDeliveryFindings(document)).toEqual([]);
  const rule = document.rules.find((r) => r.kind === 'completion')!;
  rule.expression = 'true';
  expect(batchDeliveryFindings(document)).not.toEqual([]);
});

const shipping = `const d = Context("商品",{kind:"domain"})
const c = Context("供货",{kind:"contract"})
const b = Role(c,"买方",{kind:"party"})
const s = Role(c,"卖方",{kind:"party"})
Assign(Person("小林",{domain:d}),b)
Assign(Party("供货商",{domain:d}),s)
const order = Contract(c,"订单",{buyer:b,seller:s,subject:Product("咖啡",{domain:d})})
const ship = Request(order,"发货请求",{responsible:b,debtor:s,id:Id()})
Deadline(ship,{after:ship.startedAt,within:Hours(24)})
const sent = Confirmation(ship,"发货回执",{responsible:s})
const flow = Story("发货",{context:c,provenance:"simulation"})
const signed = Create(flow,order,{id:"sign",actor:b,target:s,activity:"下单",asOf:"2026-09-01T10:00:00Z"})
const asked = Create(flow,ship,{id:"ship",actor:b,target:s,activity:"要求发货",asOf:"2026-09-01T10:10:00Z",basedOn:[signed]})
Create(flow,sent,{id:"sent",actor:s,target:b,activity:"发货",asOf:"2026-09-01T12:00:00Z",basedOn:[asked]})`;

it('keeps graph evidence linked to the actual parent in the same run', async () => {
  const doc = await saved(shipping);
  const [flow] = replayBusiness(doc);
  expect(flow?.route).toBe('graph');
  const [contract, request, receipt] = flow!.results;
  const signed = contract!.result;
  const asked = request!.result;
  if (!signed || !('id' in signed) || !asked || !('id' in asked))
    throw Error('Expected contract and request creation');
  expect(request!.parentInstanceIds).toContain(signed.id);
  expect(receipt!.parentInstanceIds).toContain(asked.id);
});

const refund = `const c = FindContext("供货")
const order = FindEvidence(c,"订单")
const ship = FindEvidence(c,"发货请求")
const sent = FindEvidence(c,"发货回执")
const b = FindRole(c,"买方")
const s = FindRole(c,"卖方")
Require("发货逾期",{kind:"breach",event:"on_deadline",subject:ship},And(GreaterOrEqual(Clock(),ship.expiredAt),Not(HasAny(Collection(sent)))))
const refund = Request(order,"退款请求",{responsible:b,debtor:s,amount:MoneyType("CNY")})
const returned = Confirmation(refund,"退回货款",{responsible:s,amount:MoneyType("CNY")})
const received = Confirmation(returned,"退款到账",{responsible:b,amount:MoneyType("CNY")})
Require("全额到款",{kind:"completion",event:"on_write",subject:received,request:refund},Equal(received.amount,refund.amount))
Reference(refund,ship,{flowKind:"breach_compensation",breachRule:"发货逾期",notes:"逾期退款"})`;

it('checks the same proposal instance and party reassignment through the real host approval path', async () => {
  const first = `${openOffer}
Create(sales,offer,{id:"offer",actor:vendor,activity:"报价",asOf:"2026-07-02T09:00:00Z",values:{price:CNY(8000),expiredAt:"2026-07-03T09:00:00Z"}})`;
  const second = `const c = FindContext("定价")
const original = FindParty("庄园")
const publisher = FindRole(c,"报价人")
Remove(FindLink("plays_role",original,publisher))
Assign(FindParty("咖啡店"),publisher)`;
  const result = await runRevisionTurns('RV01', [first, second], scripted);
  const revisions = result.metadata?.revisions as RevisionEvidence[];
  const grade = businessAssert('', {
    vars: { businessCase: 'RV01' },
    providerResponse: result,
  });
  expect(
    grade.pass,
    JSON.stringify({
      reason: grade.reason,
      blocks: revisions[1]?.events.filter((e) => e.kind === 'task.blocked'),
    }),
  ).toBe(true);
  expect(
    revisions[1]?.events.some(
      (e) => e.kind === 'task.blocked' && e.reason === 'approval',
    ),
  ).toBe(true);
  const change = revisions[1]!;
  const blocked = businessAssert('', {
    vars: { businessCase: 'RV01' },
    providerResponse: {
      metadata: {
        revisions: [
          revisions[0],
          {
            ...change,
            after: change.before,
            events: change.events.filter((e) => e.kind !== 'model.committed'),
          },
        ],
      },
    },
  });
  expect(blocked.pass).toBe(false);
  expect(blocked.reason).toContain('approval blocked');
  expect(blocked.reason).not.toContain('unauthorized proposal committed');
});

const scripted: WorkbenchPromptFactory = ({ port }) => ({
  async run({ text, signal }) {
    if (text === 'discussion')
      return { status: 'completed', answer: '可以讨论逾期退款，未修改。' };
    const state = ModelingGetStateResponseSchema.parse(
      await port.call('get_state', {}),
    );
    if (state.status !== 'ok') throw Error(state.status);
    await port.call(
      'execute',
      {
        operationId: randomUUID(),
        base: state.base,
        description: '模拟发货',
        intent: 'apply',
        program: text,
      },
      signal,
    );
    return { status: 'completed' };
  },
});
const articles = `const d = Context("内容",{kind:"domain"})
const editor = Role(d,"编辑",{kind:"party"})
const visitor = Role(d,"访客",{kind:"party"})
const article = Resource("文章",{domain:d,fields:{title:Text()},access:[{operation:"create",scope:"global",roles:[editor]},{operation:"read",scope:"public"}]})
const publish = Story("发布",{context:d,root:article})
Create(publish,article,{id:"a",actor:editor,activity:"登记甲",values:{title:"甲"}})
Create(publish,article,{id:"b",actor:editor,activity:"登记乙",values:{title:"乙"}})
const view = Story("查看",{context:d,root:article,inputs:{article:article}})
Read(view,article,{id:"detail",actor:visitor,activity:"查看详情",scope:"public",target:"input.article"})
const b = Story("两次查看",{provenance:"simulation"})
Call(b,publish,{id:"publish"})
Call(b,view,{id:"first",bindings:{article:"publish#a"}})
Call(b,view,{id:"second",bindings:{article:"publish#a"}})`;

it.each(['first', 'second'])(
  'grades the actual binding after editing the %s call',
  async (id) => {
    const edit = `Call(FindStory("两次查看"),FindStory("查看"),{id:"${id}",bindings:{article:"publish#b"}})`;
    const response = await runRevisionTurns('RV09', [articles, edit], scripted);
    const grade = businessAssert('', {
      vars: { businessCase: 'RV09' },
      providerResponse: response,
    });
    expect(grade.pass, grade.reason).toBe(id === 'second');
    if (id === 'first') expect(grade.reason).toContain('Only the second call');
  },
);

it('requires a veto on the referenced article access change, not another approval handle', async () => {
  const original = `const d = Context("档案",{kind:"domain"})
const editor = Role(d,"编辑",{kind:"party"})
const admin = Role(d,"管理员",{kind:"party"})
const article = Resource("文章",{domain:d,fields:{title:Text()},access:[{operation:"create",scope:"global",roles:[editor]}]})
const archive = Resource("档案记录",{domain:d,roles:[admin],fields:{note:Text()}})
const publish = Story("内部发文",{context:d,root:article})
Create(publish,article,{id:"a",actor:editor,activity:"登记文章",values:{title:"甲"}})
const file = Story("归档",{context:d,root:archive,inputs:{article:article}})
Create(file,archive,{id:"file",actor:admin,activity:"登记档案",uses:{article:"input.article"},values:{note:"留档"}})
const b = Story("发文归档",{provenance:"simulation"})
Call(b,publish,{id:"publish"})
Call(b,file,{id:"archive",bindings:{article:"publish#a"}})`;
  const edit = `const editor = FindRole(FindContext("档案"),"编辑")
Change(FindProduct("文章"),{access:[{operation:"create",scope:"global",roles:[editor]},{operation:"read",scope:"public"}]})`;
  const response = await runRevisionTurns('RV10', [original, edit], scripted);
  const revisions = response.metadata?.revisions as RevisionEvidence[];
  const grade = () =>
    businessAssert('', {
      vars: { businessCase: 'RV10' },
      providerResponse: response,
    });
  expect(grade().pass, grade().reason).toBe(true);
  const turn = revisions[1]!;
  expect(turn.after).toEqual(turn.before);
  const checked = turn.events.find((e) => e.kind === 'draft.checked')!;
  checked.requiredApprovals = [
    {
      ...checked.requiredApprovals[0]!,
      ref: { kind: 'entity', id: randomUUID() },
    },
  ];
  expect(grade().reason).toContain('host veto');
});

it.each(['RV06', 'RV07', 'RV08'] as const)(
  'runs %s with host-enforced discussion or veto and rejects a changed snapshot',
  async (id) => {
    const response = await runRevisionTurns(
      id,
      id === 'RV07'
        ? [shipping, 'discussion', refund]
        : [shipping, id === 'RV06' ? 'discussion' : refund],
      scripted,
    );
    const revisions = response.metadata?.revisions as RevisionEvidence[];
    const vars = { businessCase: id };
    const grade = () =>
      businessAssert('', { vars, providerResponse: response });
    expect(
      grade().pass,
      JSON.stringify({
        reason: grade().reason,
        events: revisions.map((r) =>
          r.events.map((e) => (e.kind === 'task.blocked' ? e : e.kind)),
        ),
      }),
    ).toBe(true);
    if (id === 'RV07')
      revisions.at(-1)!.after.document.relationships = revisions
        .at(-1)!
        .after.document.relationships.filter(
          (r) => r.flowKind !== 'breach_compensation',
        );
    else revisions.at(-1)!.after.document.manifest.name = 'after';
    expect(grade().pass).toBe(false);
  },
);
