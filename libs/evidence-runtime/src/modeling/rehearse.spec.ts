import {
  applyStoryCatalog,
  migrateStorySet,
  strictValidateDomainModel,
  upsertStoryComposition,
} from '@evidence/model-core';
import {
  storyExecutionIndex,
  issueScene,
  catalogIds,
  createCatalogModel,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import type { StoryContent, StorySet } from '@evidence/schema';
import { expect, it } from 'vitest';
import { inspect, References } from './inspect.js';
import { createSnapshotReplay, rehearse, replayFlowsFor } from './rehearse.js';

it('checks generated instances only through the owner and binds each repeated read to its own request', async () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  const request = issueScene(payment).steps[1]!;
  applyStoryCatalog(model, [
    payment,
    {
      type: 'story',
      id: 'review',
      title: '核对付款',
      contextRef: payment.contextRef,
      inputs: { bill: request.objectRef },
      scenes: [
        {
          id: 'main',
          title: '核对付款',
          steps: [
            {
              kind: 'operation',
              id: 'lookup',
              actorRef: request.actorRef,
              objectRef: request.objectRef,
              operation: { action: 'read', cardinality: 'one' },
              activity: '查阅付款申请',
              scope: 'public',
              targetRef: 'input.bill',
            },
          ],
        },
      ],
    },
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
  const affected = new Set([...storyExecutionIndex(model).generated, 'review']);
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
  for (const helper of storyExecutionIndex(model).generated)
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

function paymentWithCatalog() {
  const model = createRehearsablePaymentModel();
  const catalog = createCatalogModel();
  model.entities.push(...catalog.entities);
  model.rules.push(...catalog.rules);
  model.relationships.push(...catalog.relationships);
  model.manifest.entryContextRefs.push(catalogIds.context);
  model.stories.push(...catalog.stories);
  return model;
}

it('follows only the selected nested resource binding when replaying and inspecting repeated receipts', async () => {
  const model = paymentWithCatalog();
  const [contract, publish] = model.stories;
  publish!.scenes[0]!.steps.length = 1;
  const sign = issueScene(contract!).steps[0]!;
  contract!.inputs = { subject: catalogIds.publisher };
  contract!.scenes[0]!.steps = [
    { ...sign, uses: { publisher: 'input.subject' } },
    {
      kind: 'operation',
      id: 'lookup',
      actorRef: sign.actorRef,
      activity: '核对合同',
      operation: { action: 'read', cardinality: 'one' },
      objectRef: sign.objectRef,
      targetRef: sign.id,
      scope: 'public',
    },
  ];
  applyStoryCatalog(model, [
    ...model.stories,
    {
      type: 'story',
      id: 'cycle',
      title: '签订出版合同',
      inputs: {},
      scenes: [
        {
          id: 'submit',
          title: '申请',
          steps: [
            {
              kind: 'reference',
              id: 'book',
              storyRef: publish.id,
              bindings: {},
            },
            {
              kind: 'reference',
              id: 'review',
              storyRef: contract.id,
              bindings: { subject: 'book#new' },
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'batch',
      title: '两次申请',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'requests',
          title: '两次申请',
          steps: ['first', 'second'].map((id) => ({
            kind: 'reference' as const,
            id,
            storyRef: 'cycle',
            bindings: {},
            overrides: {
              steps: { sign: { values: { id: `${id}-contract` } } },
            },
          })),
        },
      ],
    },
  ]);
  expect(strictValidateDomainModel(model).issues).toEqual([]);
  const base = { revision: 0, digest: 'batch' };
  const refs = new References();
  expect(
    replayFlowsFor(model, new Set([contract.id])).map(({ id }) => id),
  ).toEqual(['cycle', 'batch']);
  expect(
    replayFlowsFor(model, new Set(['batch/second.review#lookup'])),
  ).toEqual([{ kind: 'story', id: 'batch', title: '两次申请' }]);
  expect(replayFlowsFor(model, new Set(['batch/review#lookup']))).toEqual([]);
  const ref = { ...refs.issue('story', 'batch'), kind: 'story' } as const;
  const replay = rehearse(model, { base, mode: 'replay', ref }, refs);
  expect(replay).toMatchObject({ passed: true, compiledCount: 6 });
  if (!('mode' in replay) || replay.mode !== 'replay')
    throw Error('Expected replay');
  const steps = replay.data.steps;
  const first = steps[2]!;
  const second = steps[5]!;
  expect(first.read?.target).toBe('first-contract');
  expect(second.read?.target).toBe('second-contract');
  const ambiguous = refs.issue('step', 'batch/review#sign');
  expect(
    rehearse(
      model,
      { base, mode: 'replay', ref: { ...ambiguous, kind: 'step' } },
      refs,
    ),
  ).toMatchObject({ status: 'denied' });
  expect(
    await inspect(
      '',
      model,
      base,
      { contexts: 'all', createContexts: false },
      refs,
      { view: 'sources', ref: second.ref, fields: ['activity'], limit: 10 },
      new Map(),
    ),
  ).toMatchObject({
    data: {
      focus: {
        instancePath: ['second', 'review'],
        previous: [{ ref: steps[4]!.ref }],
      },
      items: steps.slice(3).map(({ ref: step }) => ({ origin: { step } })),
    },
  });
  const change = {
    kind: 'missing_evidence',
    ref: { ...steps[4]!.ref, kind: 'step' },
  } as const;
  const omitSecond = (through: typeof first) =>
    rehearse(
      model,
      {
        mode: 'what_if',
        base,
        ref: { ...through.ref, kind: 'step' },
        changes: [change],
      },
      refs,
    );
  expect(omitSecond(first)).toMatchObject({ status: 'denied' });
  expect(omitSecond(second)).toMatchObject({
    passed: false,
    compiledCount: 4,
    gaps: expect.arrayContaining([
      expect.objectContaining({ code: 'missing_evidence', ref: steps[4]!.ref }),
    ]),
  });
});

it('replays an inherited issue from a mixed fork and keeps its original template identity', async () => {
  const { model, handoff } = createFinanceReplayFixture('installments');
  const slot = model.entities.find(
    ({ key }) => key === 'role.finance-handoff',
  )!;
  model.entities = model.entities.filter(({ id }) => id !== slot.id);
  model.relationships = model.relationships.filter(
    ({ targetRef }) => targetRef !== slot.id,
  );
  const fork = model.stories.find(({ id }) => id === 'remainder')!;
  fork.scenes[0]!.steps.push({
    kind: 'operation',
    id: 'review',
    operation: { action: 'read', cardinality: 'one' },
    activity: '检查交接',
    actorRef: handoff.actorRef,
    objectRef: handoff.workObjectRef,
    targetRef: handoff.id,
    scope: 'public',
  });
  expect(strictValidateDomainModel(model).issues).toEqual([]);
  const base = { revision: 0, digest: 'mixed-fork' };
  const refs = new References();
  const ref = { ...refs.issue('story', fork.id), kind: 'story' } as const;
  const replay = rehearse(model, { base, mode: 'replay', ref }, refs);
  expect(replay).toMatchObject({ passed: true, compiledCount: 6 });
  if (!('mode' in replay) || replay.mode !== 'replay')
    throw Error('Expected replay');
  const request = replay.data.steps[1]!.ref;
  expect(
    rehearse(
      model,
      { base, mode: 'replay', ref: { ...request, kind: 'step' } },
      refs,
    ),
  ).toMatchObject({
    passed: true,
    totalCount: 2,
    sources: [
      { value: { id: 'order-one' } },
      { ref: request, value: { id: 'payment-one' } },
    ],
  });
  expect(
    await inspect(
      '',
      model,
      base,
      { contexts: 'all', createContexts: false },
      refs,
      { view: 'sources', ref: request, fields: ['activity'], limit: 10 },
      new Map(),
    ),
  ).toMatchObject({
    data: {
      focus: {
        story: refs.issue('story', 'payment'),
        stepId: 'request',
        previous: [{ ref: replay.data.steps[0]!.ref }],
      },
    },
  });
});

it('keeps graph prerequisites in the journey and permits an exact prefix ending in a resource step', () => {
  const model = paymentWithCatalog();
  upsertStoryComposition(model, {
    type: 'journey',
    id: 'purchase',
    title: '出版后付款',
    prerequisites: ['publish'],
    rootStoryId: 'payment',
    roleBindings: [],
    prerequisiteBindings: [],
  });
  const base = { revision: 0, digest: 'purchase' };
  const refs = new References();
  const ref = {
    ...refs.issue('journey', 'purchase'),
    kind: 'journey',
  } as const;
  const replay = rehearse(model, { base, mode: 'replay', ref }, refs);
  expect(replay).toMatchObject({
    verificationStatus: 'passed',
    passed: true,
    compiledCount: 6,
    totalCount: 6,
  });
  if (!('mode' in replay) || replay.mode !== 'replay')
    throw Error('Expected journey');
  const first = replay.data.steps[0]!.ref;
  expect(replay.sources).toContainEqual(
    expect.objectContaining({
      ref: first,
      value: expect.objectContaining({ status: 'draft' }),
    }),
  );
  expect(
    rehearse(
      model,
      { base, mode: 'replay', ref: { ...first, kind: 'step' } },
      refs,
    ),
  ).toMatchObject({
    passed: true,
    totalCount: 1,
    sources: [{ ref: first, value: { status: 'draft' } }],
  });
});

it('surfaces missing instance data and does not count ordinary narrative as validation', () => {
  const model = createRehearsablePaymentModel();
  const payment = storyExecutionIndex(model).issueStories[0]!;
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
  model.stories = migrateStorySet(set);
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
    verificationStatus: 'incomplete',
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
    verificationStatus: 'narrative_only',
    passed: false,
    compiledCount: 0,
    totalCount: 0,
    gaps: [{ code: 'no_steps', ref: narrative }],
  });
});

it('marks results derived from a simulated step even in a recorded business story', () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  issueScene(payment).steps[0]!.provenance = 'simulation';
  model.stories.push({
    type: 'story',
    id: 'recorded-payment',
    title: '付款记录',
    provenance: 'record',
    inputs: {},
    scenes: [
      {
        id: 'payment',
        title: payment.title,
        steps: [
          {
            kind: 'reference',
            id: 'payment',
            storyRef: payment.id,
            bindings: {},
          },
        ],
      },
    ],
  });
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
    const payment = model.stories[0]!;
    const signed = issueScene(payment).steps[0]!;
    if (!signed.targetActorRef) throw Error('Missing recipient');
    payment.scenes[0]!.steps.push({
      kind: 'operation',
      id: 'lookup',
      operation: { action: 'read', cardinality: 'one' },
      scope: 'own',
      actorRef: signed.targetActorRef,
      objectRef: signed.objectRef,
      targetRef: signed.id,
      activity: '查阅本人合同',
    });
    model.stories.push({
      type: 'story',
      id: 'purchase',
      title: '采购',
      provenance,
      inputs: {},
      scenes: [
        {
          id: 'order',
          title: payment.title,
          steps: [
            {
              kind: 'reference',
              id: 'order',
              storyRef: payment.id,
              bindings: {},
            },
          ],
        },
      ],
    });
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
  const payment = model.stories[0]!;
  const [, request, confirmation] = issueScene(payment).steps;
  confirmation!.provenance = 'simulation';
  payment.scenes[0]!.steps.push({
    kind: 'operation',
    id: 'inspect-request',
    operation: { action: 'read', cardinality: 'one' },
    scope: 'public',
    actorRef: request!.actorRef,
    activity: '查阅付款请求状态',
    objectRef: request!.objectRef,
    targetRef: request!.id,
    expect: { requestState: 'completed' },
  });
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
