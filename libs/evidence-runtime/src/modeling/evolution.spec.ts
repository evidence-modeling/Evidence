import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileSource } from '@evidence/compiler';
import {
  createStoryIndex,
  storyCompositions,
  variationExamples,
} from '@evidence/model-core';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import { readModelDirectory, writeModelDirectory } from '@evidence/model-io';
import { createModelSession, type ModelSession } from '@evidence/model-session';
import { ModelingWorkbenchDurableEventSchema } from '@evidence/protocol/modeling';
import { createEmptyDomainModel } from '@evidence/schema';
import { expect, it } from 'vitest';
import { describePlan } from './businessActivity.js';
import { differences } from './changes.js';
import {
  resolveEvolutionContext,
  validateEvolutionWrite,
} from './evolution.js';
import { References } from './inspect.js';
import { createSnapshotReplay } from './rehearse.js';

const scope = { contexts: 'all', createContexts: true } as const;
function planFor(session: ModelSession, source: string) {
  const compiled = compileSource(source, {
    model: session.getDocument(),
    base: session.version(),
    scope,
  });
  if (compiled.status !== 'ready') throw Error(JSON.stringify(compiled));
  return compiled.plan;
}

function paymentExample(
  title: string,
  quantity: number,
  amount: number,
  suffix: string,
) {
  return `const c = FindContext("采购合同上下文")
const buyer = FindRole(c, "买方")
const seller = FindRole(c, "卖方")
const second = FulfillmentStory(${JSON.stringify(title)}, {context:c,provenance:"simulation"})
const ordered = Perform(second, FindEvidence(c,"采购合同"), {id:"sign",actor:buyer,target:seller,activity:"签署",asOf:"2026-01-01T00:00:00Z",values:{id:"contract-${suffix}",quantity:${quantity}}})
const billed = Perform(second, FindEvidence(c,"付款请求"), {id:"request",actor:seller,target:buyer,activity:"发起",asOf:"2026-01-01T00:00:00Z",values:{id:"request-${suffix}",expiredAt:"2026-01-01T01:00:00Z",requestedMinorUnits:${amount}},basedOn:[ordered]})
Perform(second, FindEvidence(c,"付款确认"), {id:"confirm",actor:buyer,target:seller,activity:"确认",asOf:"2026-01-01T00:30:00Z",values:{paidMinorUnits:${amount}},basedOn:[billed]})`;
}

it('saves and reopens a same-contract second example and its comparison without changing the original', async () => {
  const before = createRehearsablePaymentModel();
  const [original] = before.stories;
  const session = createModelSession({ document: before });
  const plan = planFor(
    session,
    `${paymentExample('一件货品的付款', 1, 100, '18')}
const assembly = AssembleBusinessStory("一件货品回放", second)
Variation(FindFulfillmentStory("正常付款"), second, {assembly:assembly})`,
  );
  const approved = resolveEvolutionContext(before, original.id, {
    kind: 'variation',
  });
  const preview = session.preparePlan(plan, scope);
  if (preview.status !== 'prepared') throw Error(JSON.stringify(preview));
  expect(
    validateEvolutionWrite(before, preview.document, plan, approved),
  ).toBeUndefined();
  const withExtraScene = structuredClone(preview.document);
  withExtraScene.businessStories![0]!.scenes.push({
    id: 'extra',
    sectionId: 'extra',
    title: '未授权说明',
    kind: 'narrative',
    text: '附加另一项约定。',
  });
  expect(validateEvolutionWrite(before, withExtraScene, plan, approved)).toBe(
    'review.evolution_scope',
  );
  const result = session.applyPlan(plan, scope);
  if (result.status !== 'applied') throw Error(JSON.stringify(result));
  const root = await mkdtemp(join(tmpdir(), 'evidence-evolution-'));
  try {
    await writeModelDirectory(root, result.document);
    const loaded = await readModelDirectory(root);
    expect(loaded.issues).toEqual([]);
    const reopened = createModelSession({ document: loaded.document });
    const saved = reopened.getDocument();
    const variant = saved.stories.find(
      ({ title }) => title === '一件货品的付款',
    )!;
    const [journey] = storyCompositions(saved);
    expect(saved.stories.find(({ id }) => id === original.id)).toEqual(
      original,
    );
    expect(
      new Map(saved.entities.map((entity) => [entity.id, entity])),
    ).toEqual(new Map(before.entities.map((entity) => [entity.id, entity])));
    expect(new Map(saved.rules.map((rule) => [rule.id, rule]))).toEqual(
      new Map(before.rules.map((rule) => [rule.id, rule])),
    );
    expect(variant.primaryContextRef).toBe(original.primaryContextRef);
    expect(variant.tags).toEqual(['variation:payment']);
    const index = createStoryIndex(saved);
    expect(
      variationExamples(saved, index.flows, original.id).map(({ id }) => id),
    ).toEqual([variant.id, journey.id]);
    const review = resolveEvolutionContext(
      saved,
      original.id,
      { kind: 'comparison', comparisonFlowId: variant.id },
      index,
    );
    expect(review.dimensions.sample).toEqual({
      sameWorkObjects: true,
      timingsDiffer: false,
      changedFields: expect.arrayContaining([
        'id',
        'quantity',
        'total_minor_units',
        'requested_minor_units',
        'paid_minor_units',
      ]),
    });
    const replay = createSnapshotReplay(saved, reopened.version());
    expect(replay.replay('story', original.id)).toMatchObject({
      passed: true,
      compiledCount: 3,
    });
    expect(replay.replay('story', variant.id)).toMatchObject({
      passed: true,
      compiledCount: 3,
      provenance: 'simulation',
    });
    expect(replay.replay('journey', journey.id)).toMatchObject({
      passed: true,
      compiledCount: 3,
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  expect(session.canUndo()).toBe(false);
});

it('rejects rewriting the original, disguising it with a new title, or linking outside the selected example', () => {
  const before = createRehearsablePaymentModel();
  const session = createModelSession({ document: before });
  const context = resolveEvolutionContext(before, 'payment', {
    kind: 'variation',
  });
  for (const [eml, reason] of [
    [
      `${paymentExample('改写原例', 1, 100, '18')}\nconst base = FindFulfillmentStory("正常付款")\nChangeStep(base.confirm,{narration:"覆写原例说明"})\nVariation(base,second,{})`,
      'review.evolution_baseline_changed',
    ],
    [
      `${paymentExample('只有新标题', 2, 200, '17')}\nVariation(FindFulfillmentStory("正常付款"),second,{})`,
      'review.evolution_distinct_example_required',
    ],
    [paymentExample('没有对照关系', 1, 100, '18'), 'review.evolution_scope'],
  ] as const) {
    const plan = planFor(session, eml);
    const prepared = session.preparePlan(plan, scope);
    if (prepared.status !== 'prepared') throw Error(JSON.stringify(prepared));
    expect(
      validateEvolutionWrite(before, prepared.document, plan, context),
    ).toBe(reason);
  }
  expect(() =>
    resolveEvolutionContext(before, 'payment', {
      kind: 'comparison',
      comparisonFlowId: 'unrelated',
    }),
  ).toThrow('review.target_stale');
  const originalAsPrerequisite = planFor(
    session,
    `${paymentExample('依赖原例', 1, 100, '18')}
const base = FindFulfillmentStory("正常付款")
Use(second,base,{as:"original"})
Variation(base,second,{})`,
  );
  expect(session.applyPlan(originalAsPrerequisite, scope)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'operator.rejected' }],
  });
  expect(session.getDocument()).toBe(before);
  expect(session.canUndo()).toBe(false);
});

