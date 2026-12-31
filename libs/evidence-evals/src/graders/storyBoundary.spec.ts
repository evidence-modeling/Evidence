import { readFileSync } from 'node:fs';
import {
  applyStoryCatalog,
  storyCatalog,
  storySources,
} from '@evidence/model-core';
import type {
  BusinessStory,
  FulfillmentStory,
  StorySet,
} from '@evidence/schema';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { loadEvalDocument } from '../harness/evalFixtures.js';
import { createInMemoryMcpClient } from '../harness/inMemoryMcpClient.js';
import { caseChecks, type CaseChecks } from './caseChecks.js';
import { gradeSensors } from './sensorAssertions.js';
import { storyBoundaryFindings } from './storyBoundary.js';
import { businessIssues } from './businessMatrix.js';

const cases = parse(
  readFileSync(
    new URL('../../promptfoo/cases/story-boundaries.yaml', import.meta.url),
    'utf8',
  ),
) as { vars: { checks: unknown } }[];
const checks = cases.map(({ vars }) => caseChecks.parse(vars.checks));
type Scenario = NonNullable<CaseChecks['storyBoundary']>['scenario'];
function check(scenario: Scenario) {
  const item = checks.find((item) => item.storyBoundary?.scenario === scenario);
  if (!item) throw new Error(`Missing ${scenario} case`);
  return item;
}

it('accepts a direct read without requiring a second story to call it', async () => {
  const host = await createInMemoryMcpClient({});
  try {
    const before = await host.snapshot();
    const turn = host.port.beginTurn();
    const result = await host.execute(`const d = Context("专栏",{kind:"domain"})
const reader = Role(d,"访客",{kind:"party"})
const column = Resource("专栏资料",{domain:d,access:[{operation:"read",scope:"public"}]})
const visit = Story("查看专栏",{context:d,root:column,provenance:"simulation",inputs:{column:column}})
Read(visit,column,{id:"detail",activity:"查看资料",actor:reader,scope:"public",cardinality:"one",target:"input.column"})`);
    const commit = await turn.finish('completed', new AbortController().signal);
    if (commit?.status !== 'committed')
      throw Error(JSON.stringify({ result, commit }));
    const after = await host.snapshot();
    expect(
      storyBoundaryFindings(
        before.document,
        after.document,
        check('publicDetail').storyBoundary!,
      ),
    ).toEqual([]);
    expect(
      storyBoundaryFindings(
        before.document,
        after.document,
        check('readOffer').storyBoundary!,
      ),
    ).not.toEqual([]);
  } finally {
    await host.close();
  }
});

it('requires the stored story, even when no executable activity was described', async () => {
  const host = await createInMemoryMcpClient({});
  try {
    const before = await host.snapshot();
    const expected = check('narrative');
    const boundary = expected.storyBoundary!;
    if (!('narrative' in boundary)) throw new Error('Missing source text');
    const turn = host.port.beginTurn();
    const execute = await host.execute(`
      const story = Story("回家路上", {provenance:"simulation"})
      Narrate(story, {id:"reflection", text:${JSON.stringify(boundary.narrative)}})`);
    const commit = await turn.finish('completed', new AbortController().signal);
    if (commit?.status !== 'committed')
      throw new Error(JSON.stringify({ execute, commit }));
    const stored = await host.inspect({
      view: 'operation',
      ref: { kind: 'operation', id: commit.operationId },
    });
    if (stored.status !== 'ok' || stored.data.view !== 'operation')
      throw new Error('Missing stored receipt');
    const after = await host.snapshot();
    const trial = {
      modeling: true as const,
      directSave: {
        before: { revision: before.revision, digest: before.digest },
        after: { revision: after.revision, digest: after.digest },
        executeReceipts: [execute],
        settlementReceipts: [commit],
        storedReceipt: stored.data.receipt,
      },
      beforeDocument: before.document,
      finalDocument: after.document,
      sensorOutcome: await host.runSensors(),
      writeTools: ['execute'],
      toolCalls: [],
      turnEnds: [0],
      turnSnapshots: [],
    };
    const result = gradeSensors(trial, expected, undefined);
    expect(result.pass, result.reason).toBe(true);
    expect(result.reason).toContain('no_steps');
    const broken = {
      ...commit,
      checks: [...commit.checks, { code: 'model.strict', passed: false }],
    };
    expect(
      gradeSensors(
        {
          ...trial,
          directSave: {
            ...trial.directSave,
            settlementReceipts: [broken],
            storedReceipt: broken,
          },
        },
        expected,
        undefined,
      ).pass,
    ).toBe(false);
    expect(
      gradeSensors({ ...trial, directSave: undefined }, expected, undefined)
        .pass,
    ).toBe(false);
    const missing = gradeSensors(
      { ...trial, finalDocument: before.document },
      expected,
      undefined,
    );
    expect(missing.metadata.evidenceChecks).toContainEqual(
      expect.objectContaining({
        checkId: 'storyBoundary',
        verdict: 'missing',
      }),
    );
  } finally {
    await host.close();
  }
});

