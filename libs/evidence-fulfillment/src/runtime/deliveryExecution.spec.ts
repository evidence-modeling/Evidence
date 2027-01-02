import { expect, it } from 'vitest';
import {
  catalogIds,
  createCapabilityModel,
  createCatalogModel,
  createPaymentStory,
  createRehearsablePaymentModel,
  evidenceScene,
} from '@evidence/model-core/testing';
import type { Story, DomainModelDocument } from '@evidence/schema';
import {
  createAggregateRuntime,
  createFulfillmentRuntime,
  rehearseStory,
  type DispatchCommand,
} from '../index.js';

const { context, publisher, ops } = catalogIds;
const [sign, request, confirm] = createPaymentStory().steps;
const start = '2026-01-01T00:00:00Z';
const writeTime = '2026-01-01T00:10:00Z';
const end = '2026-01-01T00:30:00Z';
function deliveryModel(model: DomainModelDocument) {
  const catalog = createCatalogModel();
  model.entities.push(...catalog.entities);
  model.relationships.push(...catalog.relationships);
  const receipt = model.entities.find((e) => e.id === confirm!.objectRef);
  if (receipt?.category !== 'evidence') throw Error('Missing receipt');
  receipt.delivery = {
    requestRef: request!.objectRef,
    resourceRef: publisher,
    requestUse: 'order',
    resultUse: 'right',
    sharedUses: ['contract'],
    invariantRefs: ['grant-ok', 'receipt-ok'],
  };
  model.rules.push(
    {
      type: 'rule',
      id: 'grant-ok',
      label: '开通',
      description: '须有申请并成功开通',
      contextRef: context,
      kind: 'invariant',
      trigger: { event: 'on_write', subjectRef: publisher },
      bindings: { order: { ref: request!.objectRef } },
      expression:
        "order.requested_minor_units == 200 && next.status == 'active'",
      resultType: 'bool',
    },
    {
      type: 'rule',
      id: 'receipt-ok',
      label: '回执',
      description: '回执须与交付结果相符',
      contextRef: receipt.contextRef!,
      kind: 'invariant',
      trigger: { event: 'on_write', subjectRef: receipt.id },
      bindings: { right: { ref: publisher }, receipt: { ref: receipt.id } },
      expression: "right.status == 'active' && receipt.paid_minor_units == 200",
      resultType: 'bool',
    },
  );
  return model;
}

