import { compileSource } from '@evidence/compiler';
import { rehearseStory } from '@evidence/fulfillment';
import {
  authoredStories,
  buildKeyDataLedger,
  createDomainGraph,
  deriveBusinessQuestions,
  resolveStoryTraces,
  storyCompositions,
} from '@evidence/model-core';
import { storyExecutionIndex } from '@evidence/model-core/testing';
import { createModelSession } from '@evidence/model-session';
import {
  ModelingReadGuideRequestSchema,
  ModelingReadGuideResponseSchema,
} from '@evidence/protocol/modeling';
import { createEmptyDomainModel, digestCanonicalJson } from '@evidence/schema';
import { expect, it } from 'vitest';
import { differences } from './changes.js';
import { References } from './inspect.js';
import { rehearse } from './rehearse.js';
import {
  MODELING_GUIDE_VERSION,
  diagnosticGuide,
  guideTitle,
  modelingGuides,
  readGuide,
} from './guides.js';

const model = createEmptyDomainModel();
const base = { revision: 0, digest: digestCanonicalJson(model) };
const scope = { contexts: 'all', createContexts: true } as const;

function openPage(path?: string) {
  const args = ModelingReadGuideRequestSchema.parse(
    path === undefined ? {} : { path },
  );
  const response = ModelingReadGuideResponseSchema.parse(readGuide(args, base));
  if (response.status !== 'ok') throw Error(response.status);
  return response.data;
}

it.each(
  Object.entries(modelingGuides).flatMap(([path, page]) =>
    (page.eml ?? []).map((example, index) => ({
      path,
      ...example,
      index: index + 1,
    })),
  ),
)(
  'prepares or rejects the shipped $path example $index without extra authority',
  ({ path, program, rejection }) => {
    const examples = openPage(path).examples ?? [];
    const result = compileSource(program, { model, base, scope });
    if (rejection) {
      expect(examples).not.toContain(program);
      if (result.status === 'ready') throw Error('A counterexample compiled.');
      expect(result.status).toBe(rejection.status);
      const issues =
        result.status === 'invalid' ? result.diagnostics : result.questions;
      expect(issues).toContainEqual(
        expect.objectContaining({ code: rejection.code }),
      );
      return;
    }
    expect(examples).toContain(program);
    if (result.status !== 'ready') throw Error(JSON.stringify(result));
    const session = createModelSession({ document: model });
    const prepared = session.preparePlan(result.plan, scope);
    if (prepared.status !== 'prepared') throw Error(JSON.stringify(prepared));
    expect(session.getDocument()).toBe(model);
  },
);

function prepareExample(program: string) {
  const compiled = compileSource(program, { model, base, scope });
  if (compiled.status !== 'ready') throw Error(JSON.stringify(compiled));
  const prepared = createModelSession({ document: model }).preparePlan(
    compiled.plan,
    scope,
  );
  if (prepared.status !== 'prepared') throw Error(JSON.stringify(prepared));
  return prepared.document;
}

it('returns only the authored scene operations, with read cardinality and both update modes intact', () => {
  const [, browsing, editing] = openPage('eml/scenes').examples!;
  const browse = authoredStories(prepareExample(browsing!));
  expect(browse).toMatchObject([
    {
      title: '选择活动',
      scenes: expect.any(Array),
    },
  ]);
  expect(browse[0]!.scenes.flatMap((s) => s.steps)).toMatchObject([
    { kind: 'operation', operation: { action: 'read', cardinality: 'many' } },
    { kind: 'narrative', text: '小林想等朋友决定后再报名。' },
  ]);
  const [story] = authoredStories(prepareExample(editing!));
  expect(story!.scenes.flatMap((s) => s.steps)).toMatchObject([
    { operation: { action: 'create' } },
    { operation: { action: 'update', mode: 'partial' }, targetRef: 'draft' },
    { operation: { action: 'update', mode: 'full' }, targetRef: 'revise' },
    { operation: { action: 'delete' }, targetRef: 'rewrite' },
  ]);
});

