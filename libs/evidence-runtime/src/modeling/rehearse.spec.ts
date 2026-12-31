import {
  applyStoryCatalog,
  applyStorySources,
  storyCatalog,
  storySources,
} from '@evidence/model-core';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import type { StoryContent, StorySet } from '@evidence/schema';
import { expect, it } from 'vitest';
import { inspect, References } from './inspect.js';
import { createSnapshotReplay, rehearse, replayFlowsFor } from './rehearse.js';

it('checks generated instances only through the owner and binds each repeated read to its own request', async () => {
  const model = createRehearsablePaymentModel();
  const set = storySources(model);
  const payment = set.fulfillmentStories[0]!;
  const request = payment.steps[1]!;
  set.fulfillmentStories.push({
    type: 'fulfillment_story',
    id: 'review',
    title: '核对付款',
    contextRef: payment.contextRef,
    inputs: { bill: request.evidenceRef },
    steps: [
      {
        id: 'lookup',
        actorRef: request.actorRef,
        evidenceRef: request.evidenceRef,
        operation: 'read',
        activity: '查阅付款申请',
        scope: 'public',
        targetRef: 'input.bill',
      },
    ],
  });
  applyStoryCatalog(model, [
    ...storyCatalog(set),
    {
      type: 'story',
      id: 'pair',
      title: '两次付款',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'payments',
          title: '核对两次付款',
          steps: ['first', 'second'].flatMap((id): StoryContent[] => [
            {
              kind: 'reference',
              id,
              storyRef: payment.id,
              bindings: {},
              overrides: {
                steps: {
                  sign: { values: { id: `${id}-contract` } },
                  request: { values: { id: `${id}-request` } },
                },
              },
            },
            {
              kind: 'reference',
              id: `${id}-review`,
              storyRef: 'review',
              bindings: { bill: `${id}#request` },
            },
          ]),
        },
      ],
    },
  ]);
  const affected = new Set([...model.storyCatalog!.generated, 'review']);
  expect(replayFlowsFor(model, affected)).toEqual([
    { id: 'pair', kind: 'story', title: '两次付款' },
  ]);
  expect(replayFlowsFor(model, affected, new Set(['review']))).toContainEqual({
    id: 'review',
    kind: 'story',
    title: '核对付款',
  });
  const base = { revision: 0, digest: 'abc' };
  const snapshot = createSnapshotReplay(model, base);
  for (const helper of model.storyCatalog!.generated)
    expect(snapshot.replay('story', helper)).toBeUndefined();
  const refs = new References();
  const ref = { ...refs.issue('story', 'pair'), kind: 'story' } as const;
  const replay = rehearse(model, { base, mode: 'replay', ref }, refs);
  if (!('mode' in replay) || replay.mode !== 'replay')
    throw Error('Expected pair replay');
  expect(replay.gaps).toEqual([]);
  expect(replay.data.steps.flatMap(({ read }) => read?.target ?? [])).toEqual([
    'first-request',
    'second-request',
  ]);
  const review = replay.data.steps.at(-1)!.ref;
  const secondRequest = replay.data.steps.at(-3)!.ref;
  expect(
    await inspect(
      '',
      model,
      base,
      { contexts: 'all', createContexts: false },
      refs,
      { view: 'sources', ref: review, fields: ['bindings'], limit: 10 },
      new Map(),
    ),
  ).toMatchObject({
    data: {
      focus: { previous: [{ ref: secondRequest }] },
      items: expect.arrayContaining([
        expect.objectContaining({ value: { bill: 'second#request' } }),
      ]),
    },
  });
});

it('surfaces missing instance data and does not count ordinary narrative as validation', () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  const sign = payment.steps[0]!;
  const set: StorySet = {
    domainStories: [],
    fulfillmentStories: [
      {
        type: 'fulfillment_story',
        id: 'inspect-contract',
        title: '核查合同',
        contextRef: payment.primaryContextRef,
        inputs: { contract: sign.workObjectRef },
        steps: [
          {
            id: 'review',
            actorRef: sign.actorRef,
            evidenceRef: sign.workObjectRef,
            activity: '核查已有合同',
            operation: 'read',
            scope: 'public',
            targetRef: 'input.contract',
          },
        ],
      },
    ],
    businessStories: [
      {
        type: 'business_story',
        id: 'contract-review',
        title: '核查合同',
        provenance: 'simulation',
        inputs: { contract: sign.workObjectRef },
        scenes: [
          {
            kind: 'fulfillment',
            id: 'review',
            sectionId: 'review',
            title: '核查合同',
            storyRef: 'inspect-contract',
            bindings: { contract: 'input.contract' },
          },
        ],
      },
      {
        type: 'business_story',
        id: 'opening',
        title: '开场',
        provenance: 'record',
        inputs: {},
        scenes: [
          {
            kind: 'narrative',
            id: 'intro',
            sectionId: 'intro',
            title: '介绍',
            text: '参加者寒暄。',
          },
        ],
      },
    ],
  };
  applyStorySources(model, set);
  const refs = new References();
  const base = { revision: 0, digest: 'abc' };
  const contract = {
    ...refs.issue('story', 'contract-review'),
    kind: 'story',
  } as const;
  expect(
    rehearse(model, { base, mode: 'replay', ref: contract }, refs),
  ).toMatchObject({
    status: 'ok',
    passed: false,
    compiledCount: 0,
    totalCount: 1,
    gaps: [
      {
        code: 'input_missing',
        ref: contract,
        message: expect.stringContaining('contract'),
      },
    ],
  });
  const narrative = {
    ...refs.issue('story', 'opening'),
    kind: 'story',
  } as const;
  expect(
    rehearse(model, { base, mode: 'replay', ref: narrative }, refs),
  ).toMatchObject({
    status: 'ok',
    passed: false,
    compiledCount: 0,
    totalCount: 0,
    gaps: [{ code: 'no_steps', ref: narrative }],
  });
});

