import { buildDelivery } from '@evidence/api';
import { createAcceptanceModel } from '@evidence/api/testing';
import { applyStorySources, storySources } from '@evidence/model-core';
import type { StorySet } from '@evidence/schema';
import { expect, it } from 'vitest';
import { ref, xiqiaoModel } from '../tests/support/xiqiao.js';
import { projectStoryReports } from './storyReferences.js';

function payments() {
  const model = createAcceptanceModel();
  const payment = storySources(model).fulfillmentStories.find(
    (s) => s.id === 'payment',
  )!;
  const [signed, requested, confirmed] = payment.steps;
  if (
    signed?.operation !== 'issue' ||
    requested?.operation !== 'issue' ||
    confirmed?.operation !== 'issue'
  )
    throw new Error('Expected payment issues');
  const confirmation = model.entities.find(
    (e) => e.id === confirmed.evidenceRef,
  )!;
  confirmation.attributes!.push({
    name: 'requested_quantity',
    label: '申请数量',
    meaning: '请求中记录的购买数量',
    valueType: 'int',
    required: true,
    source: {
      kind: 'reference',
      entityRef: requested.evidenceRef,
      attribute: 'quantity',
    },
  });
  const set: StorySet = {
    domainStories: [],
    fulfillmentStories: [
      ...[2, 7].map((quantity) => ({
        ...payment,
        id: `order-${quantity}`,
        steps: [
          { ...signed, values: {} },
          { ...requested, values: { ...requested.values, quantity } },
        ],
      })),
      {
        ...payment,
        id: 'confirm',
        inputs: { request: requested.evidenceRef },
        steps: [
          {
            ...confirmed,
            basedOn: ['input.request'],
            values: { note: 'second#requested' },
          },
        ],
      },
    ],
    businessStories: [
      {
        type: 'business_story',
        id: 'checkout',
        title: '两次付款',
        provenance: 'simulation',
        inputs: {},
        scenes: [
          ...['first', 'second'].map((id, i) => ({
            id,
            storyRef: `order-${i ? 7 : 2}`,
            bindings: {},
            sectionId: id,
            title: id,
            kind: 'fulfillment' as const,
          })),
          ...['left', 'right'].map((id, i) => ({
            id,
            storyRef: 'confirm',
            bindings: { request: i ? 'second#requested' : 'first#requested' },
            sectionId: id,
            title: id,
            kind: 'fulfillment' as const,
          })),
        ],
      },
    ],
  };
  return { model, set, requestType: requested.evidenceRef };
}

it('keeps reference fields, operands, trails and API bindings in the executed invocation', () => {
  const { model, set } = payments();
  applyStorySources(model, set);
  const { replay } = projectStoryReports(model, buildDelivery(model), [], {
    targetFlow: 'checkout',
  }).stories[0]!;
  expect(replay.gaps).toEqual([]);
  for (const [call, source, quantity, previous] of [
    ['left', 'first#requested', 2, 2],
    ['right', 'second#requested', 7, 4],
  ] as const) {
    const step = replay.steps.find((s) => s.ref === `${call}#confirmed`)!;
    const receipt = step.receipt!;
    expect(receipt).toMatchObject({
      stepRef: step.ref,
      provenance: 'simulation',
      prerequisites: [{ previousStepIndex: previous }],
      documentCard: { sources: [{ receiptRef: source }] },
    });
    const fields = [
      ...receipt.documentCard.systemFields,
      ...receipt.documentCard.submittedFields,
    ];
    expect(fields.find((f) => f.name === 'requested_quantity')).toMatchObject({
      rawValue: quantity,
      source: { receiptRef: source },
      trail: [{ stepIndex: previous, fieldName: 'quantity' }],
    });
    expect(fields.find((f) => f.name === 'total_amount')).toMatchObject({
      rawValue: quantity * 50,
      derivation: {
        operands: [
          { source: { receiptRef: source } },
          { source: { receiptRef: source } },
        ],
      },
      trail: [{ stepIndex: previous }, { stepIndex: previous }],
    });
    expect(new Set(step.bindings!.map(({ use }) => use.sceneId))).toEqual(
      new Set([call]),
    );
    if (call === 'left')
      expect(fields.find((f) => f.name === 'note')?.source).toBeUndefined();
  }
});