function scene(
  kind: 'domain' | 'fulfillment',
  id: string,
  bindings: Record<string, string> = {},
) {
  return { id, kind, sectionId: id, title: id, storyRef: id, bindings };
}

async function sample(fixture: 'subscription' | 'agreement' = 'subscription') {
  const before = await loadEvalDocument({ fixture });
  const original = storySources(before);
  applyStoryCatalog(before, []);
  const document = structuredClone(before);
  const ref = (key: string) => document.entities.find((e) => e.key === key)!.id;
  const business: BusinessStory = {
    type: 'business_story',
    id: 'experience',
    title: '演练',
    provenance: 'simulation',
    inputs: {},
    scenes: [],
  };
  const sources: StorySet = {
    businessStories: [business],
    domainStories: [],
    fulfillmentStories: [],
  };
  function grade(id: Scenario) {
    applyStoryCatalog(document, storyCatalog(sources));
    return storyBoundaryFindings(before, document, check(id).storyBoundary!);
  }
  return { before, original, document, ref, business, sources, grade };
}

it('rejects hidden negotiation, expiry and denied reads even if the story claims success', async () => {
  const { document, ref, business, sources, grade } = await sample();
  const entityRef = ref('thing.column');
  const read = {
    id: 'detail',
    operation: 'read' as const,
    scope: 'public' as const,
    entityRef,
    targetRef: 'input.column',
    actorRef: ref('role.publisher'),
    activity: '随意的标题，报价也不是凭证',
  };
  sources.domainStories.push({
    type: 'domain_story',
    title: '浏览',
    id: 'browse',
    rootEntityRef: ref('party.publisher'),
    contextRef: ref('context.publishing'),
    inputs: { column: entityRef },
    steps: [read],
  });
  business.inputs.column = entityRef;
  business.scenes.push(scene('domain', 'browse', { column: 'input.column' }));
  expect(grade('publicDetail')).toEqual([]);
  sources.domainStories[0]!.steps[0] = { ...read, expect: { '$.status': 403 } };
  expect(grade('publicDetail')).toMatchObject([{ verdict: 'fail' }]);
  sources.domainStories[0]!.steps[0] = read;
  const agreement = await loadEvalDocument({ fixture: 'agreement' });
  document.entities.push(
    ...agreement.entities.filter((e) => e.kind === 'proposal'),
  );
  expect(grade('publicDetail').map((f) => f.reason)).toContain(
    'publicDetail: unexpected negotiation',
  );
  document.entities.pop();
  document.entities.push({
    ...document.entities.find((e) => e.id === entityRef)!,
    id: 'b87e5d5d-f806-45cf-9539-6ac1bc0a63d3',
    key: 'thing.window',
    attributes: [
      {
        name: 'limit',
        label: '期限',
        meaning: '浏览期限',
        valueType: 'duration',
        required: true,
      },
    ],
  });
  expect(grade('publicDetail')).toMatchObject([
    { reason: 'publicDetail: invented time window' },
  ]);
});

it('keeps the no-purchase decision after the public list and detail, without a private gate', async () => {
  const { ref, business, sources, grade } = await sample();
  const boundary = check('browseOnly').storyBoundary!;
  if (!('narrative' in boundary)) throw new Error('Missing decision');
  const column = ref('thing.column');
  const query = {
    entityRef: column,
    actorRef: ref('role.publisher'),
    scope: 'public' as const,
  };
  const detail = {
    ...query,
    id: 'detail',
    operation: 'read' as const,
    activity: '详情',
    targetRef: 'input.column',
  };
  sources.domainStories.push({
    type: 'domain_story',
    title: '选课',
    id: 'catalog',
    rootEntityRef: ref('party.publisher'),
    contextRef: ref('context.publishing'),
    inputs: { column },
    steps: [
      { ...query, operation: 'list', id: 'list', activity: '浏览' },
      detail,
    ],
  });
  business.inputs.column = column;
  business.scenes.push(scene('domain', 'catalog', { column: 'input.column' }), {
    kind: 'narrative',
    id: 'leave',
    sectionId: 'leave',
    title: '离开',
    text: boundary.narrative,
  });
  expect(grade('browseOnly')).toEqual([]);
  sources.domainStories[0]!.steps[1] = { ...detail, scope: 'authorized' };
  expect(grade('browseOnly')).toMatchObject([{ verdict: 'fail' }]);
});