it('binds each exception to its own request and never infers a waiver from an ordinary reference', () => {
  const expiry = openPage('eml/breach').examples![1]!;
  const intro = expiry.slice(0, expiry.indexOf('Reference("账单失效记录"'));
  const waived = prepareExample(`${intro}
Reference("不再追偿确认",bill,{flowKind:"escalation",terminalRemedyKind:"no_further_remedy",breachRule:"账单到期",notes:"到期无额外责任"})`);
  expect(deriveBusinessQuestions(createDomainGraph(waived))).toEqual([]);
  const refund = `${intro}
const refund = Request(contract,"退款请求",{issuer:b,debtor:s})
Confirmation(refund,"退款回执",{issuer:s})`;
  const compensated = prepareExample(`${refund}
Reference(refund,bill,{flowKind:"breach_compensation",breachRule:"账单到期",notes:"逾期退款"})`);
  expect(deriveBusinessQuestions(createDomainGraph(compensated))).toMatchObject(
    [{ code: 'unhedged_breach_chain', entityLabel: '退款请求' }],
  );
  expect(() =>
    prepareExample(`${refund}
Reference("退款失效",refund,{flowKind:"automatic_expiry",breachRule:"账单到期",notes:"逾期失效"})`),
  ).toThrow(/relationship.shape/);
  expect(
    deriveBusinessQuestions(
      createDomainGraph(
        prepareExample(`${intro}
SupportingEvidence(bill,"另行协商",{})`),
      ),
    ),
  ).toMatchObject([{ entityLabel: '购课账单' }]);
  const continueAfterDeadline = `${intro.slice(0, intro.indexOf('Require("账单到期"'))}
Require("到期后仍须付款",{kind:"breach",event:"on_deadline",subject:bill},false)`;
  expect(
    deriveBusinessQuestions(
      createDomainGraph(prepareExample(continueAfterDeadline)),
    ),
  ).toEqual([]);
});

it('publishes a standalone offer against the product without fabricating a buyer inquiry or a sale', () => {
  const pricing = openPage('methods/first-draft').related.find(
    ({ path }) => path === 'patterns/pricing',
  );
  if (!pricing) throw Error('Missing pricing guidance.');
  const [program] = openPage(pricing.path).examples ?? [];
  if (!program) throw Error('Missing standalone offer.');
  const document = prepareExample(program);
  expect(document.entities.filter((e) => e.category === 'evidence')).toEqual([
    expect.objectContaining({ kind: 'proposal' }),
  ]);
  const offer = document.entities.find((e) => e.kind === 'proposal')!;
  const product = document.entities.find((e) => e.kind === 'thing')!;
  // TR05: a price first set by the responsible issuer ends at this proposal.
  expect(buildKeyDataLedger(document).entries).toContainEqual(
    expect.objectContaining({
      entityRef: offer.id,
      attribute: 'unit_price',
      source: 'negotiation-source',
      decisionOwed: false,
    }),
  );
  expect(document.relationships).toContainEqual(
    expect.objectContaining({
      kind: 'references',
      sourceRef: offer.id,
      targetRef: product.id,
    }),
  );
  const [story] = document.stories;
  if (!story) throw Error('Missing publication story.');
  expect(rehearseStory(document, { storyId: story.id })).toMatchObject({
    passed: true,
    provenance: 'simulation',
    gaps: [],
  });
});