it('marks results derived from a simulated step even in a recorded business story', () => {
  const model = createRehearsablePaymentModel();
  const set = storySources(model);
  const payment = set.fulfillmentStories[0]!;
  const signed = payment.steps[0]!;
  if (signed.operation !== 'issue') throw new Error('Expected signing');
  signed.provenance = 'simulation';
  set.businessStories.push({
    type: 'business_story',
    id: 'recorded-payment',
    title: '付款记录',
    provenance: 'record',
    inputs: {},
    scenes: [
      {
        kind: 'fulfillment',
        id: 'payment',
        sectionId: 'payment',
        title: payment.title,
        storyRef: payment.id,
        bindings: {},
      },
    ],
  });
  applyStorySources(model, set);
  const refs = new References();
  const ref = {
    ...refs.issue('story', 'recorded-payment'),
    kind: 'story',
  } as const;
  const base = { revision: 0, digest: 'abc' };
  expect(rehearse(model, { base, mode: 'replay', ref }, refs)).toMatchObject({
    mode: 'replay',
    passed: true,
    provenance: 'simulation',
    sources: [
      { provenance: 'simulation', value: { id: 'contract-17' } },
      { provenance: 'simulation', value: { id: 'request-17' } },
      { provenance: 'simulation', value: { paid_minor_units: 200 } },
    ],
  });
});

it.each(['record', 'simulation'] as const)(
  'only supplies transport identity for an explicitly simulated business story (%s)',
  (provenance) => {
    const model = createRehearsablePaymentModel();
    const set = storySources(model);
    const payment = set.fulfillmentStories[0]!;
    const signed = payment.steps[0]!;
    if (signed.operation !== 'issue' || !signed.targetActorRef)
      throw Error('Missing recipient');
    payment.steps.push({
      id: 'lookup',
      operation: 'read',
      scope: 'own',
      actorRef: signed.targetActorRef,
      evidenceRef: signed.evidenceRef,
      targetRef: signed.id,
      activity: '查阅本人合同',
    });
    set.businessStories.push({
      type: 'business_story',
      id: 'purchase',
      title: '采购',
      provenance,
      inputs: {},
      scenes: [
        {
          kind: 'fulfillment',
          id: 'order',
          sectionId: 'order',
          title: payment.title,
          storyRef: payment.id,
          bindings: {},
        },
      ],
    });
    applyStorySources(model, set);
    const refs = new References();
    const ref = { ...refs.issue('story', 'purchase'), kind: 'story' } as const;
    const result = rehearse(
      model,
      { mode: 'replay', base: { revision: 0, digest: 'abc' }, ref },
      refs,
    );
    if (provenance === 'record')
      expect(result).toMatchObject({
        passed: false,
        gaps: [{ code: 'actor_missing' }],
      });
    else
      expect(result).toMatchObject({
        passed: true,
        data: {
          steps: expect.arrayContaining([
            expect.objectContaining({
              read: expect.objectContaining({
                scope: 'own',
                actor: 'primary',
                target: 'contract-17',
                result: { kind: 'allowed' },
              }),
            }),
          ]),
        },
      });
  },
);

it('marks a request read after a simulated confirmation changes its state', () => {
  const model = createRehearsablePaymentModel();
  const set = storySources(model);
  const payment = set.fulfillmentStories[0]!;
  const request = payment.steps[1]!;
  const confirmation = payment.steps[2]!;
  if (confirmation.operation !== 'issue')
    throw new Error('Expected confirmation');
  confirmation.provenance = 'simulation';
  payment.steps.push({
    id: 'inspect-request',
    operation: 'read',
    scope: 'public',
    actorRef: request.actorRef,
    activity: '查阅付款请求状态',
    evidenceRef: request.evidenceRef,
    targetRef: request.id,
    expect: { requestState: 'completed' },
  });
  applyStorySources(model, set);
  const refs = new References();
  const ref = { ...refs.issue('story', payment.id), kind: 'story' } as const;
  const base = { revision: 0, digest: 'abc' };
  const replay = rehearse(model, { base, mode: 'replay', ref }, refs);
  expect(replay).toMatchObject({
    mode: 'replay',
    passed: true,
    provenance: 'simulation',
  });
  if (!('mode' in replay) || replay.mode !== 'replay')
    throw new Error('Expected replay');
  expect(replay.sources.map(({ provenance }) => provenance)).toEqual([
    undefined,
    undefined,
    'simulation',
    'simulation',
  ]);
  expect(replay.data.steps.at(-1)?.read).toMatchObject({
    target: 'request-17',
    scope: 'public',
    result: { kind: 'allowed' },
  });
  expect(replay.sources.at(-1)?.value).toMatchObject({
    id: 'request-17',
    requestState: 'completed',
  });
  const through = replay.data.steps.at(-1)!.ref;
  const issued = replay.data.steps[2]!.ref;
  if (through.kind !== 'step' || issued.kind !== 'step')
    throw Error('Expected story steps');
  const variant = rehearse(
    model,
    {
      base,
      mode: 'what_if',
      ref: { ...through, kind: 'step' },
      changes: [{ kind: 'missing_evidence', ref: { ...issued, kind: 'step' } }],
    },
    refs,
  );
  expect(variant).toMatchObject({
    mode: 'what_if',
    passed: false,
    provenance: 'simulation',
    compiledCount: 2,
    totalCount: 4,
    data: { blockingRef: through },
    gaps: [
      { code: 'assertion_failed', ref: through },
      { code: 'missing_evidence', ref: issued },
    ],
  });
  expect(rehearse(model, { base, mode: 'replay', ref }, refs)).toEqual(replay);
});
