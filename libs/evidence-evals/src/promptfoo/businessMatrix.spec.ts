import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { applyStorySources, storySources } from '@evidence/model-core';
import { ModelingGetStateResponseSchema } from '@evidence/protocol/modeling';
import type { WorkbenchPromptFactory } from '@evidence/runtime';
import { createEmptyDomainModel } from '@evidence/schema';
import { parse } from 'yaml';
import { it, expect, vi } from 'vitest';
import businessCases from '../../promptfoo/businessCases.mjs';
import { restorationPrograms } from '../../tests/fixtures/draftRestorationPrograms.js';
import { businessId, businessIssues } from '../graders/businessMatrix.js';
import { caseChecks } from '../graders/caseChecks.js';
import { priceBehavior } from '../graders/businessReplay.js';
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
    const execute = await host.execute(restorationPrograms.R01);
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
      expect(answer).toContain('parentInstanceIds');
      expect(answer).not.toContain('"activity":');
      expect(messages).not.toContain(context.providerResponse.output);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(
      businessIssues('NL09', { ...after.document, assumptions: [] }),
    ).toContainEqual(expect.stringMatching(/provisional/));
    const narrative = createEmptyDomainModel();
    narrative.businessStories = [
      {
        type: 'business_story',
        id: 'story',
        title: '模拟',
        provenance: 'simulation',
        inputs: {},
        scenes: [
          {
            kind: 'narrative',
            id: 'say',
            sectionId: 'story',
            title: '维修',
            text: vars.request,
          },
        ],
      },
    ];
    expect(businessIssues('NL09', narrative)).toContainEqual(
      expect.stringMatching(/rehearsal/),
    );
    const fake = structuredClone(after.document);
    fake.businessStories?.forEach((s) => (s.provenance = 'record'));
    for (const story of fake.stories) delete story.provenance;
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
  doc.stories = [{ ...direct, steps: direct.steps.slice(0, 1) }];
  const sign = doc.stories[0]!.steps[0]!;
  sign.values.unit_price_minor = 10000;
  expect(priceBehavior('FM03', doc)).toBe(true);
  sign.values.unit_price_minor = 1500;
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
const flow = DomainStory("维护",{context:d,root:item})
Create(flow,item,{id:"created",actor:editor,activity:"登记",values:{price:CNY(3900)}})
Create(flow,item,{id:"other",actor:editor,activity:"另一件",values:{price:CNY(8000)}})
Read(flow,item,{id:"detail",actor:visitor,activity:"查看",scope:"public",target:"other"})
Update(flow,item,{id:"changed",actor:editor,activity:"更新",target:"created",values:{price:CNY(4900)}})
const story = BusinessStory("维护课程",{provenance:"simulation"})
Scene(story,flow,{id:"catalog"})`);
  expect(businessIssues('FM01', doc)).toEqual([]);
  expect(businessIssues('FM08', doc)).toEqual([]);
  const sources = storySources(doc);
  const update = sources.domainStories[0]!.steps.find(
    (s) => s.id === 'changed',
  )!;
  if (update.operation !== 'update') throw Error('Expected an update');
  update.targetRef = 'other';
  applyStorySources(doc, sources);
  expect(businessIssues('FM08', doc)).not.toEqual([]);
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
const terms = `const offer = Channel(pre,"供货报价",{kind:"proposal",issuer:vendor,validFrom:Timestamp(),price:MoneyType("CNY")})
Reference(offer,item)
const sales = FulfillmentStory("磋商",{context:pre,provenance:"simulation"})`;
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
const checkout = `const flow = FulfillmentStory("下单",{context:c,provenance:"simulation"})
const channel = Use(flow,sales,{as:"negotiation"})
const quote = Step(channel,"offer")
const signed = Perform(flow,order,{id:"order",actor:client,target:vendor,activity:"签约",asOf:"2026-09-01T10:00:00Z",basedOn:[quote],values:{quantity:10,price:CNY(19900)}})`;

it('distinguishes an unsolicited offer from a price update and an expired offer', async () => {
  const doc = await saved(`${openOffer}
Perform(sales,offer,{id:"offer",actor:vendor,activity:"报价",asOf:"2026-07-02T09:00:00Z",values:{price:CNY(4900),expiredAt:"2026-07-03T09:00:00Z"}})
const b = BusinessStory("对外报价",{provenance:"simulation"})
Scene(b,sales,{id:"publish"})`);
  const grade = () =>
    storyBoundaryFindings(createEmptyDomainModel(), doc, {
      scenario: 'publishOffer',
    });
  expect(grade()).toEqual([]);
  doc.stories[0]!.steps[0]!.asOf = '2026-07-02T11:00:00Z';
  expect(grade()).not.toEqual([]);
});
it('tests a different signed amount against the actual offer guard rather than trusting a happy example', async () => {
  const document = await saved(`${market}