it('replays public browsing, a trial, payment, domain access and a receipt without manufacturing a negotiation', () => {
  const document = prepareExample(
    openPage('patterns/subscription').examples![0]!,
  );
  const catalog = authoredStories(document);
  const story = catalog.find((s) => s.title === '小林订阅专栏')!;
  const rolesOf = (label: string) => {
    const party = document.entities.find((e) => e.label === label)!;
    return document.relationships
      .filter(
        (edge) => edge.kind === 'plays_role' && edge.sourceRef === party.id,
      )
      .map((edge) => edge.targetRef);
  };
  const reader =
    storyExecutionIndex(document).readStories[0]!.steps[0]!.actorRef;
  const buyer =
    storyExecutionIndex(document).issueStories[0]!.steps[0]!.actorRef;
  expect(rolesOf('小林')).toEqual(expect.arrayContaining([reader, buyer]));
  const grant = storyExecutionIndex(document).domainStories[0]!.steps[0]!;
  expect([reader, buyer]).not.toContain(grant.actingRoleRef);
  expect(document.entities.find((e) => e.id === grant.entityRef)).toMatchObject(
    {
      category: 'participant',
      kind: 'thing',
      access: [
        {
          operation: 'create',
          scope: 'global',
          roleRefs: [grant.actingRoleRef],
        },
      ],
    },
  );
  expect(story.scenes.flatMap((s) => s.steps)).toMatchObject([
    { kind: 'reference', id: 'browse' },
    { kind: 'reference', id: 'sample' },
    { kind: 'narrative', id: 'think' },
    { kind: 'reference', id: 'purchase' },
    {
      kind: 'reference',
      id: 'grant',
      bindings: { request: 'purchase#requested' },
    },
    { kind: 'reference', id: 'confirm', bindings: { access: 'grant#enabled' } },
  ]);
  expect(
    document.entities.filter((e) =>
      ['rfp', 'proposal', 'pre_contract'].includes(e.kind),
    ),
  ).toEqual([]);
  expect(document.rules.filter((r) => r.kind === 'derivation')).toMatchObject([
    { target: { attribute: 'price' }, declaredValue: true },
  ]);
  const result = rehearseStory(document, {
    storyId: story.id,
    inputs: {
      article: {
        id: 'article-1',
        type: story.inputs.article,
        data: { content: '免费节选' },
      },
    },
  });
  expect(result.gaps).toEqual([]);
  expect(result).toMatchObject({ passed: true, provenance: 'simulation' });
  expect(result.results.map((r) => r.stepId)).toEqual([
    'catalog',
    'read',
    'signed',
    'bill',
    'pay',
    'received',
    'requested',
    'enabled',
    'confirmed',
  ]);
  expect(result.results.at(-2)?.result).toMatchObject({
    data: { account: 'lin' },
  });
});

it('updates the saved subscription grant and restores its receipt against the same request', () => {
  const initial = prepareExample(
    openPage('patterns/subscription').examples![0]!,
  );
  const receipt = initial.entities.find((e) => e.label === '开通回执')!;
  if (receipt.category !== 'evidence' || !receipt.delivery)
    throw Error('Missing delivery');
  const expected = receipt.delivery;
  const session = createModelSession({ document: initial });
  const remove = compileSource(
    'Change(FindEvidence(FindContext("订阅"),"开通回执"),{delivery:false})',
    { model: initial, base: session.version(), scope },
  );
  if (remove.status !== 'ready') throw Error(JSON.stringify(remove));
  const removed = session.applyPlan(remove.plan, scope);
  if (removed.status !== 'applied') throw Error(JSON.stringify(removed));
  const { document } = removed;
  expect(document.entities.find((e) => e.id === receipt.id)).not.toHaveProperty(
    'delivery',
  );
  const compiled = compileSource(
    `const d = FindContext("溪桥课堂")
const c = FindContext("订阅")
const right = FindProduct("阅读权益")
Change(right,{access:[{operation:"create",scope:"global",roles:[FindRole(d,"权益管理员")]},{operation:"read",scope:"own",roles:[FindRole(d,"读者")]}]})
Change(FindEvidence(c,"开通回执"),{delivery:{request:FindEvidence(c,"开通申请"),resource:right,requestUse:"request",resultUse:"access"}})`,
    { model: document, base: session.version(), scope },
  );
  if (compiled.status !== 'ready') throw Error(JSON.stringify(compiled));
  const saved = session.applyPlan(compiled.plan, scope);
  if (saved.status !== 'applied') throw Error(JSON.stringify(saved));
  expect(
    saved.document.entities.find((e) => e.id === expected.resourceRef),
  ).toMatchObject({
    access: [{ operation: 'create' }, { operation: 'read', scope: 'own' }],
  });
  expect(
    differences(document, saved.document, [], new References())
      .requiredApprovals.map(({ summary }) => summary)
      .sort(),
  ).toEqual(['修改 · 开通回执', '修改 · 阅读权益']);
  expect(
    saved.document.entities.find((e) => e.id === receipt.id),
  ).toMatchObject({ delivery: expected });
  const story = authoredStories(saved.document).find(
    (s) => s.title === '小林订阅专栏',
  )!;
  expect(
    rehearseStory(saved.document, {
      storyId: story.id,
      inputs: {
        article: {
          id: 'article-1',
          type: story.inputs.article,
          data: { content: '免费节选' },
        },
      },
    }).gaps,
  ).toEqual([]);
});