it('never promotes an external input into a replay anchor or borrows the preceding receipt', () => {
  const { model, set, requestType } = payments();
  const business = set.businessStories[0]!;
  business.inputs.external = requestType;
  const last = business.scenes.at(-1)!;
  if (last.kind !== 'fulfillment') throw new Error('Expected confirmation');
  last.bindings.request = 'input.external';
  applyStorySources(model, set);
  const delivery = buildDelivery(model);
  const selection = { targetFlow: business.id };
  const missing = projectStoryReports(model, delivery, [], selection)
    .stories[0]!;
  expect(missing.replay.gaps).toContainEqual(
    expect.objectContaining({ code: 'input_missing' }),
  );
  expect(missing.replay.steps.some((step) => step.receipt)).toBe(false);
  const emittedAt = '2026-03-31T10:00:00Z';
  const { replay } = projectStoryReports(model, delivery, [], selection, {
    storyInputs: {
      checkout: {
        external: {
          id: 'prior-request',
          type: requestType,
          data: {
            id: 'prior-request',
            quantity: 3,
            unit_price: 50,
            started_at: emittedAt,
            expired_at: '2026-04-01T10:00:00Z',
          },
          evidence: { parentRefs: [], emittedAt, requestState: 'open' },
        },
      },
    },
  }).stories[0]!;
  expect(replay.gaps).toEqual([]);
  const receipt = replay.steps.at(-1)!.receipt!;
  expect(receipt.prerequisites).toEqual([]);
  expect(receipt.documentCard.sources).toBeUndefined();
  expect(receipt.documentCard.unavailableSourceCount).toBe(1);
  const amount = receipt.documentCard.systemFields.find(
    (f) => f.name === 'total_amount',
  );
  expect(amount?.rawValue).toBe(150);
  expect(amount?.derivation?.operands).toEqual([]);
  expect(amount?.trail).toBeUndefined();
});

it('keeps successful receipts but not the failing assertion or any subsequent call', () => {
  const { model, set } = payments();
  set.fulfillmentStories.at(-1)!.steps[0]!.expect = { total_amount: 999 };
  applyStorySources(model, set);
  const { replay } = projectStoryReports(model, buildDelivery(model), [], {
    targetFlow: 'checkout',
  }).stories[0]!;
  expect(replay.status).toBe('failed');
  expect(replay.gaps).toMatchObject([
    { code: 'assertion_failed', sceneId: 'left' },
  ]);
  expect(replay.steps.flatMap((step) => step.receipt?.stepRef ?? [])).toEqual([
    'first#signed',
    'first#requested',
    'second#signed',
    'second#requested',
  ]);
});

it('only attaches graph receipts through the last successfully observed issuance', () => {
  const model = createAcceptanceModel();
  delete model.stories[0]!.steps[1]!.asOf;
  const { replay } = projectStoryReports(model, buildDelivery(model), [], {
    targetFlow: 'payment',
  }).stories[0]!;
  expect(replay.gaps).toMatchObject([{ stepId: 'payment#requested' }]);
  expect(replay.steps.flatMap((step) => step.receipt?.stepRef ?? [])).toEqual([
    'payment#signed',
  ]);
});