Perform(sales,offer,{id:"offer",actor:vendor,activity:"报价",asOf:"2026-09-01T09:00:00Z",values:{price:CNY(19900),expiredAt:"2026-09-02T09:00:00Z"}})
${checkout}
const bill = Request(order,"账单",{issuer:seller,debtor:buyer,due:MoneyType("CNY")})
Derive(bill.due,order.price)
Perform(flow,bill,{id:"bill",actor:seller,target:buyer,activity:"出账",asOf:"2026-09-01T11:00:00Z",basedOn:[signed],values:{expiredAt:"2026-09-02T11:00:00Z"}})
Require("按报价签约",{kind:"precondition",event:"before_emit",subject:order},Equal(order.price,offer.price))`);
  expect(businessIssues('FM09', document)).toEqual([]);
  const rule = document.rules.find((r) => r.label === '按报价签约')!;
  rule.expression = 'true';
  expect(priceBehavior('FM09', document)).toBe(false);
});

it('varies the signing window, agreement and payment independently of two correct looking bills', async () => {
  const doc = await saved(`${parties}
${terms}
${agreement}
Perform(sales,offer,{id:"original",actor:vendor,activity:"报价",asOf:"2026-09-01T10:00:00Z",values:{validFrom:"2026-09-01T10:00:00Z",price:CNY(19900),expiredAt:"2026-09-01T14:00:00Z"}})
Perform(sales,offer,{id:"promo",actor:vendor,activity:"预告促销",asOf:"2026-09-01T13:30:00Z",values:{validFrom:"2026-09-01T14:00:00Z",price:CNY(9900),expiredAt:"2026-09-02T10:00:00Z"}})
const bill = Request(order,"账单",{issuer:seller,debtor:buyer,due:MoneyType("CNY")})
Derive(bill.due,order.price)
Deadline(bill,{after:bill.startedAt,within:Hours(1)})
const payment = Confirmation(bill,"付款凭证",{issuer:buyer,paid:MoneyType("CNY")})
const flow = FulfillmentStory("下单",{context:c,provenance:"simulation"})
const channel = Use(flow,sales,{as:"negotiation"})
const early = Perform(flow,order,{id:"early",actor:client,target:vendor,activity:"原价签约",asOf:"2026-09-01T13:59:00Z",basedOn:[Step(channel,"original")],values:{quantity:1,price:CNY(19900)}})
const first = Perform(flow,bill,{id:"first",actor:seller,target:buyer,activity:"出账",asOf:"2026-09-01T13:59:00Z",basedOn:[early]})
const later = Perform(flow,order,{id:"later",actor:client,target:vendor,activity:"新价签约",asOf:"2026-09-01T14:00:00Z",basedOn:[Step(channel,"promo")],values:{quantity:1,price:CNY(9900)}})
Perform(flow,bill,{id:"next",actor:seller,target:buyer,activity:"出账",asOf:"2026-09-01T14:00:00Z",basedOn:[later]})
Perform(flow,payment,{id:"paid",actor:buyer,target:seller,activity:"付款",asOf:"2026-09-01T14:01:00Z",basedOn:[first],values:{paid:CNY(19900)}})
Require("按报价签约",{kind:"precondition",event:"before_emit",subject:order},Equal(order.price,offer.price))
Require("按时签约",{kind:"precondition",event:"before_emit",subject:order},And(GreaterOrEqual(Clock(),offer.validFrom),LessThan(Clock(),offer.expiredAt)))
Require("结清",{kind:"completion",event:"on_emit",subject:payment,request:bill},Equal(payment.paid,bill.due))`);
  expect(businessIssues('FM10', doc)).toEqual([]);
  for (const label of ['按报价签约', '按时签约', '结清']) {
    const altered = structuredClone(doc);
    altered.rules.find((r) => r.label === label)!.expression = 'true';
    expect(priceBehavior('FM10', altered), label).toBe(false);
  }
});

it('replays a negotiated order and rejects closing the delivery on only the first batch', async () => {
  const document = await saved(`${market}
