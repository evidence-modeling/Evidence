import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileSource } from '@evidence/compiler';
import { evaluateScenario, rehearseStory } from '@evidence/fulfillment';
import {
  replaceStoryCompositions,
  storyCompositions,
  upsertStoryComposition,
} from '@evidence/model-core';
import {
  storyExecutionIndex,
  issueScene,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import { readModelDirectory, writeModelDirectory } from '@evidence/model-io';
import { createModelSession, type ModelSession } from '@evidence/model-session';
import type { DomainModelDocument } from '@evidence/schema';
import { expect, it } from 'vitest';
import { References } from './modeling/inspect.js';

const scope = { contexts: 'all', createContexts: true } as const;
function planFor(session: ModelSession, source: string) {
  const compiled = compileSource(source, {
    model: session.getDocument(),
    base: session.version(),
    scope,
  });
  if (compiled.status !== 'ready') throw new Error(JSON.stringify(compiled));
  return compiled.plan;
}
function apply(session: ModelSession, source: string) {
  const result = session.applyPlan(planFor(session, source), scope);
  if (result.status !== 'applied') throw new Error(JSON.stringify(result));
  return result.document;
}
async function reopen(document: DomainModelDocument) {
  const root = await mkdtemp(join(tmpdir(), 'evidence-composition-'));
  try {
    await writeModelDirectory(root, document);
    const loaded = await readModelDirectory(root);
    expect(loaded.issues).toEqual([]);
    return createModelSession({ document: loaded.document });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

it('publishes a new EML story and a renamed journey even when the journey owns the preferred story ID', () => {
  const document = createRehearsablePaymentModel();
  upsertStoryComposition(document, {
    type: 'journey',
    id: 'story.payment',
    title: '付款旅程',
    rootStoryId: 'payment',
    roleBindings: [],
    prerequisiteBindings: [],
  });
  const session = createModelSession({ document });
  const saved = apply(
    session,
    `const c = FindContext("采购合同上下文")
const s = Story("Payment", {context:c, provenance:"simulation"})
Create(s, FindEvidence(c,"采购合同"), {id:"sign",actor:FindRole(c,"买方"),target:FindRole(c,"卖方"),activity:"签署",asOf:"2026-01-01T00:00:00Z",values:{quantity:1,id:"new-contract"}})
Change(FindStory("付款旅程"),{label:"新版旅程"})`,
  );
  expect(saved.stories.find(({ title }) => title === 'Payment')).toMatchObject({
    id: expect.not.stringMatching(/^story\.payment$/),
    scenes: [{ steps: [{ id: 'sign' }] }],
  });
  expect(storyCompositions(saved)).toMatchObject([
    { id: 'story.payment', title: '新版旅程', rootStoryId: 'payment' },
  ]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(document);
});

it('S2: saves two instances of one authored story, reopens and resolves the original after a reorder', async () => {
  const document = createRehearsablePaymentModel();
  const [payment] = document.stories;
  const [sign, request, confirm] = issueScene(payment).steps;
  const extra = {
    ...sign,
    id: 'another-contract',
    sequence: confirm.sequence,
    asOf: confirm.asOf,
    values: { id: 'another-contract-17', quantity: 1 },
  };
  confirm.sequence = confirm.sequence! + 1;
  issueScene(payment).steps.splice(2, 0, extra);
  const label = (id: string) =>
    JSON.stringify(document.entities.find((entity) => entity.id === id)!.label);
  const session = createModelSession({ document });
  const setup = `const domain = FindContext(${label(payment.contextRef!)})
const actor = FindRole(domain, ${label(sign.actorRef)})
const target = FindRole(domain, ${label(sign.targetActorRef!)})
const terms = FindEvidence(domain, ${label(sign.objectRef)})
const payment = FindStory(${JSON.stringify(payment.title)})
Expose(payment, {confirm: payment.confirm})
const root = Story("两次独立付款", {context: domain, provenance:"simulation"})
Use(root, payment, {as: "a", through: payment.confirm})
Use(root, payment, {as: "b", through: payment.confirm})
Create(root, terms, {id: "later-a", actor: actor, target: target, activity: "签署", asOf: "2026-01-01T04:00:00Z", values: {quantity: 1, id: "later-a"}})
Create(root, terms, {id: "later-b", actor: actor, target: target, activity: "签署", asOf: "2026-01-01T04:00:00Z", values: {quantity: 1, id: "later-b"}})
const assembly = Story("两次付款回放", {rootStory:root})`;
  const source = `${setup}
Use(assembly, payment, {at: "b", through: payment.confirm, overrides: {timeShift: "PT2H", steps: {sign: {values: {id: "contract-18"}}, request: {values: {id: "request-18"}}, confirm: {values: {paidMinorUnits: 100}}}}})`;
  const implicit = `${setup}\nUse(assembly, payment, {at: "b"})`;
  const preview = session.preparePlan(planFor(session, implicit), scope);
  if (preview.status !== 'prepared') throw Error(JSON.stringify(preview));
  const [implicitFlow] = storyCompositions(preview.document);
  expect(implicitFlow.prerequisiteBindings).toStrictEqual([
    { targetRef: 'b', providerStoryId: payment.id },
  ]);
  const initial = await reopen(apply(session, source));
  const [flow] = storyCompositions(initial.getDocument());
  const receiptResults = (saved: DomainModelDocument, count: number) => {
    const result = evaluateScenario(saved, flow.id);
    expect(result).toHaveLength(count);
    expect(result.flatMap(({ gaps }) => gaps)).toEqual([]);
    return result.filter(({ ref }) => ref.endsWith('#confirm'));
  };
  const first = receiptResults(initial.getDocument(), 10);
  expect(first).toMatchObject([
    {
      ref: 'a#confirm',
      values: { paid_minor_units: 200 },
      evidence: { location: { storyId: payment.id, stepId: confirm.id } },
    },
    {
      ref: 'b#confirm',
      values: { paid_minor_units: 100 },
      evidence: { location: { storyId: payment.id, stepId: confirm.id } },
    },
  ]);
  expect(first[0].evidence?.instanceId).not.toEqual(
    first[1].evidence?.instanceId,
  );
  const refs = new References();
  const selected = refs.issue('story', payment.id);
  const original = initial.getDocument();
  const originalVersion = initial.version();
  const owner = 'authorized editor';
  const withSelection = {
    ...scope,
    subject: owner,
    handles: refs.handles(originalVersion, original.manifest.id, owner),
  };
  const reuse = `const root = FindStory("两次独立付款")\nconst original = Ref(${JSON.stringify(selected.id)})\nconst saved = Use(root, original, {as: "a", through: original.confirm})\nconst selected = saved.confirm`;
  const existingRef = compileSource(reuse, {
    model: original,
    base: originalVersion,
    scope: withSelection,
  });
  if (existingRef.status !== 'ready')
    throw new Error(JSON.stringify(existingRef));
  expect(initial.applyPlan(existingRef.plan, scope).status).toBe('unchanged');
  const reordered = await reopen(
    apply(
      initial,
      `const s = FindStory(${JSON.stringify(payment.title)})\nReorder(s, [s.sign, s.${request.id}, s.confirm, Step(s, "another-contract")])`,
    ),
  );
  expect(receiptResults(reordered.getDocument(), 8)).toEqual(first);
  expect(
    compileSource(reuse, {
      model: reordered.getDocument(),
      base: reordered.version(),
      scope: withSelection,
    }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'reference.invalid' }],
  });
  const before = reordered.version();
  const deletion = planFor(
    reordered,
    `const s = FindStory(${JSON.stringify(payment.title)})\nRemoveStep(s.confirm)`,
  );
  expect(deletion.affectedFlows).toContain(flow.id);
  expect(reordered.applyPlan(deletion, scope)).toMatchObject({
    status: 'invalid',
  });
  expect(reordered.version()).toEqual(before);
  expect(reordered.canUndo()).toBe(false);
});

it('S2: EML distinguishes a delegated evidence return from an ordinary prerequisite', async () => {
  const { model, payment } = createFinanceReplayFixture('shared');
  const caller = model.stories.find(({ id }) => id === 'caller')!;
  const seller = model.entities.find(
    ({ key }) => key === 'party.seller-sales',
  )!;
  const slot = model.entities.find(
    ({ key }) => key === 'role.finance-handoff',
  )!;
  if (slot.category !== 'role') throw new Error('Missing evidence slot');
  const context = 'e46db8a0-bbfc-402a-a68d-790d92d83153';
  model.entities.push({
    type: 'entity',
    category: 'context',
    kind: 'pre_contract',
    id: context,
    key: 'context.handoff-review',
    label: 'Handoff review',
    name: 'Handoff review',
  });
  model.manifest.entryContextRefs.push(context);
  slot.contextRef = caller.contextRef = context;
  model.relationships.push({
    type: 'relationship',
    id: 'relation.seller-plays-seller',
    kind: 'plays_role',
    sourceRef: seller.id,
    targetRef: payment.steps[1].actorRef,
    label: '扮演销售方',
  });
  replaceStoryCompositions(model, []);
  const session = createModelSession({ document: model });
  const draft = (returned: string) =>
    `const caller = FindStory("核算全程")\nconst finance = FindStory("财务交接")\nconst assembly = Story("原件核算", {rootStory:caller})\nUse(assembly, finance, {slot: Step(caller, "finance-slot"), through: Step(finance, "${returned}"), as: "accounting-call"})`;
  expect(
    compileSource(draft('handoff'), { model, base: session.version(), scope }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'story.return', candidates: ['return'] }],
  });
  const saved = (await reopen(apply(session, draft('return')))).getDocument();
  const result = evaluateScenario(saved, storyCompositions(saved)[0].id);
  expect(result).toHaveLength(7);
  expect(result.flatMap(({ gaps }) => gaps)).toEqual([]);
  expect(result.find(({ ref }) => ref.endsWith('#handoff'))).toMatchObject({
    values: { recognized_minor_units: 40 },
  });
  expect(result.filter(({ ref }) => ref.endsWith('#confirm'))).toHaveLength(1);

  const label = (ref: string) =>
    JSON.stringify(saved.entities.find(({ id }) => id === ref)!.label);
  const forward = storyExecutionIndex(model)
    .issueStories.find(({ id }) => id === 'finance')!
    .steps.find(({ id }) => id === 'return')!;
  const request = payment.steps[1];
  const consumer = issueScene(caller).steps[0];
  const delegated = createModelSession({ document: saved });
  const source = `const commerce = FindContext(${label(payment.primaryContextRef)})
const receiving = FindContext(${label(context)})
const payment = FindStory(${JSON.stringify(payment.title)})
const inboundRequest = FindEvidence(commerce, ${label(request.workObjectRef)})
const selectedReceipt = FindEvidence(commerce, ${label(forward.workObjectRef)})
const reviewer = FindRole(commerce, ${label(forward.actorRef)})
const slot = FindRole(receiving, ${label(slot.id)})
const provider = Story("复核实收委托", {context: commerce, provenance:"simulation"})
const req = Input(provider, "request", inboundRequest)
const proof = Create(provider, selectedReceipt, {id:"proof", actor:reviewer, activity:"转交", asOf:"2026-01-01T00:40:00Z", basedOn:[req]})
const target = Story("按已选付款请求复核", {context:receiving, provenance:"simulation"})
const input = Use(target, payment, {through: payment.request})
const output = Create(target, slot, {id:"finance-slot", actor:FindRole(commerce, ${label(consumer.actorRef)}), activity:"复核", asOf:"2026-01-01T00:50:00Z", basedOn:[input.request]})
const assembly = Story("临时复核输入", {rootStory:target})
Use(assembly, provider, {slot:output, through:proof, inputs:{request:input.request}})`;
  const reloaded = (await reopen(apply(delegated, source))).getDocument();
  const reviewed = evaluateScenario(
    reloaded,
    storyCompositions(reloaded).find(({ title }) => title === '临时复核输入')!
      .id,
  );
  expect(reviewed.map(({ gaps }) => gaps)).toEqual([[], [], []]);
  expect(reviewed[2]).toMatchObject({
    evidence: {
      dependencies: [{ toStepRef: 'payment#request' }],
      parentInstanceIds: ['payment-one'],
    },
  });
  const template = reloaded.stories.find(
    ({ title }) => title === '复核实收委托',
  )!;
  expect(evaluateScenario(reloaded, template.id)).toEqual([]);
  expect(rehearseStory(reloaded, { storyId: template.id })).toMatchObject({
    status: 'incomplete',
    passed: false,
    gaps: [
      { code: 'input_missing', message: expect.stringContaining('request') },
    ],
  });
});