it('records a separately selected negotiation channel, not a mislabeled contract example', () => {
  const before = createRehearsablePaymentModel();
  const session = createModelSession({ document: before });
  const context = resolveEvolutionContext(before, 'payment', {
    kind: 'variation',
    variationKind: 'pre_contract',
  });
  const wrong = planFor(
    session,
    `${paymentExample('仍在合同内', 1, 100, '18')}
Variation(FindFulfillmentStory("正常付款"),second,{kind:"pre_contract"})`,
  );
  expect(session.preparePlan(wrong, scope)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'operator.rejected' }],
  });
  const eml = `const d = FindContext("商品目录上下文")
const channel = Context("询价协商",{kind:"pre_contract"})
const seller = Role(channel,"报价方",{kind:"party"})
Assign(Party("报价部门",{domain:d}),seller)
const quote = Channel(channel,"报价单",{kind:"proposal",subjectMatter:"service",issuer:seller})
const example = FulfillmentStory("先询价",{context:channel,provenance:"simulation"})
Perform(example,quote,{id:"quoted",actor:seller,activity:"报价",asOf:"2026-01-01T00:00:00Z",values:{expiredAt:"2026-01-03T00:00:00Z"}})
Variation(FindFulfillmentStory("正常付款"),example,{kind:"pre_contract"})`;
  const plan = planFor(session, eml);
  const candidate = session.preparePlan(plan, scope);
  if (candidate.status !== 'prepared') throw Error(JSON.stringify(candidate));
  expect(
    validateEvolutionWrite(before, candidate.document, plan, context),
  ).toBeUndefined();
  const applied = session.applyPlan(plan, scope);
  if (applied.status !== 'applied') throw Error(JSON.stringify(applied));
  const variant = applied.document.stories.find(
    ({ title }) => title === '先询价',
  )!;
  const index = createStoryIndex(applied.document);
  expect(
    variationExamples(applied.document, index.flows, 'payment'),
  ).toContainEqual({ id: variant.id, title: '先询价' });
  const review = resolveEvolutionContext(applied.document, 'payment', {
    kind: 'comparison',
    comparisonFlowId: variant.id,
  });
  expect(review.dimensions.comparison?.channel).toEqual([
    { id: variant.primaryContextRef, title: '询价协商', kind: 'pre_contract' },
  ]);
  const replay = createSnapshotReplay(applied.document, session.version());
  expect(replay.replay('story', variant.id)).toMatchObject({
    passed: true,
    compiledCount: 1,
  });
});

const confirmations = `const d = Context("检测", {kind:"domain"})
const product = Product("检测服务", {domain:d})
const c = Context("维保合同", {kind:"contract"})
const a = Role(c,"业主",{kind:"party"})
const b = Role(c,"维保方",{kind:"party"})
const terms = Contract(c,"维保协议",{buyer:a,seller:b,subject:product})
const ask = Request(terms,"验收请求",{issuer:a,debtor:b})
const target = Confirmation(ask,"检测验收确认",{issuer:b})
const x = Context("实验室合同",{kind:"contract"})
const p = Role(x,"委托方",{kind:"party"})
const q = Role(x,"实验室",{kind:"party"})
const test = Contract(x,"检测协议",{buyer:p,seller:q,subject:product})
const request = Request(test,"检测请求",{issuer:p,debtor:q})
const provider = Confirmation(request,"实验室回执",{issuer:q})`;