it('rejects a confirmation with two equally near providers instead of choosing one', () => {
  const { model, set, requestType } = payments();
  const confirm = set.fulfillmentStories.at(-1)!;
  confirm.inputs.also = requestType;
  const step = confirm.steps[0]!;
  if (step.operation !== 'issue') throw new Error('Expected confirmation');
  step.basedOn = ['input.request', 'input.also'];
  for (const scene of set.businessStories[0]!.scenes)
    if (scene.kind === 'fulfillment' && scene.storyRef === confirm.id)
      scene.bindings.also =
        scene.id === 'left' ? 'second#requested' : 'first#requested';
  applyStorySources(model, set);
  const { replay } = projectStoryReports(model, buildDelivery(model), [], {
    targetFlow: 'checkout',
  }).stories[0]!;
  expect(replay.gaps).toMatchObject([{ sceneId: 'left', stepId: 'confirmed' }]);
  expect(replay.steps.filter((item) => item.receipt).map((s) => s.ref)).toEqual(
    ['first#signed', 'first#requested', 'second#signed', 'second#requested'],
  );
});

it('cannot use another occurrence’s read grant to reach a later issuance', () => {
  const model = xiqiaoModel();
  const set = storySources(model);
  const business = set.businessStories.find(
    (story) => story.id === 'subscribe-and-read',
  )!;
  const browse = business.scenes[0]!;
  const purchase = business.scenes.find(({ id }) => id === 'purchase')!;
  business.scenes = [
    browse,
    { ...browse, id: 'again', sectionId: 'again' },
    purchase,
  ];
  delete business.inputs.paid;
  applyStorySources(model, set);
  const delivery = buildDelivery(model);
  for (const route of delivery.routes)
    if (route.operationUses)
      route.operationUses = route.operationUses.filter(
        (use) => !(use.sceneId === 'again' && use.stepId === 'trial'),
      );
  const { replay } = projectStoryReports(
    model,
    delivery,
    [],
    { targetFlow: business.id },
    {
      storyInputs: {
        [business.id]: {
          reader: { type: ref('reader'), id: 'lin', data: {} },
          column: {
            type: ref('column'),
            id: 'design',
            data: { price_minor: 3900, status: 'published' },
          },
          trial: {
            type: ref('article'),
            id: 'sample',
            parentId: 'design',
            data: { trial: true },
          },
        },
      },
    },
  ).stories[0]!;
  expect(replay.gaps).toMatchObject([{ sceneId: 'again', stepId: 'trial' }]);
  expect(replay.steps.some((step) => step.receipt)).toBe(false);
});

it('links the real grant and request across a resource write without issuing a resource receipt', () => {
  const model = xiqiaoModel();
  const set = storySources(model);
  const business = set.businessStories.find(
    (story) => story.id === 'subscribe-and-read',
  )!;
  business.scenes = business.scenes.filter(({ id }) =>
    ['purchase', 'grant', 'confirm'].includes(id),
  );
  delete business.inputs.paid;
  delete business.inputs.trial;
  applyStorySources(model, set);
  const { replay } = projectStoryReports(
    model,
    buildDelivery(model),
    [],
    { targetFlow: business.id },
    {
      storyInputs: {
        [business.id]: {
          reader: { type: ref('reader'), id: 'lin', data: {} },
          column: {
            type: ref('column'),
            id: 'design',
            data: { price_minor: 3900, status: 'published' },
          },
        },
      },
    },
  ).stories[0]!;
  expect(replay.gaps).toEqual([]);
  const grant = replay.results.find((item) => item.sceneId === 'grant')!.result;
  if (!grant || !('id' in grant))
    throw new Error('Expected a granted resource');
  expect(
    replay.steps.find((s) => s.ref === 'grant#grant')?.receipt,
  ).toBeUndefined();
  const receipt = replay.steps.at(-1)!.receipt!;
  expect(receipt).toMatchObject({
    stepRef: 'confirm#receipt',
    stepIndex: 8,
    prerequisites: [{ previousStepIndex: 5 }],
    activity: { fulfillment: { requests: [{ stepIndex: 5 }] } },
    documentCard: {
      sources: [
        { receiptRef: 'purchase#request' },
        { receiptRef: 'grant#grant' },
      ],
    },
  });
  expect(receipt.documentCard.submittedFields).toContainEqual(
    expect.objectContaining({ name: 'right', rawValue: grant.id }),
  );
});