it('replays an EML branch at the original request without modifying the normal payment', async () => {
  const { model, payment } = createFinanceReplayFixture('installments');
  const slot = model.entities.find(
    ({ key }) => key === 'role.finance-handoff',
  )!;
  model.entities = model.entities.filter((entity) => entity !== slot);
  model.relationships = model.relationships.filter(
    ({ targetRef }) => targetRef !== slot.id,
  );
  const [, request, confirmation] = payment.steps;
  const party = model.entities.find(({ key }) => key === 'party.seller-sales')!;
  model.relationships.push({
    type: 'relationship',
    id: 'relation.seller-plays-seller',
    kind: 'plays_role',
    sourceRef: party.id,
    targetRef: request.actorRef,
    label: '扮演销售方',
  });
  const branch = storyExecutionIndex(model).issueStories.find(
    ({ id }) => id === 'remainder',
  )!;
  const [partial, remainder, handoff] = branch.steps;
  model.stories = model.stories.filter(({ id }) => id === payment.id);
  const session = createModelSession({ document: model });
  const label = (ref: string) =>
    JSON.stringify(model.entities.find(({ id }) => id === ref)!.label);
  const source = `const commerce = FindContext(${label(payment.primaryContextRef)})
const payment = FindStory(${JSON.stringify(payment.title)})
const receiver = FindRole(commerce, ${label(handoff.actorRef)})
const payer = FindRole(commerce, ${label(confirmation.actorRef)})
const receipt = FindEvidence(commerce, ${label(confirmation.workObjectRef)})
const handoff = FindEvidence(commerce, ${label(handoff.workObjectRef)})
const branch = Story("先部分回款再结清", {context:commerce, provenance:"simulation", fork:payment.request, asOf:${JSON.stringify(partial.asOf)}})
const partial = Create(branch, receipt, {id:"partial", actor:payer, activity:"确认", asOf:${JSON.stringify(partial.asOf)}, basedOn:[payment.request], values:{id:"receipt-partial",paidMinorUnits:40}})
const remainder = Create(branch, receipt, {id:"remainder", actor:payer, activity:"确认", asOf:${JSON.stringify(remainder.asOf)}, basedOn:[payment.request,partial], values:{id:"receipt-remainder",paidMinorUnits:160}})
Create(branch, handoff, {id:"handoff", actor:receiver, activity:"交接", asOf:${JSON.stringify(handoff.asOf)}, basedOn:[remainder], values:{expiredAt:${JSON.stringify(handoff.values.expired_at)}}})
Story("同一原单补足", {rootStory:branch})`;
  const withoutClock = source.replace(
    `fork:payment.request, asOf:${JSON.stringify(partial.asOf)}`,
    'fork:payment.request',
  );
  const preview = session.preparePlan(planFor(session, withoutClock), scope);
  if (preview.status !== 'prepared') throw Error(JSON.stringify(preview));
  expect(preview.document.stories[1].forkedFrom).toStrictEqual({
    storyId: payment.id,
    stepId: request.id,
  });
  preview.publish('branch', '分叉不指定时点');
  expect(session.getDocument().stories[1].kind).toBe('breach_branch');
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(model);
  const saved = (await reopen(apply(session, source))).getDocument();
  const replay = evaluateScenario(saved, storyCompositions(saved)[0].id);
  expect(replay.flatMap(({ gaps }) => gaps)).toEqual([]);
  expect(
    replay
      .slice(2)
      .map(
        ({ values }) =>
          values.paid_minor_units ?? values.recognized_minor_units,
      ),
  ).toEqual([40, 160, 200]);
  expect(replay[2].evidence?.parentInstanceIds).toEqual(['payment-one']);
  expect(saved.stories.find(({ id }) => id === payment.id)).toEqual(
    model.stories[0],
  );
  expect(evaluateScenario(saved, payment.id)[2].values.paid_minor_units).toBe(
    200,
  );
});