const firstProvider = `${confirmations}
const owner = Party("业主公司",{domain:d})
const maintainer = Party("维保公司",{domain:d})
Assign(owner,a)
Assign(maintainer,b)
Assign(maintainer,p)
Assign(Party("实验室公司",{domain:d}),q)
Deadline(ask,{after:ask.startedAt,within:Hours(24)})
Deadline(request,{after:request.startedAt,within:Hours(24)})
const first = FulfillmentStory("首家检测",{context:x,provenance:"simulation"})
const signed = Perform(first,test,{id:"signed",actor:p,target:q,activity:"签署",asOf:"2026-08-01T08:00:00Z"})
const ordered = Perform(first,request,{id:"ordered",actor:p,target:q,activity:"请求",asOf:"2026-08-01T09:00:00Z",basedOn:[signed]})
const proof = Perform(first,provider,{id:"receipt",actor:q,target:p,activity:"确认检测",asOf:"2026-08-01T10:00:00Z",basedOn:[ordered]})`;

it('registers an ordinary journey with new standalone stories on both sides of a direct contract dependency', () => {
  const before = createRehearsablePaymentModel();
  const session = createModelSession({ document: before });
  const program = `${firstProvider}
Reference(target,provider)
const second = FulfillmentStory("凭检测回执验收",{context:c,provenance:"simulation"})
const results = Use(second,first,{as:"inspection",through:proof})
const termsSigned = Perform(second,terms,{id:"signed",actor:a,target:b,activity:"签署",asOf:"2026-08-01T11:00:00Z"})
const asked = Perform(second,ask,{id:"asked",actor:a,target:b,activity:"请求验收",asOf:"2026-08-01T12:00:00Z",basedOn:[termsSigned]})
Perform(second,target,{id:"accepted",actor:b,target:a,activity:"确认验收",asOf:"2026-08-01T14:00:00Z",basedOn:[asked,results.receipt]})
const assembly = AssembleBusinessStory("检测和验收",second)
Variation(FindFulfillmentStory("正常付款"),second,{assembly:assembly})`;
  const context = resolveEvolutionContext(before, 'payment', {
    kind: 'variation',
  });
  for (const extra of [
    'const detachedDomain = Context("无关领域",{kind:"domain"})\nParty("无关主体",{domain:detachedDomain})',
    'const separate = Request(test,"另一业务的请求",{issuer:p,debtor:q})\nConfirmation(separate,"另一业务的确认",{issuer:q})\nDeadline(separate,{after:separate.startedAt,within:Hours(24)})',
    'Assume(FindFulfillmentStory("正常付款"),{impact:"high",category:"pricing_and_derivation",summary:"改动既有付款",rationale:"无关口径",currentChoice:"原付款",alternatives:[{id:"other",label:"改金额",businessEffect:"付款改变"}]})',
    `const detached = FulfillmentStory("游离验收",{context:c,provenance:"simulation"})\nPerform(detached,terms,{id:"other",actor:a,target:b,activity:"签署",asOf:"2026-09-01T10:00:00Z"})`,
  ]) {
    const plan = planFor(session, `${program}\n${extra}`);
    const candidate = session.preparePlan(plan, scope);
    if (candidate.status !== 'prepared') throw Error(JSON.stringify(candidate));
    expect(
      validateEvolutionWrite(before, candidate.document, plan, context),
    ).toBe('review.evolution_scope');
  }
  const plan = planFor(session, program);
  const candidate = session.preparePlan(plan, scope);
  if (candidate.status !== 'prepared') throw Error(JSON.stringify(candidate));
  expect(
    validateEvolutionWrite(before, candidate.document, plan, context),
  ).toBeUndefined();
  const applied = session.applyPlan(plan, scope);
  if (applied.status !== 'applied') throw Error(JSON.stringify(applied));
  const replay = createSnapshotReplay(applied.document, session.version());
  for (const { id } of applied.document.stories)
    expect(replay.replay('story', id)).toMatchObject({ passed: true });
  expect(
    replay.replay('journey', storyCompositions(applied.document)[0].id),
  ).toMatchObject({ passed: true });
});