it('keeps explicit order queries in position when a later turn changes an issuance', () => {
  const source = openPage('patterns/subscription').examples![0]!;
  const document = prepareExample(
    source.replace(
      'const billed =',
      'Read(purchase,sale,{id:"order",actor:buyer,scope:"own",activity:"核对订单",target:signed})\nconst billed =',
    ),
  );
  const session = createModelSession({ document });
  const compiled = compileSource(
    'ChangeStep(Step(FindStory("订阅付款"),"signed"),{activity:"签订订阅协议"})',
    { model: document, base: session.version(), scope },
  );
  if (compiled.status !== 'ready') throw Error(JSON.stringify(compiled));
  const saved = session.applyPlan(compiled.plan, scope);
  if (saved.status !== 'applied') throw Error(JSON.stringify(saved));
  const set = authoredStories(saved.document);
  const purchase = set.find((s) => s.title === '订阅付款')!;
  const steps = purchase.scenes.flatMap((scene) => scene.steps);
  expect(steps.map((s) => s.id)).toEqual([
    'signed',
    'order',
    'bill',
    'pay',
    'received',
    'requested',
  ]);
  expect(steps[0]).toMatchObject({
    activity: '签订订阅协议',
    operation: { action: 'create' },
  });
  expect(steps[1]).toMatchObject({
    operation: { action: 'read', cardinality: 'one' },
    scope: 'own',
    targetRef: 'signed',
  });
  expect(compiled.plan.affectedFlows).toContain(
    set.find((s) => s.title === '小林订阅专栏')!.id,
  );
});

it('recalculates the shipped order example when only its quantity changes', () => {
  const program = openPage('eml/money').examples?.[1];
  if (!program) throw Error('Missing order example.');
  const document = prepareExample(program);
  const story = document.stories[0]!;
  const sign = story.scenes[0]!.steps[0]!;
  if (!('values' in sign)) throw Error('Missing order sample');
  const refs = new References();
  const ref = { kind: 'story' as const, id: refs.issue('story', story.id).id };
  const step = {
    kind: 'step' as const,
    id: refs.issue('step', `${story.id}/${story.id}#${sign.id}`).id,
  };
  const result = rehearse(
    document,
    {
      mode: 'what_if',
      ref,
      base: { revision: 1, digest: digestCanonicalJson(document) },
      changes: [{ kind: 'input', ref: step, field: 'quantity', value: 4 }],
    },
    refs,
  );
  expect(result).toMatchObject({
    status: 'ok',
    passed: true,
    data: {
      diff: expect.arrayContaining([
        expect.objectContaining({
          field: 'values.total',
          before: { currency: 'CNY', minorUnits: 4500 },
          after: { currency: 'CNY', minorUnits: 6000 },
        }),
      ]),
    },
  });
  expect(sign.values).toEqual({
    quantity: 3,
    unit_price: { currency: 'CNY', minorUnits: 1500 },
  });
  expect(sign.expect).toBeUndefined();
});

it.each([
  { path: 'eml/assembly', title: '验证购课', kind: 'journey', count: 2 },
  { path: 'eml/breach', title: '付款超期支线', kind: 'story', count: 3 },
] as const)(
  'rehearses the shipped $path example with a derived request deadline',
  ({ path, title, kind, count }) => {
    const [program] = openPage(path).examples ?? [];
    if (!program) throw Error(`Missing ${path} guide example`);
    const document = prepareExample(program);
    const flow = (
      kind === 'journey' ? storyCompositions(document) : document.stories
    ).find((flow) => flow.title === title);
    if (!flow) throw Error(`Missing guide flow ${title}`);
    const refs = new References();
    const replay = rehearse(
      document,
      {
        mode: 'replay',
        base: { revision: 1, digest: digestCanonicalJson(document) },
        ref: { kind, id: refs.issue(kind, flow.id).id },
      },
      refs,
    );
    expect(replay).toMatchObject({
      status: 'ok',
      passed: true,
      compiledCount: count,
      totalCount: count,
      sources: expect.arrayContaining([
        expect.objectContaining({
          field: 'values.expired_at',
          provenance: 'simulation',
          value: expect.stringMatching(/^2026-08-11T01:01:00(?:\.000)?Z$/),
        }),
      ]),
    });
  },
);