const inquiry = Channel(pre,"询价单",{kind:"rfp",issuer:client,quantity:Integer()})
Reference(inquiry,item)
Reference(offer,inquiry)
const ask = Perform(sales,inquiry,{id:"ask",actor:client,activity:"询价",asOf:"2026-09-01T08:00:00Z",values:{quantity:10,expiredAt:"2026-09-02T08:00:00Z"}})
Perform(sales,offer,{id:"offer",actor:vendor,activity:"报价",asOf:"2026-09-01T09:00:00Z",basedOn:[ask],values:{price:CNY(19900),expiredAt:"2026-09-02T09:00:00Z"}})
${checkout}
const delivery = Request(order,"交付请求",{issuer:buyer,debtor:seller,id:Id()})
const dispatch = Confirmation(delivery,"送货",{issuer:seller,batch:Text()})
const accept = Confirmation(dispatch,"签收",{issuer:buyer,batch:Text()})
Require("逐批收货",{kind:"precondition",event:"before_emit",subject:accept},Equal(dispatch.batch,accept.batch))
const receipts = Collection(accept)
Require("两批齐备",{kind:"completion",event:"on_emit",subject:accept,request:delivery},And(AnyEqual(receipts,"batch","A"),AnyEqual(receipts,"batch","B")))
const requested = Perform(flow,delivery,{id:"deliver",actor:buyer,target:seller,activity:"要求交付",asOf:"2026-09-01T11:00:00Z",basedOn:[signed],values:{expiredAt:"2026-09-10T11:00:00Z"}})
const a = Perform(flow,dispatch,{id:"send-a",actor:seller,target:buyer,activity:"送货",asOf:"2026-09-01T12:00:00Z",basedOn:[requested],values:{batch:"A"}})
Perform(flow,accept,{id:"accept-a",actor:buyer,target:seller,activity:"签收",asOf:"2026-09-01T13:00:00Z",basedOn:[a],values:{batch:"A"}})
const b = Perform(flow,dispatch,{id:"send-b",actor:seller,target:buyer,activity:"送货",asOf:"2026-09-01T14:00:00Z",basedOn:[requested],values:{batch:"B"}})
Perform(flow,accept,{id:"accept-b",actor:buyer,target:seller,activity:"签收",asOf:"2026-09-01T15:00:00Z",basedOn:[b],values:{batch:"B"}})`);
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
const ship = Request(order,"发货请求",{issuer:b,debtor:s,id:Id()})
Deadline(ship,{after:ship.startedAt,within:Hours(24)})
const sent = Confirmation(ship,"发货回执",{issuer:s})
const flow = FulfillmentStory("发货",{context:c,provenance:"simulation"})
const signed = Perform(flow,order,{id:"sign",actor:b,target:s,activity:"下单",asOf:"2026-09-01T10:00:00Z"})
const asked = Perform(flow,ship,{id:"ship",actor:b,target:s,activity:"要求发货",asOf:"2026-09-01T10:10:00Z",basedOn:[signed]})
Perform(flow,sent,{id:"sent",actor:s,target:b,activity:"发货",asOf:"2026-09-01T12:00:00Z",basedOn:[asked]})`;

const refund = `const c = FindContext("供货")
const order = FindEvidence(c,"订单")
const ship = FindEvidence(c,"发货请求")
const sent = FindEvidence(c,"发货回执")
const b = FindRole(c,"买方")
const s = FindRole(c,"卖方")
Require("发货逾期",{kind:"breach",event:"on_deadline",subject:ship},And(GreaterOrEqual(Clock(),ship.expiredAt),Not(HasAny(Collection(sent)))))
const refund = Request(order,"退款请求",{issuer:b,debtor:s,amount:MoneyType("CNY")})
const returned = Confirmation(refund,"退回货款",{issuer:s,amount:MoneyType("CNY")})
const received = Confirmation(returned,"退款到账",{issuer:b,amount:MoneyType("CNY")})
Require("全额到款",{kind:"completion",event:"on_emit",subject:received,request:refund},Equal(received.amount,refund.amount))
Reference(refund,ship,{flowKind:"breach_compensation",breachRule:"发货逾期",notes:"逾期退款"})`;

it('checks the same proposal instance and party reassignment through the real host approval path', async () => {
  const first = `${openOffer}
Perform(sales,offer,{id:"offer",actor:vendor,activity:"报价",asOf:"2026-07-02T09:00:00Z",values:{price:CNY(8000),expiredAt:"2026-07-03T09:00:00Z"}})`;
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