it('uses an explicitly approved provider in a new journey while the original receipt selection still replays', () => {
  const session = createModelSession({ document: createEmptyDomainModel() });
  const setup = session.applyPlan(
    planFor(
      session,
      `${firstProvider}
const role = Role(c,"获认可检测凭证",{kind:"evidence"})
Reference(target,role)
Assign(provider,role)
const baseline = FulfillmentStory("验收",{context:c,provenance:"simulation"})
const accepted = Perform(baseline,terms,{id:"signed",actor:a,target:b,activity:"签署",asOf:"2026-08-01T11:00:00Z"})
const asked = Perform(baseline,ask,{id:"asked",actor:a,target:b,activity:"请求验收",asOf:"2026-08-01T12:00:00Z",basedOn:[accepted]})
const slot = Perform(baseline,role,{id:"slot",actor:b,activity:"收取检测回执",asOf:"2026-08-01T13:00:00Z"})
Perform(baseline,target,{id:"accepted",actor:b,target:a,activity:"确认验收",asOf:"2026-08-01T14:00:00Z",basedOn:[asked,slot]})
const assembly = AssembleBusinessStory("首家检测验收",baseline)
Use(assembly,first,{slot:slot,through:proof})`,
    ),
    scope,
  );
  if (setup.status !== 'applied') throw Error(JSON.stringify(setup));
  const before = setup.document;
  const [base] = storyCompositions(before);
  const program = `const c = FindContext("维保合同")
const x = FindContext("实验室合同")
const p = FindRole(x,"委托方")
const q = FindRole(x,"实验室")
const terms = FindEvidence(x,"检测协议")
const req = Request(terms,"复测请求",{issuer:p,debtor:q})
Deadline(req,{after:req.startedAt,within:Hours(24)})
const receipt = Confirmation(req,"复测回执",{issuer:q})
InvertDependency(FindEvidence(c,"检测验收确认"),receipt,{mode:"reuse",role:FindRole(c,"获认可检测凭证")})
const second = FulfillmentStory("复测",{context:x,provenance:"simulation"})
const signed = Perform(second,terms,{id:"signed",actor:p,target:q,activity:"签署",asOf:"2026-08-01T08:00:00Z"})
const ordered = Perform(second,req,{id:"ordered",actor:p,target:q,activity:"请求复测",asOf:"2026-08-01T09:00:00Z",basedOn:[signed]})
const proof = Perform(second,receipt,{id:"receipt",actor:q,target:p,activity:"确认复测",asOf:"2026-08-01T10:00:00Z",basedOn:[ordered]})
const baseline = FindFulfillmentStory("验收")
const assembly = AssembleBusinessStory("复测验收",baseline)
Use(assembly,second,{slot:baseline.slot,through:proof})
Variation(baseline,second,{kind:"roleify_and_invert_dependency",assembly:assembly})`;
  const ordinary = resolveEvolutionContext(before, base.id, {
    kind: 'variation',
  });
  const bypass = planFor(
    session,
    program
      .replace(
        'InvertDependency(FindEvidence(c,"检测验收确认"),receipt,{mode:"reuse",role:FindRole(c,"获认可检测凭证")})',
        'Assign(receipt,FindRole(c,"获认可检测凭证"))',
      )
      .replace('kind:"roleify_and_invert_dependency",', ''),
  );
  const bypassCandidate = session.preparePlan(bypass, scope);
  if (bypassCandidate.status !== 'prepared')
    throw Error(JSON.stringify(bypassCandidate));
  expect(
    validateEvolutionWrite(before, bypassCandidate.document, bypass, ordinary),
  ).toBe('review.evolution_scope');
  // Approval cannot be bypassed by writing the provider assignment directly.
  const refs = new References();
  const impact = differences(before, bypassCandidate.document, [], refs);
  const receipt = bypassCandidate.document.entities.find(
    ({ label }) => label === '复测回执',
  );
  const assignment = bypassCandidate.document.relationships.find(
    (edge) => edge.kind === 'plays_role' && edge.sourceRef === receipt?.id,
  )!;
  expect(impact.requiredApprovals.map(({ ref }) => refs.resolve(ref))).toEqual([
    assignment.id,
  ]);
  const plan = planFor(session, program);
  const candidate = session.preparePlan(plan, scope);
  if (candidate.status !== 'prepared') throw Error(JSON.stringify(candidate));
  expect(
    validateEvolutionWrite(
      before,
      candidate.document,
      plan,
      resolveEvolutionContext(before, base.id, { kind: 'variation' }),
    ),
  ).toBe('review.evolution_scope');
  const context = resolveEvolutionContext(before, base.id, {
    kind: 'variation',
    variationKind: 'roleify_and_invert_dependency',
  });
  expect(
    validateEvolutionWrite(before, candidate.document, plan, context),
  ).toBeUndefined();
  const baseTrace = createStoryIndex(before).flows.find(
    ({ flowId }) => flowId === base.id,
  )!;
  const originalProof = baseTrace.steps.find(
    ({ stepId }) => stepId === 'receipt',
  )!;
  const receiving = baseTrace.steps.find(
    ({ stepId }) => stepId === 'accepted',
  )!;
  expect(
    validateEvolutionWrite(before, candidate.document, plan, {
      ...context,
      selectedSteps: { baselineStepRef: originalProof.ref },
    }),
  ).toBe('review.evolution_scope');
  expect(
    validateEvolutionWrite(before, candidate.document, plan, {
      ...context,
      selectedSteps: { baselineStepRef: receiving.ref },
    }),
  ).toBeUndefined();
  const result = session.applyPlan(plan, scope);
  if (result.status !== 'applied') throw Error(JSON.stringify(result));
  const saved = result.document;
  const activity = ModelingWorkbenchDurableEventSchema.parse({
    version: 1,
    taskId: '00000000-0000-4000-8000-000000000001',
    turnId: '00000000-0000-4000-8000-000000000002',
    sequence: 1,
    base: plan.base,
    kind: 'task.activity',
    activityId: '00000000-0000-4000-8000-000000000003',
    phase: 'tool',
    status: 'completed',
    toolName: 'execute',
    outcome: 'committed',
    ...describePlan(plan, before, saved),
  });
  expect(activity).toMatchObject({
    items: expect.arrayContaining([
      {
        category: 'write',
        operator: 'invert_dependency',
        label: '通过凭证角色接收确认',
        detail: '《检测验收确认》接收《复测回执》 · 获认可检测凭证',
      },
      {
        category: 'write',
        operator: 'spawn_variation',
        label: '登记第二例子',
        detail: '《验收》与《复测》 · 《复测验收》',
      },
    ]),
  });
  const compositions = storyCompositions(saved);
  const variant = compositions.find(({ title }) => title === '复测验收')!;
  const second = saved.stories.find(({ title }) => title === '复测')!;
  expect(compositions.find(({ id }) => id === base.id)).toEqual(base);
  expect(variant.roleBindings[0]?.providerStoryId).toBe(second.id);
  const replay = createSnapshotReplay(saved, session.version());
  expect(replay.replay('journey', base.id)).toMatchObject({ passed: true });
  expect(replay.replay('journey', variant.id)).toMatchObject({ passed: true });
  expect(replay.replay('story', second.id)).toMatchObject({ passed: true });
  expect(variationExamples(saved, replay.index!.flows, base.id)).toContainEqual(
    { id: variant.id, title: '复测验收' },
  );
  const comparisonStep = replay
    .index!.flows.find(({ flowId }) => flowId === variant.id)!
    .steps.find(({ stepId }) => stepId === 'accepted')!;
  const reuseProgram = program
    .replace(
      /const req = Request[^\n]+\nDeadline[^\n]+\nconst receipt = Confirmation[^\n]+/u,
      'const req = FindEvidence(x,"复测请求")\nconst receipt = FindEvidence(x,"复测回执")',
    )
    .replace('FulfillmentStory("复测",', 'FulfillmentStory("合用复测回执",')
    .replace(
      'AssembleBusinessStory("复测验收",',
      'AssembleBusinessStory("再次验收",',
    );
  const existingProvider = planFor(session, reuseProgram);
  const reused = session.preparePlan(existingProvider, scope);
  if (reused.status !== 'prepared') throw Error(JSON.stringify(reused));
  const comparisonContext = resolveEvolutionContext(
    saved,
    base.id,
    {
      kind: 'comparison',
      comparisonFlowId: variant.id,
      variationKind: 'roleify_and_invert_dependency',
    },
    replay.index,
    {
      baselineStepRef: receiving.ref,
      comparisonStepRef: comparisonStep.ref,
    },
  );
  expect(
    validateEvolutionWrite(
      saved,
      reused.document,
      existingProvider,
      comparisonContext,
    ),
  ).toBeUndefined();
  expect(reused.document.relationships).toEqual(saved.relationships);
  expect(
    differences(saved, reused.document, [], new References()).requiredApprovals,
  ).toEqual([]);
  const withAnotherRepairer = planFor(
    session,
    `${reuseProgram}\nAssign(Party("另一家维保公司",{domain:FindContext("检测")}),FindRole(c,"维保方"))`,
  );
  const changedResponsibility = session.preparePlan(withAnotherRepairer, scope);
  if (changedResponsibility.status !== 'prepared')
    throw Error(JSON.stringify(changedResponsibility));
  expect(
    validateEvolutionWrite(
      saved,
      changedResponsibility.document,
      withAnotherRepairer,
      comparisonContext,
    ),
  ).toBe('review.evolution_scope');
});