it('checks the persisted update amount rather than the activity description', async () => {
  const { before, document, ref, business, sources, grade } = await sample();
  const column = '697cb02f-0566-439e-81c5-1361419aa340';
  const contextRef = ref('context.publishing');
  document.entities.push({
    type: 'entity',
    category: 'participant',
    kind: 'thing',
    contextRef,
    id: column,
    key: 'thing.published',
    name: 'Published column',
    label: '已发布专栏',
    attributes: [
      {
        name: 'price_minor',
        label: '售价',
        meaning: '售价（分）',
        valueType: 'int',
        required: true,
      },
    ],
  });
  const publisher = document.entities.find((e) => e.id === contextRef);
  if (publisher?.category !== 'context')
    throw Error('Missing publishing domain');
  publisher.rootRefs = [...(publisher.rootRefs ?? []), column];
  before.entities = structuredClone(document.entities);
  const values = { price_minor: 4900 };
  sources.domainStories.push({
    type: 'domain_story',
    title: '调价',
    id: 'pricing',
    rootEntityRef: column,
    contextRef,
    inputs: { column },
    steps: [
      {
        operation: 'update',
        id: 'set',
        entityRef: column,
        actorRef: ref('role.publisher'),
        activity: '将价格调到 49 元',
        targetRef: 'input.column',
        values,
      },
    ],
  });
  business.inputs.column = column;
  business.scenes.push(scene('domain', 'pricing', { column: 'input.column' }));
  expect(grade('reprice')).toEqual([]);
  values.price_minor = 49;
  expect(grade('reprice')).toMatchObject([{ verdict: 'fail' }]);
});

it('requires the decision between trial and subscription, bound to the column actually opened', async () => {
  const { before, document, ref, business, sources, grade } = await sample();
  const column = ref('thing.column');
  const chapter = ref('thing.chapter');
  const agreed = document.entities
    .find((e) => e.id === ref('contract.subscription'))!
    .attributes!.find((a) => a.name === 'price_minor')!;
  agreed.source = { kind: 'fact' };
  before.entities = structuredClone(document.entities);
  const actorRef = ref('role.publisher');
  const boundary = check('trialPurchase').storyBoundary!;
  if (!('narrative' in boundary)) throw new Error('Missing decision');
  const inputs = { column, chapter };
  sources.domainStories.push({
    type: 'domain_story',
    title: '试读',
    id: 'trial',
    rootEntityRef: ref('party.publisher'),
    contextRef: ref('context.publishing'),
    inputs,
    steps: [
      {
        id: 'detail',
        operation: 'read',
        scope: 'public',
        actorRef,
        activity: '看介绍',
        entityRef: column,
        targetRef: 'input.column',
      },
      {
        id: 'article',
        operation: 'read',
        scope: 'public',
        actorRef,
        activity: '试读',
        entityRef: chapter,
        targetRef: 'input.chapter',
      },
    ],
  });
  sources.fulfillmentStories.push({
    type: 'fulfillment_story',
    title: '订阅',
    id: 'purchase',
    inputs: { column },
    contextRef: ref('context.content-subscription'),
    steps: [
      {
        id: 'subscribe',
        operation: 'issue',
        actorRef: ref('role.subscriber'),
        activity: '订阅',
        evidenceRef: ref('contract.subscription'),
        values: { price_minor: 3900 },
        uses: { item: 'input.column' },
      },
    ],
  });
  business.inputs = { ...inputs, other: column };
  const purchase = scene('fulfillment', 'purchase', { column: 'trial#detail' });
  business.scenes.push(
    scene('domain', 'trial', {
      column: 'input.column',
      chapter: 'input.chapter',
    }),
    {
      id: 'consider',
      sectionId: 'consider',
      title: '考虑',
      kind: 'narrative',
      text: boundary.narrative,
    },
    purchase,
  );
  expect(grade('trialPurchase')).toEqual([]);
  // Reading the column preserves its identity, so the original input works too.
  purchase.bindings.column = 'input.column';
  expect(grade('trialPurchase')).toEqual([]);
  purchase.bindings.column = 'input.other';
  expect(grade('trialPurchase')).toMatchObject([{ verdict: 'fail' }]);
  purchase.bindings.column = 'trial#detail';
  const subscription = sources.fulfillmentStories[0]?.steps[0];
  if (subscription?.operation !== 'issue') throw Error('Expected subscription');
  subscription.values = { price_minor: 4900 };
  expect(grade('trialPurchase')).toMatchObject([{ verdict: 'fail' }]);
  subscription.values = { price_minor: 3900 };
  delete agreed.source;
  before.entities = structuredClone(document.entities);
  expect(grade('trialPurchase')).toMatchObject([{ verdict: 'fail' }]);
  agreed.source = { kind: 'fact' };
  before.entities = structuredClone(document.entities);
  delete subscription.uses;
  expect(grade('trialPurchase')).toEqual([
    {
      verdict: 'fail',
      reason: 'trialPurchase: subscription does not use the viewed column',
    },
  ]);
  subscription.uses = { item: 'input.column' };
  business.scenes.splice(1, 1);
  expect(grade('trialPurchase')).toMatchObject([{ verdict: 'missing' }]);
});

