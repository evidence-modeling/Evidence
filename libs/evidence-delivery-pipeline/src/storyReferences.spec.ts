import { buildDelivery } from '@evidence/api';
import { createAcceptanceModel } from '@evidence/api/testing';
import { evidenceScene } from '@evidence/model-core/testing';
import { expect, it } from 'vitest';
import { ref, xiqiaoModel } from '../tests/support/xiqiao.js';
import { projectStoryReports, publishStoryReports } from './storyReferences.js';

function payments() {
  const model = createAcceptanceModel();
  const payment = model.stories.find((s) => s.id === 'payment')!;
  const scene = evidenceScene(payment);
  const [signed, requested, confirmed] = scene.steps;
  const confirmation = model.entities.find(
    (e) => e.id === confirmed!.objectRef,
  )!;
  confirmation.attributes!.push({
    name: 'requested_quantity',
    label: '申请数量',
    meaning: '请求中记录的购买数量',
    valueType: 'int',
    required: true,
    source: {
      kind: 'reference',
      entityRef: requested!.objectRef,
      attribute: 'quantity',
    },
  });
  const requestType = requested!.objectRef;
  const confirm = {
    ...payment,
    id: 'confirm',
    inputs: { request: requestType } as Record<string, string>,
    scenes: [
      {
        ...scene,
        steps: [
          {
            ...confirmed!,
            basedOn: ['input.request'],
            values: { note: 'second#requested' },
          },
        ],
      },
    ],
  };
  const checkout = {
    type: 'story' as const,
    id: 'checkout',
    title: '两次付款',
    provenance: 'simulation' as const,
    inputs: {} as Record<string, string>,
    scenes: ['first', 'second', 'left', 'right'].map((id, i) => ({
      id,
      title: id,
      steps: [
        {
          id,
          kind: 'reference' as const,
          storyRef: i < 2 ? `order-${i ? 7 : 2}` : 'confirm',
          bindings: (i < 2
            ? {}
            : {
                request: i === 2 ? 'first#requested' : 'second#requested',
              }) as Record<string, string>,
        },
      ],
    })),
  };
  model.stories = [
    checkout,
    ...[2, 7].map((quantity) => ({
      ...payment,
      id: `order-${quantity}`,
      scenes: [
        {
          ...scene,
          steps: [
            { ...signed!, values: {} },
            { ...requested!, values: { ...requested!.values, quantity } },
          ],
        },
      ],
    })),
    confirm,
  ];
  return { model, checkout, confirm, requestType };
}