it('TR01/03/07 traces a simulated invoice to the order and keeps the inferred terms pending', () => {
  const document = prepareExample(openPage('eml/money').examples![1]!);
  const [flow] = resolveStoryTraces(document);
  const [order, bill, payment] = flow!.steps;
  expect(document.assumptions).toMatchObject([
    {
      status: 'ai_assumed',
      targetRefs: [{ storyId: flow!.flowId, stepId: bill!.stepId }],
    },
  ]);
  expect(bill).toMatchObject({
    provenance: 'simulation',
    values: { due: { minorUnits: 4500 } },
    receiptFields: {
      due: {
        kind: 'derivation',
        operands: [{ ref: order!.ref, attribute: 'total' }],
      },
    },
  });
  expect(order!.receiptFields?.total).toMatchObject({
    kind: 'derivation',
    operands: [{ attribute: 'quantity' }, { attribute: 'unit_price' }],
  });
  expect(payment!.receiptFields?.paid).toBeUndefined();
  expect(rehearseStory(document, { storyId: flow!.flowId })).toMatchObject({
    passed: true,
    provenance: 'simulation',
    gaps: [],
  });
  const amended = structuredClone(document);
  const sample = amended.stories[0]!.scenes[0]!.steps[0]!;
  if (!('values' in sample) || !sample.values)
    throw Error('Missing order sample');
  sample.values.quantity = 4;
  const [, nextBill, originalPayment] = resolveStoryTraces(amended)[0]!.steps;
  expect(nextBill!.values.due).toMatchObject({ minorUnits: 6000 });
  expect(originalPayment!.values.paid).toMatchObject({ minorUnits: 4500 });
});

it('TR04 traces each collection member and the rate on the agreement', () => {
  const [program] = openPage('eml/money').examples!;
  const document = prepareExample(program!);
  const entry = buildKeyDataLedger(document).derived.find(
    (item) => item.attribute === 'payable',
  );
  expect(entry?.providers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        ref: document.entities.find((e) => e.label === '平台实收')!.id,
        cardinality: 'many',
        attribute: 'amount',
      }),
      expect.objectContaining({
        ref: document.entities.find((e) => e.label === '创作协议')!.id,
        attribute: 'basis_points',
      }),
    ]),
  );
});

it('rehearses the shipped end-to-end draft and rejects its recorded short return at the same guard', () => {
  const firstDraft = openPage().related.find(
    ({ path }) => path === 'methods/first-draft',
  );
  if (!firstDraft) throw Error('The index must lead to the first-draft guide.');
  const repairReturn = openPage(firstDraft.path).related.find(
    ({ path }) => path === 'patterns/repair-return',
  );
  if (!repairReturn)
    throw Error('The first-draft guide must link to a complete example.');
  const [program] = openPage(repairReturn.path).examples ?? [];
  if (!program) throw Error('The first-draft example must publish a program.');
  const document = prepareExample(program);
  const [story] = document.stories;
  const rule = document.rules.find(
    (candidate) => candidate.counterexamples?.length,
  );
  const [counterexample] = rule?.counterexamples ?? [];
  if (!story || !rule || !counterexample?.inputs)
    throw Error('Incomplete guide example.');
  const target = { storyId: story.id, stepId: 'returned' };
  expect(
    createModelSession({ document }).validate().warnings ?? [],
  ).not.toContainEqual(
    expect.objectContaining({ path: 'stories[0].scenes[0].steps[0].values' }),
  );
  expect(story.provenance).toBe('simulation');
  expect(document.assumptions).toMatchObject([
    { status: 'ai_assumed', impact: 'high', targetRefs: [target] },
  ]);
  expect(document.disputes).toMatchObject([
    { status: 'pending_review', fieldTarget: { targetStepRef: target } },
  ]);
  expect(counterexample).toMatchObject({
    storyId: story.id,
    atStepId: target.stepId,
  });

  const refs = new References();
  const request = {
    base: { revision: 1, digest: digestCanonicalJson(document) },
    ref: { kind: 'story' as const, id: refs.issue('story', story.id).id },
  };
  const positive = rehearse(document, { ...request, mode: 'replay' }, refs);
  expect(positive).toMatchObject({
    status: 'ok',
    passed: true,
    compiledCount: 3,
    totalCount: 3,
  });
  if (
    positive.status !== 'ok' ||
    !('mode' in positive) ||
    positive.mode !== 'replay'
  )
    throw Error('No positive steps.');
  const deadline = positive.sources.find(
    (source) => source.field === 'values.expired_at',
  );
  expect(deadline?.provenance).toBe('simulation');
  expect(Date.parse(String(deadline?.value))).toBe(
    Date.parse('2026-08-12T09:10:00+08:00'),
  );
  const { kind, id } = positive.data.steps[2]!.ref;
  const [[field, value] = []] = Object.entries(counterexample.inputs);
  if (kind !== 'step' || !field || typeof value !== 'number')
    throw Error('Expected a change to the returned quantity.');
  const returned = { kind, id };
  const rejected = rehearse(
    document,
    {
      ...request,
      mode: 'what_if',
      changes: [{ kind: 'input', ref: returned, field, value }],
    },
    refs,
  );
  expect(rejected).toMatchObject({
    status: 'ok',
    passed: false,
    gaps: [
      expect.objectContaining({
        code: 'execution_failed',
        message: expect.stringContaining(rule.label),
        ref: returned,
      }),
    ],
  });
});