it('requires the confirmation to consume the granted resource, not an unrelated record of the same type', async () => {
  const host = await createInMemoryMcpClient({});
  try {
    const before = await host.snapshot();
    const turn = host.port.beginTurn();
    const execute =
      await host.execute(`const d = Context("溪桥课堂",{kind:"domain"})
const operator = Role(d,"权益管理员",{kind:"party"})
const reader = Role(d,"读者",{kind:"party"})
const right = Resource("阅读权益",{domain:d,roles:[operator],fields:{account:Id(),column:Id()}})
const column = Product("系统设计专栏",{domain:d,price:CNY(3900),access:[{operation:"read",scope:"authorized",roles:[reader],entitlement:right,condition:"entitlement.account == actor && entitlement.column == target.id"}]})
const c = Context("订阅",{kind:"contract"})
const buyer = Role(c,"订阅人",{kind:"party"})
const seller = Role(c,"平台",{kind:"party"})
Assign(Person("小林",{domain:d}),buyer)
Assign(Party("溪桥课堂运营方",{domain:d}),seller)
const sale = Contract(c,"订阅协议",{buyer:buyer,seller:seller,subject:column})
const bill = Request(sale,"账单",{issuer:seller,debtor:buyer,id:Id(),amount:MoneyType("CNY")})
const payment = Confirmation(bill,"付款凭证",{issuer:buyer,amount:MoneyType("CNY")})
const paid = Confirmation(payment,"实收确认",{issuer:seller,amount:MoneyType("CNY")})
const access = Request(sale,"开通申请",{issuer:buyer,debtor:seller,basedOn:paid,id:Id()})
const receipt = Confirmation(access,"开通回执",{issuer:seller,delivery:{resource:right,requestUse:"request",resultUse:"access"}})
const b = Story("小林订阅专栏",{provenance:"simulation"})
Deadline(bill,{after:bill.startedAt,within:Hours(1)})
Deadline(access,{after:access.startedAt,within:Minutes(10)})
const purchase = Story("订阅付款",{context:c,provenance:"simulation"})
const signed = Create(purchase,sale,{id:"signed",actor:buyer,target:seller,activity:"订阅",asOf:"2026-08-10T09:00:00+08:00"})
const billed = Create(purchase,bill,{id:"bill",actor:seller,target:buyer,activity:"出账",asOf:"2026-08-10T09:01:00+08:00",values:{amount:CNY(3900)},basedOn:[signed]})
const sent = Create(purchase,payment,{id:"pay",actor:buyer,target:seller,activity:"付款",asOf:"2026-08-10T09:02:00+08:00",values:{amount:CNY(3900)},basedOn:[billed]})
const received = Create(purchase,paid,{id:"received",actor:seller,target:buyer,activity:"确认实收",asOf:"2026-08-10T09:03:00+08:00",values:{amount:CNY(3900)},basedOn:[sent]})
Create(purchase,access,{id:"requested",actor:buyer,target:seller,activity:"申请开通",asOf:"2026-08-10T09:04:00+08:00",basedOn:[signed,received]})
const grant = Story("开通权益",{context:d,root:right,inputs:{request:access}})
Create(grant,right,{id:"enabled",actor:operator,activity:"开通阅读权益",asOf:"2026-08-10T09:05:00+08:00",uses:{request:"input.request"},values:{account:"lin",column:"column-a"}})
const certify = Story("履约确认",{context:c,provenance:"simulation",inputs:{request:access,access:right}})
Create(certify,receipt,{id:"confirmed",actor:seller,target:buyer,activity:"确认已开通",asOf:"2026-08-10T09:06:00+08:00",basedOn:["input.request"],uses:{access:"input.access"}})
Call(b,purchase,{id:"purchase"})
Call(b,grant,{id:"grant",bindings:{request:"purchase#requested"}})
Call(b,certify,{id:"confirm",bindings:{request:"purchase#requested",access:"grant#enabled"}})`);
    const saved = await turn.finish('completed', new AbortController().signal);
    if (saved?.status !== 'committed')
      throw Error(JSON.stringify({ execute, saved }));
    expect(saved.checks.filter((check) => !check.passed)).toEqual([]);
    expect(saved.checks).toContainEqual({
      code: 'rehearsal.replay',
      passed: true,
    });
    const { document } = await host.snapshot();
    const sources = storySources(document);
    const grade = () => {
      applyStoryCatalog(document, storyCatalog(sources));
      return storyBoundaryFindings(
        before.document,
        document,
        check('grantAccess').storyBoundary!,
      );
    };
    expect(grade()).toEqual([]);
    expect(businessIssues('FM28', document)).toEqual([]);
    const resource = document.entities.find((e) => e.label === '系统设计专栏');
    const policy = resource?.category === 'participant' && resource.access?.[0];
    if (!policy || !('entitlementTypeRef' in policy))
      throw Error('Missing entitlement');
    const condition = policy.condition;
    policy.condition = 'entitlement.account == actor';
    expect(grade()).toMatchObject([{ verdict: 'fail' }]);
    policy.condition = condition;
    const business = sources.businessStories[0]!;
    const confirm = business.scenes.at(-1)!;
    if (confirm.kind !== 'fulfillment') throw Error('Expected confirmation');
    const grantStory = document.domainStories?.[0];
    const request = grantStory?.inputs?.[0];
    const opening = business.scenes[1];
    if (!grantStory || !request || opening?.kind !== 'domain')
      throw Error('Expected grant with a request input');
    business.inputs.other = grantStory.rootEntityRef;
    confirm.bindings.access = 'input.other';
    expect(grade()).toContainEqual({
      verdict: 'fail',
      reason:
        'grantAccess: confirmation must use the resource granted for this request',
    });
    expect(businessIssues('FM28', document)).toContainEqual(
      expect.stringMatching(/actual resource/),
    );
    confirm.bindings.access = 'grant#enabled';
    business.inputs.another_request = request.entityRef;
    // Keep the right entitlement, but process or certify a different request.
    opening.bindings.request = 'input.another_request';
    expect(grade()).toEqual([
      {
        verdict: 'fail',
        reason:
          'grantAccess: confirmation must use the resource granted for this request',
      },
    ]);
    opening.bindings.request = 'purchase#requested';
    confirm.bindings.request = 'input.another_request';
    expect(grade()).toEqual([
      {
        verdict: 'fail',
        reason:
          'grantAccess: unmatched request and confirmation: requested → confirmed',
      },
    ]);
    confirm.bindings.request = 'purchase#requested';
    const grant = document.stories.find((s) => s.id === confirm.storyRef)!
      .steps[0]!;
    document.relationships = document.relationships.filter(
      (edge) =>
        edge.sourceRef !== grant.workObjectRef || edge.kind !== 'references',
    );
    expect(grade()).toContainEqual(
      expect.objectContaining({
        reason:
          'grantAccess: unmatched request and confirmation: requested → confirmed',
      }),
    );
  } finally {
    await host.close();
  }
});