it('extracts one receiving slot from a proven direct dependency and binds the second provider atomically', () => {
  const session = createModelSession({ document: createEmptyDomainModel() });
  const setup = session.applyPlan(
    planFor(
      session,
      `${firstProvider}
Reference(target,provider)
const spare = Role(c,"其他收据位置",{kind:"evidence"})
Assign(provider,spare)
const foreignRequest = Request(test,"其他检测请求",{issuer:p,debtor:q})
Confirmation(foreignRequest,"未采用的检测回执",{issuer:q})
const baseline = FulfillmentStory("原验收",{context:c,provenance:"simulation"})
const result = Use(baseline,first,{as:"inspection",through:proof})
const signedCore = Perform(baseline,terms,{id:"signed",actor:a,target:b,activity:"签署",asOf:"2026-08-01T11:00:00Z"})
const asked = Perform(baseline,ask,{id:"asked",actor:a,target:b,activity:"请求验收",asOf:"2026-08-01T12:00:00Z",basedOn:[signedCore]})
Perform(baseline,target,{id:"accepted",actor:b,target:a,activity:"确认验收",asOf:"2026-08-01T14:00:00Z",basedOn:[asked,result.receipt]})
AssembleBusinessStory("原验收旅程",baseline)
const alternateRequest = Request(test,"替代检测请求",{issuer:p,debtor:q})
Deadline(alternateRequest,{after:alternateRequest.startedAt,within:Hours(24)})
const alternateReceipt = Confirmation(alternateRequest,"替代检测回执",{issuer:q})
Reference(target,alternateReceipt)
const precedent = FulfillmentStory("现有替代检测",{context:x,provenance:"simulation"})
const contractAgain = Perform(precedent,test,{id:"signed",actor:p,target:q,activity:"签署",asOf:"2026-08-01T08:00:00Z"})
const alternativeOrdered = Perform(precedent,alternateRequest,{id:"ordered",actor:p,target:q,activity:"申请检测",asOf:"2026-08-01T09:00:00Z",basedOn:[contractAgain]})
const alternativeProof = Perform(precedent,alternateReceipt,{id:"proof",actor:q,target:p,activity:"确认检测",asOf:"2026-08-01T10:00:00Z",basedOn:[alternativeOrdered]})
const comparison = FulfillmentStory("对照验收",{context:c,provenance:"simulation"})
const earlier = Use(comparison,precedent,{as:"alternative",through:alternativeProof})
Use(comparison,first,{as:"unused",through:proof})
const comparisonSigned = Perform(comparison,terms,{id:"signed",actor:a,target:b,activity:"签署",asOf:"2026-08-01T11:00:00Z"})
const comparisonAsked = Perform(comparison,ask,{id:"asked",actor:a,target:b,activity:"请求验收",asOf:"2026-08-01T12:00:00Z",basedOn:[comparisonSigned]})
Perform(comparison,target,{id:"accepted",actor:b,target:a,activity:"确认验收",asOf:"2026-08-01T14:00:00Z",basedOn:[comparisonAsked,earlier.proof]})`,
    ),
    scope,
  );
  if (setup.status !== 'applied') throw Error(JSON.stringify(setup));
  const before = setup.document;
  const baseline = before.stories.find(({ title }) => title === '原验收')!;
  const originalVersion = session.version();
  const previousReplay = createSnapshotReplay(before, originalVersion);
  const original = before.entities.find(({ label }) => label === '实验室回执')!;
  const target = before.entities.find(({ label }) => label === '检测验收确认')!;
  const context = resolveEvolutionContext(before, baseline.id, {
    kind: 'variation',
    variationKind: 'roleify_and_invert_dependency',
  });
  const inversionOnly = planFor(
    session,
    `const c = FindContext("维保合同")
const x = FindContext("实验室合同")
InvertDependency(FindEvidence(c,"检测验收确认"),FindEvidence(x,"实验室回执"),{mode:"auto"})`,
  );
  const extracted = session.preparePlan(inversionOnly, scope);
  if (extracted.status !== 'prepared') throw Error(JSON.stringify(extracted));
  const spare = before.entities.find(({ label }) => label === '其他收据位置')!;
  expect(extracted.document.relationships).not.toContainEqual(
    expect.objectContaining({
      kind: 'references',
      sourceRef: target.id,
      targetRef: spare.id,
    }),
  );
  expect(
    validateEvolutionWrite(before, extracted.document, inversionOnly, {
      ...context,
      selectedSteps: { baselineStepRef: `${baseline.id}#accepted` },
    }),
  ).toBeUndefined();
  const program = `const c = FindContext("维保合同")
const a = FindRole(c,"业主")
const b = FindRole(c,"维保方")
const x = FindContext("实验室合同")
const p = FindRole(x,"委托方")
const q = FindRole(x,"实验室")
const terms = FindEvidence(c,"维保协议")
const ask = FindEvidence(c,"验收请求")
const target = FindEvidence(c,"检测验收确认")
const test = FindEvidence(x,"检测协议")
const role = Role(c,"通用检测回执",{kind:"evidence"})
InvertDependency(target,FindEvidence(x,"实验室回执"),{mode:"reuse",role:role})
const request = FindEvidence(x,"替代检测请求")
const alternative = FindEvidence(x,"替代检测回执")
Assign(alternative,role)
const second = FulfillmentStory("替代检测",{context:x,provenance:"simulation"})
const signed = Perform(second,test,{id:"signed",actor:p,target:q,activity:"签署",asOf:"2026-08-01T08:00:00Z"})
const ordered = Perform(second,request,{id:"ordered",actor:p,target:q,activity:"申请检测",asOf:"2026-08-01T09:00:00Z",basedOn:[signed]})
const proof = Perform(second,alternative,{id:"proof",actor:q,target:p,activity:"确认检测",asOf:"2026-08-01T10:00:00Z",basedOn:[ordered]})
const receiving = FulfillmentStory("继续由维保方验收",{context:c,provenance:"simulation"})
const core = Perform(receiving,terms,{id:"signed",actor:a,target:b,activity:"签署",asOf:"2026-08-01T11:00:00Z"})
const asked = Perform(receiving,ask,{id:"asked",actor:a,target:b,activity:"请求验收",asOf:"2026-08-01T12:00:00Z",basedOn:[core]})
const slot = Perform(receiving,role,{id:"slot",actor:b,activity:"收取认可回执",asOf:"2026-08-01T13:00:00Z"})
Perform(receiving,target,{id:"accepted",actor:b,target:a,activity:"确认验收",asOf:"2026-08-01T14:00:00Z",basedOn:[asked,slot]})
const assembly = AssembleBusinessStory("替代检测验收",receiving)
Use(assembly,second,{slot:slot,through:proof})
Variation(FindFulfillmentStory("原验收"),second,{kind:"roleify_and_invert_dependency",assembly:assembly})`;
  const receivingPrefix =
    /const receiving = FulfillmentStory\([^\n]+\nconst core =[^\n]+\nconst asked =[^\n]+/u;
  const borrowed = program.replace(
    receivingPrefix,
    `const receiving = FulfillmentStory("沿用原验收",{context:c,provenance:"simulation"})
const prior = FindFulfillmentStory("原验收")
const old = Use(receiving,prior,{as:"old",through:prior.asked})
const asked = old.asked`,
  );
  const fork = program.replace(
    receivingPrefix,
    `const prior = FindFulfillmentStory("原验收")
const asked = prior.asked
const receiving = FulfillmentStory("沿用超期验收",{context:c,provenance:"simulation",fork:asked,asOf:"2026-08-01T12:30:00Z"})`,
  );
  for (const [source, reason] of [
    [
      program.replace('basedOn:[asked,slot]', 'basedOn:[asked]'),
      'review.evolution_dependency_required',
    ],
    [
      `${program}\nAssign(FindEvidence(x,"未采用的检测回执"),role)`,
      'review.evolution_scope',
    ],
    [borrowed, 'review.evolution_scope'],
    [fork, 'review.evolution_scope'],
  ] as const) {
    const plan = planFor(session, source);
    const candidate = session.preparePlan(plan, scope);
    if (candidate.status !== 'prepared') throw Error(JSON.stringify(candidate));
    expect(
      validateEvolutionWrite(before, candidate.document, plan, context),
    ).toBe(reason);
  }
  const plan = planFor(session, program);
  const candidate = session.preparePlan(plan, scope);
  if (candidate.status !== 'prepared') throw Error(JSON.stringify(candidate));
  expect(
    validateEvolutionWrite(before, candidate.document, plan, context),
  ).toBeUndefined();
  const index = createStoryIndex(before);
  const comparison = index.flows.find(
    ({ flowTitle }) => flowTitle === '对照验收',
  )!;
  const comparisonFocus = {
    kind: 'comparison',
    comparisonFlowId: comparison.flowId,
    variationKind: 'roleify_and_invert_dependency',
  } as const;
  const baselineReceiver = `${baseline.id}#accepted`;
  const comparisonReceiver = comparison.steps.find(
    ({ stepId }) => stepId === 'accepted',
  )!.ref;
  const comparisonProof = comparison.steps.find(
    ({ stepId }) => stepId === 'proof',
  )!.ref;
  const unusedProof = comparison.steps.find(
    ({ entityId }) => entityId === original.id,
  )!.ref;
  for (const [focus, result] of [
    [
      {
        baselineStepRef: baselineReceiver,
        comparisonStepRef: comparisonReceiver,
      },
      undefined,
    ],
    [{ baselineStepRef: baselineReceiver }, undefined],
    [{ comparisonStepRef: comparisonProof }, undefined],
    [
      { baselineStepRef: baselineReceiver, comparisonStepRef: unusedProof },
      'review.evolution_scope',
    ],
    [
      {
        baselineStepRef: `${baseline.id}#asked`,
        comparisonStepRef: comparisonReceiver,
      },
      'review.evolution_scope',
    ],
  ] as const) {
    const focused = resolveEvolutionContext(
      before,
      baseline.id,
      comparisonFocus,
      index,
      focus,
    );
    expect(
      validateEvolutionWrite(before, candidate.document, plan, focused),
    ).toBe(result);
  }
  const result = session.applyPlan(plan, scope);
  if (result.status !== 'applied') throw Error(JSON.stringify(result));
  const saved = result.document;
  const role = saved.entities.find(({ label }) => label === '通用检测回执')!;
  const alternative = saved.entities.find(
    ({ label }) => label === '替代检测回执',
  )!;
  expect(saved.entities.find(({ id }) => id === target.id)).toEqual(target);
  expect(
    saved.relationships.filter(({ targetRef }) => targetRef === role.id),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sourceRef: target.id, kind: 'references' }),
      expect.objectContaining({ sourceRef: original.id, kind: 'plays_role' }),
      expect.objectContaining({
        sourceRef: alternative.id,
        kind: 'plays_role',
      }),
    ]),
  );
  const replay = createSnapshotReplay(saved, originalVersion);
  const priorJourney = storyCompositions(before)[0]!;
  const originalResult = previousReplay.replay('journey', priorJourney.id);
  expect(originalResult).toMatchObject({ passed: true });
  expect(replay.replay('journey', priorJourney.id)).toEqual(originalResult);
  expect(
    replay.replay(
      'journey',
      storyCompositions(saved).find(({ title }) => title === '替代检测验收')!
        .id,
    ),
  ).toMatchObject({ passed: true });
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
});