it('consumes computed output only through a committed resource write and never completes on bad lineage, timing, or failed invariants', () => {
  const model = deliveryModel(createCapabilityModel());
  model.entities
    .find((e) => e.id === publisher)!
    .attributes!.push({
      name: 'assessment',
      label: '核定',
      meaning: '核定',
      valueType: 'id',
      required: true,
      source: {
        kind: 'reference',
        entityRef: sign!.objectRef,
        attribute: 'assessment',
      },
    });
  const aggregate = createAggregateRuntime(model);
  const runtime = createFulfillmentRuntime(model, {
    clock: () => start,
    idGenerator: (key, n) => `${key}-${n}`,
    capabilities: {
      invoke: () => ({
        ok: true,
        outputs: { reference: 'pricing-7', units: 2 },
      }),
    },
  });
  function createEvidence(
    entityRef: string,
    actingRoleRef: string,
    callerInputs: Record<string, unknown>,
    basedOn: string[],
  ) {
    const result = runtime.dispatch({
      entityRef,
      actingRoleRef,
      callerInputs,
      parentInstanceIds: basedOn,
      basedOn,
    });
    if (!result.ok) throw Error(result.message);
    return result.instance;
  }
  function order() {
    const contract = createEvidence(sign!.objectRef, sign!.actorRef, {}, []);
    const order = createEvidence(
      request!.objectRef,
      request!.actorRef,
      request!.values,
      [contract.instanceId],
    );
    return { contract, order };
  }
  const a = order(),
    b = order();
  expect(aggregate.hasWriteRules(publisher, 'on_write')).toBe(true);
  expect(aggregate.hasWriteRules(confirm!.objectRef, 'on_write')).toBe(false);
  const create = {
    operation: 'create' as const,
    entityRef: publisher,
    address: [],
    actingRoleRef: ops,
    actor: 'manager',
    asOf: writeTime,
    values: { status: 'active' },
    facts: a,
  };
  expect(
    aggregate.execute({
      ...create,
      values: { ...create.values, assessment: 'forged' },
    }),
  ).toMatchObject({ code: 'input.forbiddenField' });
  expect(
    aggregate.execute({ ...create, values: { status: 'pending' } }),
  ).toMatchObject({ failedRuleRef: 'grant-ok' });
  expect(aggregate.preview(create)).toMatchObject({ status: 201 });
  runtime.seedDomainFact({
    entityRef: publisher,
    instanceId: 'seed',
    parentRefs: [],
    values: { id: 'seed', status: 'active', assessment: 'pricing-7' },
  });
  const confirmFor = (id: string, order = a.order): DispatchCommand => ({
    entityRef: confirm!.objectRef,
    actingRoleRef: confirm!.actorRef,
    asOf: end,
    callerInputs: { paid_minor_units: 200 },
    basedOn: [order.instanceId],
    uses: { right: id },
    parentInstanceIds: [order.instanceId, id],
  });
  expect(runtime.dispatch(confirmFor('seed'), aggregate)).toMatchObject({
    code: 'input.invalid',
  });
  function write(facts: typeof a, asOf = writeTime) {
    const result = aggregate.execute({ ...create, facts, asOf });
    if (!result.ok) throw Error(result.code);
    expect(result.values.assessment).toBe('pricing-7');
    runtime.seedDomainFact({
      entityRef: publisher,
      instanceId: result.id,
      parentRefs: [],
      values: result.values,
    });
    return result;
  }
  expect(
    aggregate.execute({ ...create, asOf: '2025-12-31T23:59:00Z' }),
  ).toMatchObject({ code: 'input.invalid' });
  const valid = write(a);
  const receipt = confirmFor(valid.id);
  expect(runtime.dispatch(receipt)).toMatchObject({ code: 'input.invalid' });
  for (const invalid of [
    confirmFor(valid.id, b.order),
    confirmFor(write(b).id),
    confirmFor(write({ ...a, contract: b.contract }).id),
    { ...receipt, basedOn: [] },
    { ...receipt, asOf: start },
    { ...receipt, uses: undefined },
    {
      ...receipt,
      parentInstanceIds: [...receipt.parentInstanceIds, b.order.instanceId],
    },
  ])
    expect(runtime.dispatch(invalid, aggregate)).toMatchObject({
      ok: false,
      code: 'input.invalid',
    });
  expect(
    runtime.dispatch(
      { ...receipt, callerInputs: { paid_minor_units: 1 } },
      aggregate,
    ),
  ).toMatchObject({ status: 409, failedRuleRef: 'receipt-ok' });
  expect(runtime.get(a.order.instanceId)?.requestState).toBe('open');
  expect(runtime.instances(confirm!.objectRef)).toEqual([]);
  expect(runtime.dispatch(receipt, aggregate)).toMatchObject({
    ok: true,
    transitionedRequests: [
      { requestInstanceId: a.order.instanceId, nextState: 'completed' },
    ],
  });
  expect(runtime.get(b.order.instanceId)?.requestState).toBe('open');
  const draft = runtime.exportStoryDraft('核对已完成交付');
  const { steps } = evidenceScene(draft);
  const last = steps.at(-1)!;
  expect(last.basedOn).toEqual([steps[1]!.id]);
  expect(last.uses).toEqual({
    right: draft.fixtures!.find((fact) => fact.values.id === valid.id)!.id,
  });
  expect(runtime.dispatch(receipt, aggregate)).toMatchObject({
    ok: false,
    code: 'state.conflict',
  });
});