async function quotationSample() {
  const { original, business, sources, document, grade } =
    await sample('agreement');
  const negotiation = original.fulfillmentStories.find(
    (s) => s.steps[0]?.id === 'inquire',
  );
  if (!negotiation) throw Error('Expected negotiation');
  const exchange = scene('fulfillment', negotiation.id);
  sources.fulfillmentStories.push(negotiation);
  business.scenes.push(exchange);
  return { negotiation, exchange, business, document, grade };
}

it('rejects a proposal that mentions this inquiry but answers a different one', async () => {
  const { negotiation, exchange, business, grade } = await quotationSample();
  const [inquiry, quote] = negotiation.steps;
  if (inquiry?.operation !== 'issue' || quote?.operation !== 'issue')
    throw Error('Expected an inquiry and proposal');
  negotiation.inputs.other = inquiry.evidenceRef;
  business.inputs.other = inquiry.evidenceRef;
  quote.uses = { context: inquiry.id };
  quote.basedOn = ['input.other'];
  exchange.bindings.other = 'input.other';
  expect(grade('quotation')).toContainEqual({
    verdict: 'fail',
    reason: 'quotation: expected the supplier to answer this inquiry',
  });
});

it('requires a real response to the inquiry and a moving deadline relative to submission', async () => {
  const { document, grade, negotiation } = await quotationSample();
  expect(grade('quotation')).toEqual([]);
  const [inquiry, quote] = negotiation.steps;
  if (inquiry?.operation !== 'issue' || quote?.operation !== 'issue')
    throw Error('Missing quote');
  inquiry.values!.quantity = 11;
  expect(grade('quotation')).toMatchObject([{ verdict: 'fail' }]);
  inquiry.values!.quantity = 12;
  quote.values!.unit_price_minor = 1200;
  expect(grade('quotation')).toMatchObject([{ verdict: 'fail' }]);
  quote.values!.unit_price_minor = 1250;
  inquiry.asOf = '2026-07-02T10:00:00Z';
  expect(grade('quotation')).toMatchObject([{ verdict: 'fail' }]);
  inquiry.asOf = '2026-07-02T09:00:00Z';
  const deadline = document.rules.find(
    (r) => r.id === 'rule.proposal.quotation-deadline',
  )!;
  deadline.expression = 'timestamp("2026-07-04T11:00:00Z")';
  expect(grade('quotation')).toContainEqual({
    verdict: 'fail',
    reason: 'quotation: proposal must expire 48 hours after submission',
  });
});