it('reaches every bundled page from the default index using accurate, actionable links', () => {
  const index = openPage();
  expect(index).toMatchObject({
    path: 'index',
    kind: 'index',
    version: MODELING_GUIDE_VERSION,
  });
  expect(index.examples).toBeUndefined();
  const visited = new Set<string>();
  const pending = [index];
  for (const page of pending) {
    if (visited.has(page.path)) continue;
    visited.add(page.path);
    expect(page.text.trim()).not.toBe('');
    const links = new Set<string>();
    for (const { path, title, when } of page.related) {
      expect(path).not.toBe(page.path);
      expect(links.has(path)).toBe(false);
      expect(when.trim()).not.toBe('');
      links.add(path);
      const linked = openPage(path);
      expect(linked).toMatchObject({ path, title, version: index.version });
      expect(guideTitle(path)).toBe(title);
      if (!visited.has(path)) pending.push(linked);
    }
  }
  expect(visited).toEqual(new Set(Object.keys(modelingGuides)));
});

it.each([
  '',
  'unshipped/page',
  '../eml/assembly',
  'eml/../index',
  'eml/%2e%2e/index',
  '/eml/assembly',
  'eml\\assembly',
  'eml//assembly',
  'constructor',
  '__proto__',
])(
  'recovers from unknown or non-exact guide path %j without resolving it',
  (path) => {
    const response = ModelingReadGuideResponseSchema.parse(
      readGuide({ path }, base),
    );
    expect(response).toEqual({
      status: 'invalid_arguments',
      reason: 'guide.not_found',
      next: { path: 'index' },
    });
    if (response.status !== 'invalid_arguments') throw Error(response.status);
    expect(openPage(response.next.path).kind).toBe('index');
    expect(guideTitle(path)).toBeUndefined();
  },
);

it.each([
  ['syntax.character', 'diagnostics/syntax'],
  ['syntax.statement', 'diagnostics/syntax'],
  ['reference.invalid', 'diagnostics/references'],
  ['role.notFound', 'diagnostics/references'],
  ['rule.cycle', 'diagnostics/semantics'],
  ['story.deniedActors', 'diagnostics/semantics'],
  ['readStory.invalid', 'diagnostics/semantics'],
  ['domainStory.invalid', 'diagnostics/semantics'],
  ['entity.roleRefs.notPartyRole', 'diagnostics/semantics'],
  ['attribute.capabilitySource.unlinked', 'diagnostics/semantics'],
  ['evidence.issuer', 'diagnostics/evidence'],
  ['confirmation.intermediate', 'diagnostics/evidence'],
  ['channel.subject', 'diagnostics/evidence'],
  ['entity.channelEntry.subject', 'diagnostics/evidence'],
  ['entity.channelRound.unreachable', 'diagnostics/evidence'],
  ['patch.matches', 'diagnostics/repair'],
  ['rehearsal.missing_as_of', 'diagnostics/repair'],
  ['rehearsal.missing', 'diagnostics/repair'],
  ['rehearsal.missing-observation', 'diagnostics/repair'],
])('links %s to a bundled diagnostic document', (code, path) => {
  expect(diagnosticGuide(code)).toBe(path);
  expect(openPage(path).kind).toBe('diagnostic');
});

it('omits guide suggestions for unrecognized diagnostic families', () => {
  expect(diagnosticGuide('unrecognized.issue')).toBeUndefined();
  expect(diagnosticGuide('constructor.issue')).toBeUndefined();
});