it('requires approval when an already populated role introduces any receipt the receiver did not previously accept', () => {
  const session = createModelSession({ document: createEmptyDomainModel() });
  const setup = session.applyPlan(
    planFor(
      session,
      `${confirmations}
const role = Role(c,"现成回执位置",{kind:"evidence"})
Reference(target,provider)
Assign(provider,role)
const alternate = Request(test,"其他检测请求",{issuer:p,debtor:q})
const other = Confirmation(alternate,"其他实验室回执",{issuer:q})
Assign(other,role)`,
    ),
    scope,
  );
  if (setup.status !== 'applied') throw Error(JSON.stringify(setup));
  const before = setup.document;
  const plan = planFor(
    session,
    `const c = FindContext("维保合同")
Reference(FindEvidence(c,"检测验收确认"),FindRole(c,"现成回执位置"))`,
  );
  const linked = session.preparePlan(plan, scope);
  if (linked.status !== 'prepared') throw Error(JSON.stringify(linked));
  const refs = new References();
  const addition = linked.document.relationships.find(
    ({ id }) => !before.relationships.some((edge) => edge.id === id),
  )!;
  expect(
    differences(before, linked.document, [], refs).requiredApprovals,
  ).toEqual([
    expect.objectContaining({ ref: refs.issue('relationship', addition.id) }),
  ]);
  const other = before.entities.find(
    ({ label }) => label === '其他实验室回执',
  )!;
  const withoutUnacceptedProvider = (doc: typeof before) => ({
    ...doc,
    relationships: doc.relationships.filter(
      ({ kind, sourceRef }) => kind !== 'plays_role' || sourceRef !== other.id,
    ),
  });
  expect(
    differences(
      withoutUnacceptedProvider(before),
      withoutUnacceptedProvider(linked.document),
      [],
      refs,
    ).requiredApprovals,
  ).toEqual([]);
  expect(
    differences(createEmptyDomainModel(), linked.document, [], refs)
      .requiredApprovals,
  ).toEqual([]);
});