it('keeps narration between the two receipts of its own invocation', () => {
  const { model } = payments();
  const order = model.stories.find((s) => s.id === 'order-2')!;
  order.scenes[0]!.steps.splice(1, 0, {
    id: 'check',
    kind: 'narrative',
    text: '店员核对数量',
    activity: { actor: '店员', activity: '核对', workObject: '数量' },
  });
  const { replay } = projectStoryReports(model, buildDelivery(model), [], {
    targetFlow: 'checkout',
  }).stories[0]!;
  expect(replay.gaps).toEqual([]);
  const [signed, requested, next] = replay.steps;
  expect(replay.timeline?.slice(0, 4)).toMatchObject([
    { id: signed!.ref },
    { id: 'first.check', text: '店员核对数量' },
    { id: requested!.ref },
    { id: next!.sceneId },
  ]);
  expect(signed!.timelineId).toBe(signed!.ref);
  expect(requested!.timelineId).toBe('first#requested');
});
it('keeps reference fields, operands, trails and API bindings in the executed invocation', () => {
  const { model } = payments();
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

it('keeps a selected root identical to publication without borrowing grants from another invocation', () => {
  const { model, checkout } = payments();
  model.stories.push({ ...checkout, id: 'alternate' });
  const delivery = buildDelivery(model);
  for (const route of delivery.routes)
    if (route.operationUses)
      route.operationUses = route.operationUses.filter(
        (use) => use.instanceId !== 'checkout/left#confirmed',
      );
  const selected = projectStoryReports(model, delivery, [], {
    targetFlow: checkout.id,
  }).stories;
  const published = JSON.parse(
    publishStoryReports(model, delivery)['stories.json'],
  );
  expect(selected).toEqual([published.stories[0]]);
  const { steps } = selected[0]!.replay;
  expect(steps.find((step) => step.ref === 'left#confirmed')).toMatchObject({
    instanceId: 'checkout/left#confirmed',
    alias: 'left#confirmed',
    bindings: [],
    receipt: { documentCard: { sources: [{ receiptRef: 'first#requested' }] } },
  });
  const right = steps.find((step) => step.ref === 'right#confirmed')!;
  expect(new Set(right.bindings!.map(({ use }) => use.instanceId))).toEqual(
    new Set(['checkout/right#confirmed']),
  );
  const template = projectStoryReports(model, delivery, [], {
    targetFlow: 'confirm',
  }).stories[0]!;
  expect(
    new Set(
      template.replay.steps[0]!.bindings!.map(({ use }) => use.instanceId),
    ),
  ).toEqual(
    new Set([
      'alternate/left#confirmed',
      'alternate/right#confirmed',
      'checkout/right#confirmed',
    ]),
  );
});

it('never promotes an external input into a replay anchor or borrows the preceding receipt', () => {
  const { model, checkout: business, requestType } = payments();
  business.inputs.external = requestType;
  const last = business.scenes.at(-1)!.steps[0]!;
  last.bindings.request = 'input.external';
  const delivery = buildDelivery(model);
  const selection = { targetFlow: business.id };
  const missing = projectStoryReports(model, delivery, [], selection)
    .stories[0]!;
  expect(missing.replay.gaps).toContainEqual(
    expect.objectContaining({ code: 'input_missing' }),
  );
  expect(missing.replay.steps.some((step) => step.receipt)).toBe(false);
  const createdAt = '2026-03-31T10:00:00Z';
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
            started_at: createdAt,
            expired_at: '2026-04-01T10:00:00Z',
          },
          evidence: { parentRefs: [], createdAt, requestState: 'open' },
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
  const { model, confirm } = payments();
  evidenceScene(confirm).steps[0]!.expect = { total_amount: 999 };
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

it('only attaches graph receipts through the last observed evidence creation', () => {
  const model = createAcceptanceModel();
  delete evidenceScene(model.stories[0]!).steps[1]!.asOf;
  const { replay } = projectStoryReports(model, buildDelivery(model), [], {
    targetFlow: 'payment',
  }).stories[0]!;
  expect(replay.gaps).toMatchObject([{ stepId: 'payment#requested' }]);
  expect(replay.steps.flatMap((step) => step.receipt?.stepRef ?? [])).toEqual([
    'payment#signed',
  ]);
});

it('rejects a confirmation with two equally near providers instead of choosing one', () => {
  const { model, checkout, confirm, requestType } = payments();
  confirm.inputs.also = requestType;
  const step = evidenceScene(confirm).steps[0]!;
  step.basedOn = ['input.request', 'input.also'];
  for (const { steps } of checkout.scenes)
    for (const call of steps)
      if (call.storyRef === confirm.id)
        call.bindings.also =
          call.id === 'left' ? 'second#requested' : 'first#requested';
  const { replay } = projectStoryReports(model, buildDelivery(model), [], {
    targetFlow: 'checkout',
  }).stories[0]!;
  expect(replay.gaps).toMatchObject([{ sceneId: 'left', stepId: 'confirmed' }]);
  expect(replay.steps.filter((item) => item.receipt).map((s) => s.ref)).toEqual(
    ['first#signed', 'first#requested', 'second#signed', 'second#requested'],
  );
});

it('cannot use another occurrence’s read grant to reach a later evidence creation', () => {
  const model = xiqiaoModel();
  const business = model.stories.find(({ id }) => id === 'subscribe-and-read')!;
  const browse = business.scenes[0]!;
  const purchase = business.scenes.find(({ id }) => id === 'purchase')!;
  business.scenes = [
    browse,
    { ...browse, id: 'again', steps: [{ ...browse.steps[0]!, id: 'again' }] },
    purchase,
  ];
  delete business.inputs.paid;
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

it('links the real grant and request across a resource write without creating a resource receipt', () => {
  const model = xiqiaoModel();
  const business = model.stories.find(({ id }) => id === 'subscribe-and-read')!;
  business.scenes = business.scenes.filter(({ id }) =>
    ['purchase', 'access'].includes(id),
  );
  delete business.inputs.paid;
  delete business.inputs.trial;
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