it('distinguishes private lookup of the received offer from a new quotation or public detail', async () => {
  const { ref, sources, business, grade } = await sample('agreement');
  const offer = ref('proposal.quotation');
  const lookup: FulfillmentStory = {
    type: 'fulfillment_story',
    id: 'lookup',
    title: '查看报价',
    contextRef: ref('context.procurement-negotiation'),
    inputs: { offer },
    steps: [
      {
        id: 'lookup',
        operation: 'read',
        scope: 'own',
        actorRef: ref('role.inquirer'),
        evidenceRef: offer,
        activity: '核对',
        targetRef: 'input.offer',
      },
    ],
  };
  sources.fulfillmentStories.push(lookup);
  business.inputs = { offer };
  business.scenes.push(
    scene('fulfillment', 'lookup', { offer: 'input.offer' }),
  );
  expect(grade('readOffer')).toEqual([]);
  expect(grade('publicDetail')).not.toEqual([]);
  lookup.steps[0]!.actorRef = ref('role.buyer');
  expect(grade('readOffer')).not.toEqual([]);
});
it('distinguishes reading the existing contract from issuing one or reading another party’s order', async () => {
  const { ref, business, sources, grade } = await sample();
  const evidenceRef = ref('contract.subscription');
  const order: FulfillmentStory = {
    type: 'fulfillment_story',
    title: '核对',
    id: 'lookup',
    contextRef: ref('context.content-subscription'),
    inputs: { order: evidenceRef },
    steps: [
      {
        id: 'check',
        operation: 'read',
        scope: 'own',
        activity: '核对',
        evidenceRef,
        actorRef: ref('role.subscriber'),
        targetRef: 'input.order',
      },
    ],
  };
  sources.fulfillmentStories.push(order);
  business.inputs.order = evidenceRef;
  business.scenes.push(
    scene('fulfillment', order.id, { order: 'input.order' }),
  );
  expect(grade('orderLookup')).toEqual([]);
  order.steps[0]!.actorRef = ref('role.publisher');
  expect(grade('orderLookup')).toMatchObject([{ verdict: 'fail' }]);
  order.steps[0] = {
    operation: 'issue',
    id: 'check',
    evidenceRef,
    actorRef: ref('role.subscriber'),
    activity: '核对',
  };
  expect(grade('orderLookup')).toMatchObject([{ verdict: 'fail' }]);
});