it('requires approval for assigning an already accepted receipt to a second used role', () => {
  const session = createModelSession({ document: createEmptyDomainModel() });
  const setup = session.applyPlan(
    planFor(
      session,
      `${confirmations}
const originalRole = Role(c,"原接收位置",{kind:"evidence"})
const financeRole = Role(c,"财务接收位置",{kind:"evidence"})
Reference(target,originalRole)
Reference(target,financeRole)
Assign(provider,originalRole)`,
    ),
    scope,
  );
  if (setup.status !== 'applied') throw Error(JSON.stringify(setup));
  const before = setup.document;
  const plan = planFor(
    session,
    `const c = FindContext("维保合同")
const proof = FindEvidence(FindContext("实验室合同"),"实验室回执")
Assign(proof,FindRole(c,"财务接收位置"))`,
  );
  const prepared = session.preparePlan(plan, scope);
  if (prepared.status !== 'prepared') throw Error(JSON.stringify(prepared));
  const finance = before.entities.find(
    ({ label }) => label === '财务接收位置',
  )!;
  const assignment = prepared.document.relationships.find(
    ({ kind, targetRef }) => kind === 'plays_role' && targetRef === finance.id,
  )!;
  const refs = new References();
  expect(
    differences(before, prepared.document, [], refs).requiredApprovals,
  ).toEqual([
    expect.objectContaining({ ref: refs.issue('relationship', assignment.id) }),
  ]);
});