it('replays repeated scenes against the exact current output and keeps rejected writes unbound', () => {
  const model = deliveryModel(createRehearsablePaymentModel());
  const payment = model.stories[0]!;
  const receipt = evidenceScene(payment).steps.pop()!;
  model.stories.push({
    type: 'story',
    id: 'finish',
    title: '确认',
    contextRef: payment.contextRef,
    inputs: { order: request!.objectRef, right: publisher },
    scenes: [
      {
        id: 'main',
        title: '确认',
        steps: [
          {
            ...receipt,
            sequence: 1,
            basedOn: ['input.order'],
            uses: { right: 'input.right' },
          },
        ],
      },
    ],
  });
  const activate = {
    id: 'activate',
    objectRef: publisher,
    actorRef: ops,
    activity: '开通',
    kind: 'operation' as const,
    operation: { action: 'create' } as const,
    asOf: writeTime,
    uses: { order: 'input.order', contract: 'input.contract' },
    values: { status: 'active' },
  };
  const renew = {
    ...activate,
    id: 'renew',
    operation: { action: 'update', mode: 'partial' } as const,
    targetRef: 'activate',
  };
  model.stories.push({
    type: 'story',
    id: 'grant',
    title: '开通',
    contextRef: context,
    rootEntityRef: publisher,
    inputs: { order: request!.objectRef, contract: sign!.objectRef },
    scenes: [{ id: 'main', title: '开通', steps: [activate, renew] }],
  });
  const scenes = ['a', 'b'].map((id): Story['scenes'][number] => ({
    id,
    title: id,
    steps: [
      { kind: 'reference', id, storyRef: payment.id, bindings: {} },
      {
        id: `grant-${id}`,
        kind: 'reference',
        storyRef: 'grant',
        bindings: { order: `${id}#request`, contract: `${id}#sign` },
      },
    ],
  }));
  const bindings = { order: 'a#request', right: 'grant-a#renew' };
  const complete = {
    kind: 'reference' as const,
    id: 'complete',
    storyRef: 'finish',
    bindings,
  };
  scenes.push({ id: 'finish', title: '回执', steps: [complete] });
  model.stories.push({
    type: 'story',
    id: 'deliver',
    title: '交付',
    provenance: 'record',
    inputs: {},
    scenes,
  });
  const run = () => rehearseStory(model, { storyId: 'deliver' });
  const success = run();
  expect(success.gaps).toEqual([]);
  expect(
    rehearseStory(model, { storyId: 'deliver', omit: ['grant-a#activate'] }),
  ).toMatchObject({
    gaps: [{ code: 'unsupported_what_if' }],
    results: [],
  });
  expect(success.results.at(-1)).toMatchObject({
    sceneId: 'complete',
    result: { type: receipt.objectRef },
  });
  const delivery = model.stories.find(({ id }) => id === 'deliver')!;
  const inline = {
    kind: 'operation' as const,
    id: 'complete',
    activity: receipt.activity,
    actorRef: receipt.actorRef,
    targetActorRef: receipt.targetActorRef,
    objectRef: receipt.objectRef,
    operation: { action: 'create' as const },
    asOf: receipt.asOf,
    values: receipt.values,
    basedOn: [bindings.order],
    uses: { right: bindings.right },
  };
  delivery.scenes.at(-1)!.steps = [inline];
  expect(rehearseStory(model, { storyId: delivery.id }).passed).toBe(true);
  inline.uses.right = 'grant-a#activate';
  expect(rehearseStory(model, { storyId: delivery.id }).gaps).toMatchObject([
    { code: 'input.invalid', sceneId: 'complete' },
  ]);
  delivery.scenes.at(-1)!.steps = [complete];
  for (const ref of ['grant-b#renew', 'grant-a#activate']) {
    bindings.right = ref;
    expect(run().gaps).toMatchObject([
      { code: 'input.invalid', sceneId: 'complete' },
    ]);
  }
  bindings.right = 'grant-a#renew';
  renew.values.status = 'failed';
  const failure = run();
  expect(failure.status).toBe('failed');
  expect(failure.gaps).toMatchObject([
    { code: 'invariant.violated', sceneId: 'grant-a' },
  ]);
  expect(failure.results.some((result) => result.sceneId === 'complete')).toBe(
    false,
  );
});