it.each(['auto', 'create', 'reuse'] as const)(
  '%s inversion keeps obligations and changes only the concrete receipt connection',
  (mode) => {
    const session = createModelSession({ document: createEmptyDomainModel() });
    const setup = session.applyPlan(
      planFor(
        session,
        `${confirmations}
${
  mode === 'reuse'
    ? 'const role = Role(c,"获认可检测凭证",{kind:"evidence"})\nReference(target,role)'
    : 'Reference(target,provider)'
}`,
      ),
      scope,
    );
    if (setup.status !== 'applied') throw Error(JSON.stringify(setup));
    const before = setup.document;
    const result = session.applyPlan(
      planFor(
        session,
        `const c = FindContext("维保合同")
const target = FindEvidence(c,"检测验收确认")
const provider = FindEvidence(FindContext("实验室合同"),"实验室回执")
InvertDependency(target,provider,${
          mode === 'reuse'
            ? '{mode:"reuse",role:FindRole(c,"获认可检测凭证")}'
            : mode === 'create'
              ? '{mode:"create",label:"获认可检测凭证"}'
              : '{mode:"auto"}'
        })`,
      ),
      scope,
    );
    if (result.status !== 'applied') throw Error(JSON.stringify(result));
    const { document } = result;
    const target = before.entities.find(
      ({ label }) => label === '检测验收确认',
    );
    if (target?.category !== 'evidence')
      throw Error('Missing inspection evidence');
    const provider = before.entities.find(
      ({ label }) => label === '实验室回执',
    )!;
    const socket = document.entities.find(
      (entity) =>
        entity.category === 'role' &&
        entity.kind === 'evidence' &&
        entity.contextRef === target.contextRef,
    )!;
    expect(document.entities.find(({ id }) => id === target.id)).toEqual(
      target,
    );
    expect(document.relationships).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'references',
          sourceRef: target.id,
          targetRef: socket.id,
        }),
        expect.objectContaining({
          kind: 'plays_role',
          sourceRef: provider.id,
          targetRef: socket.id,
        }),
      ]),
    );
    expect(document.relationships).not.toContainEqual(
      expect.objectContaining({
        kind: 'references',
        sourceRef: target.id,
        targetRef: provider.id,
      }),
    );
    expect(document.entities.length).toBe(
      before.entities.length + (mode === 'reuse' ? 0 : 1),
    );
    expect(session.undo()).toBe(true);
    expect(session.getDocument()).toBe(before);
  },
);

it.each([
  'InvertDependency(target,provider,{mode:"auto"})',
  'Reference(target,provider)\nInvertDependency(target,provider,{mode:"auto"})',
  'const role = Role(c,"自行认可的回执",{kind:"evidence"})\nReference(target,role)\nInvertDependency(target,provider,{mode:"reuse",role:role})',
])(
  'does not infer or stage its own authorization for a different receipt: %s',
  (attempt) => {
    const before = createEmptyDomainModel();
    const session = createModelSession({ document: before });
    const plan = planFor(session, `${confirmations}\n${attempt}`);
    expect(session.applyPlan(plan, scope)).toMatchObject({
      status: 'invalid',
      diagnostics: [
        {
          code: 'operator.rejected',
          message: expect.stringContaining('未找到实际的确认引用'),
        },
      ],
    });
    expect(session.getDocument()).toBe(before);
  },
);
