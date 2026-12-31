import type { StoryContent } from '@evidence/schema';
import { upsertStoryComposition } from '../story/storySourceBusiness.js';
import { storyStepLocation } from './storyLocations.js';
import {
  createFinanceReplayFixture,
  createPaymentSource,
  createPaymentStory,
  createProcurementModel,
  createRehearsablePaymentModel,
  issueScene,
} from '../testing/modelFixture.js';
import { storyBusinessEvidenceErrors } from '../validation/storyBusinessEvidence.js';
import {
  computeStepHash,
  resolveStoryTraces,
  resolveStoryFixtures,
  resolveStorySteps,
  resolveStory,
} from './storyResolver.js';

function paymentScenes(...steps: StoryContent[]) {
  return [{ id: 'main', title: '付款', steps }];
}

it('TR09 traces equal amounts by causal order, refusing ties and future evidence', () => {
  const model = createRehearsablePaymentModel();
  const scene = issueScene(model.stories[0]!);
  const [signed, request] = scene.steps;
  const due = model.entities
    .find((entity) => entity.id === request!.objectRef)!
    .attributes!.find((field) => field.name === 'requested_minor_units')!;
  due.source = {
    kind: 'reference',
    entityRef: signed!.objectRef,
    attribute: 'total_minor_units',
  };
  delete request!.values[due.name];
  const another = {
    ...signed!,
    sequence: 2,
    id: 'another',
    values: { ...signed!.values, id: 'order-2' },
  };
  scene.steps = [signed!, another, request!];
  request!.sequence = 3;
  request!.basedOn = [another.id];
  const invoice = () => resolveStoryTraces(model)[0]!.steps[2]!;
  expect(invoice()).toMatchObject({
    values: { requested_minor_units: 200 },
    receiptFields: {
      requested_minor_units: {
        kind: 'reference',
        source: { ref: 'payment#another', attribute: 'total_minor_units' },
      },
    },
  });
  expect(storyBusinessEvidenceErrors(model)).toEqual([]);
  request!.basedOn.push(signed!.id);
  expect(invoice().values).not.toHaveProperty(due.name);
  expect(storyBusinessEvidenceErrors(model)).toContainEqual(
    expect.stringMatching(/payment#request: 多份前置原件.*请求金额/),
  );
  request!.basedOn = [another.id];
  another.asOf = '2026-01-02T00:00:00Z';
  expect(invoice().values).not.toHaveProperty(due.name);
});

it('resolves prerequisite and fork visits with their source and keeps only one instance per alias', () => {
  const model = createProcurementModel();
  const primary = createPaymentSource();
  const { steps } = issueScene(primary);
  const dependency = {
    ...primary,
    id: 'external',
    scenes: paymentScenes(steps[0]!),
  };
  model.stories.push(primary, dependency);
  model.stories.push({
    type: 'story',
    kind: 'breach_branch',
    id: 'late',
    title: '逾期',
    contextRef: primary.contextRef,
    inputs: {},
    prerequisites: [{ storyId: dependency.id, alias: 'approval' }],
    forkedFrom: { storyId: primary.id, stepId: 'request' },
    scenes: paymentScenes({
      ...steps[2]!,
      basedOn: ['payment#request', 'approval#sign'],
    }),
  });
  const flow = resolveStoryTraces(model).find(
    ({ flowId }) => flowId === 'late',
  )!;
  expect(flow.steps.map(({ ref, origin }) => [ref, origin])).toEqual([
    ['approval#sign', 'prerequisite'],
    ['payment#sign', 'fork_prefix'],
    ['payment#request', 'fork_prefix'],
    ['late#confirm', 'local'],
  ]);
});

it.each([false, true])(
  'returns independent fixture and step data with replay enabled: %s',
  (replay) => {
    const model = createProcurementModel();
    const payment = createPaymentSource();
    const { steps } = issueScene(payment);
    const step = steps[0]!;
    const request = steps[1]!;
    const id = 'authored-agreement';
    const nested = { ids: [id] };
    step.values = { ...step.values, id };
    request.values = { ...request.values, nested, sameInput: nested };
    request.expect = { ...request.expect, nested };
    payment.fixtures = [
      { id: 'seed', workObjectRef: step.objectRef, values: { nested } },
    ];
    model.stories.push(payment);
    if (replay)
      model.stories.push({
        ...createPaymentSource(),
        id: 'consumer',
        prerequisites: [{ storyId: payment.id, alias: 'replayed' }],
      });
    const flow = replay ? 'consumer' : payment.id;
    const snapshot = structuredClone(model);
    const resolved = resolveStory(model, flow);
    expect(resolveStoryFixtures(model, flow)).toEqual(resolved.fixtures);
    const sign = resolved.steps[0]!;
    const read = resolved.steps[1]!;
    expect(sign.values.id === id).toBe(!replay);
    expect(read.values.nested).toEqual({ ids: [sign.values.id] });
    expect(read.values.sameInput).toEqual(read.values.nested);
    expect(read.values.sameInput).not.toBe(read.values.nested);
    sign.values.id = 'modified';
    resolved.fixtures[0]!.values.nested = null;
    (read.values.nested as typeof nested).ids.push('temporary');
    expect(model).toEqual(snapshot);
  },
);

it.each([
  [2, 2],
  [3, 2],
  [2, 4],
] as const)(
  'keeps identity echoes within their own replay across %i batches of %i copies',
  (batches, copies) => {
    const model = createProcurementModel();
    const payment = createPaymentSource();
    const samples = issueScene(payment).steps;
    samples[0]!.values.id = 'original-agreement';
    samples[1]!.values.agreement_id = 'original-agreement';
    const aggregate = {
      ...createPaymentSource(),
      id: 'aggregate',
      prerequisites: Array.from({ length: copies }, (_, i) => ({
        storyId: payment.id,
        alias: `copy-${i}`,
      })),
    };
    model.stories = [
      payment,
      aggregate,
      {
        ...createPaymentSource(),
        id: 'replay',
        prerequisites: Array.from({ length: batches }, (_, i) => ({
          storyId: aggregate.id,
          alias: `batch-${i}`,
        })),
      },
    ];
    const steps = new Map(
      resolveStorySteps(model, 'replay').map(({ ref, values }) => [
        ref,
        values,
      ]),
    );
    const ids = new Set();
    for (let batch = 0; batch < batches; batch++) {
      for (let copy = 0; copy < copies; copy++) {
        const alias = `batch-${batch}/copy-${copy}`;
        const id = steps.get(`${alias}#sign`)!.id;
        expect(typeof id).toBe('string');
        expect(steps.get(`${alias}#request`)!.agreement_id).toBe(id);
        ids.add(id);
      }
    }
    expect(ids.size).toBe(batches * copies);
    expect(samples[0]!.values.id).toBe('original-agreement');
    expect(samples[1]!.values.agreement_id).toBe('original-agreement');
  },
);

it('retains a readable draft after a rejected issue without carrying its values', () => {
  const model = createRehearsablePaymentModel();
  const [sign, request] = issueScene(model.stories[0]!).steps;
  sign!.expect = { '$.status': 403 };
  const due = model.entities
    .find((entity) => entity.id === request!.objectRef)!
    .attributes!.find((field) => field.name === 'requested_minor_units')!;
  due.source = {
    kind: 'reference',
    entityRef: sign!.objectRef,
    attribute: 'total_minor_units',
  };
  delete request!.values[due.name];
  const [flow] = resolveStoryTraces(model);
  expect(flow!.steps[0]).toMatchObject({
    ref: 'payment#request',
    sequence: 2,
    basedOn: ['payment#sign'],
  });
  expect(flow!.steps[0]!.values).not.toHaveProperty(due.name);
});

it('locates the authored role slot separately from the delegated return', () => {
  const { model } = createFinanceReplayFixture('shared');
  const flow = resolveStoryTraces(model).find(
    (f) => f.flowId === 'accounting',
  )!;
  const returned = flow.steps.find((step) => step.stepId === 'return')!;
  expect(
    storyStepLocation(
      { modelId: model.manifest.id, modelDigest: flow.traceDigest },
      flow.flowId,
      returned,
      flow.journey,
    ),
  ).toMatchObject({
    flowId: 'accounting',
    storyId: 'finance',
    stepKey: 'caller/@accounting-call/finance#return',
    authorStepRef: 'root#finance-slot',
  });
});

it('pins the fingerprints of evidence steps', () => {
  const model = createProcurementModel();
  model.stories.push(createPaymentSource());
  const [flow] = resolveStoryTraces(model);
  expect(flow.steps.map(({ stepHash }) => stepHash)).toEqual([
    'sha256:5abc6ca17b8503dd28772f84de355247d3460affd74f401aff015a4670e975bf',
    'sha256:6f479e8fb4abc887814fc36bb3b3b8affd71615eecbb57d7c568281967150631',
    'sha256:ebd02868dcb5c4d74b50f944755c8e38e5fdcbb10f49559214be09a552cece49',
  ]);
});

it('includes inherited fixtures in the trace and its digest while numbering only evidence steps', () => {
  const model = createProcurementModel();
  const workObjectRef = '42987ca3-9222-558d-a18b-3ba1f14b7967';
  model.entities.push({
    type: 'entity',
    id: workObjectRef,
    key: 'thing.catalogue-entry',
    name: 'Catalogue Entry',
    label: '目录条目',
    category: 'participant',
    kind: 'thing',

    contextRef: '2da449be-a588-5bae-a003-e992e75c00de',
  });
  const story = createPaymentSource();
  const fixture = {
    id: 'register',
    workObjectRef,
    values: {},
  };
  model.stories.push({ ...story, fixtures: [fixture] });
  model.stories.push({
    type: 'story',
    kind: 'breach_branch',
    id: 'branch',
    title: '分支',
    inputs: {},
    contextRef: story.contextRef,
    forkedFrom: { storyId: story.id, stepId: 'sign' },
    fixtures: [
      { ...fixture, id: 'variant', dependsOn: ['payment#register'] },
      {
        ...fixture,
        id: 'detail',
        pathParameters: { variantId: { stepRef: 'variant', jsonpath: '$.id' } },
      },
    ],
    scenes: paymentScenes({
      ...issueScene(story).steps[1]!,
      basedOn: ['payment#sign', 'detail'],
    }),
  });
  expect(resolveStoryFixtures(model, 'branch')).toMatchObject([
    { ref: 'payment#register', origin: 'fork_prefix', dependsOn: [] },
    {
      ref: 'branch#variant',
      origin: 'local',
      dependsOn: ['payment#register'],
    },
    {
      ref: 'branch#detail',
      origin: 'local',
      pathParameters: { variantId: { stepRef: 'branch#variant' } },
    },
  ]);
  const trace = resolveStoryTraces(model).find(
    (flow) => flow.flowId === 'branch',
  )!;
  expect(trace.fixtures).toMatchObject([
    {
      storyId: 'payment',
      fixtureId: 'register',
      ref: 'payment#register',
      origin: 'fork_prefix',
      entityId: workObjectRef,
      entityLabel: '目录条目',
      dependsOn: [],
      values: {},
    },
    {
      ref: 'branch#variant',
      origin: 'local',
      dependsOn: ['payment#register'],
    },
    { ref: 'branch#detail', origin: 'local' },
  ]);
  expect(trace.steps[1].basedOn).toContain(trace.fixtures[2].ref);
  expect(trace.steps.map(({ stepId, sequence }) => [stepId, sequence])).toEqual(
    [
      ['sign', 1],
      ['request', 2],
    ],
  );
  model.stories.find(({ id }) => id === 'payment')!.fixtures![0]!.values = {
    name: '新版',
  };
  const updated = resolveStoryTraces(model).find(
    (flow) => flow.flowId === 'branch',
  )!;
  expect(updated.traceDigest).not.toBe(trace.traceDigest);
  expect(updated.steps).toEqual(trace.steps);
  expect(trace.fixtures[0].values).toEqual({});
});

it('resolves only local fixtures for a detached canvas story and prefers saved lineage once attached', () => {
  const model = createProcurementModel();
  const detached = createPaymentStory();
  detached.prerequisites = [{ storyId: 'absent' }];
  detached.fixtures = [
    {
      id: 'local',
      workObjectRef: model.entities.find(({ key }) => key === 'thing.product')!
        .id,
      values: {},
    },
  ];
  expect(resolveStoryFixtures(model, detached)).toMatchObject([
    { ref: 'payment#local' },
  ]);
  model.stories.push(createPaymentSource());
  expect(resolveStoryFixtures(model, detached)).toEqual([]);
});

it('rejects a Domain participant in an unvalidated story', () => {
  const model = createProcurementModel();
  const story = createPaymentSource();
  model.entities.push({
    type: 'entity',
    id: '42987ca3-9222-558d-a18b-3ba1f14b7967',
    key: 'thing.catalogue-entry',
    name: 'Catalogue Entry',
    label: '目录条目',
    category: 'participant',
    kind: 'thing',

    contextRef: '2da449be-a588-5bae-a003-e992e75c00de',
  });
  model.stories.push({
    ...story,
    scenes: paymentScenes({
      ...issueScene(story).steps[0]!,
      objectRef: '42987ca3-9222-558d-a18b-3ba1f14b7967',
    }),
  });
  expect(() => resolveStoryTraces(model)).toThrow(
    "payment#sign: '42987ca3-9222-558d-a18b-3ba1f14b7967' does not belong to context 'e0d0675e-06b3-5915-af89-0107287723fe'",
  );
});

it('expands nested forks through their exact anchor, including local ID reuse', () => {
  const model = createProcurementModel(),
    parent = createPaymentSource();
  const samples = issueScene(parent).steps;
  const narration = '买方按采购合同发起付款申请。';
  samples[1]!.narration = narration;
  model.stories.push(parent);
  model.stories.push({
    type: 'story',
    kind: 'breach_branch',
    id: 'child',
    title: '分期',
    inputs: {},
    contextRef: parent.contextRef,
    forkedFrom: { storyId: parent.id, stepId: 'request' },
    scenes: paymentScenes({ ...samples[2]!, basedOn: ['payment#request'] }),
  });
  model.stories.push({
    type: 'story',
    kind: 'breach_branch',
    id: 'grandchild',
    title: '复核',
    inputs: {},
    contextRef: parent.contextRef,
    forkedFrom: { storyId: 'child', stepId: 'confirm' },
    scenes: paymentScenes({ ...samples[2]!, basedOn: ['child#confirm'] }),
  });
  const steps = resolveStorySteps(model, 'grandchild');
  expect(steps.map((s) => [s.ref, s.sequence, s.origin])).toEqual([
    ['payment#sign', 1, 'fork_prefix'],
    ['payment#request', 2, 'fork_prefix'],
    ['child#confirm', 3, 'fork_prefix'],
    ['grandchild#confirm', 4, 'local'],
  ]);
  const trace = resolveStoryTraces(model, {
    gaps: ['186b3e07-8be8-5cea-ad93-f899c416d066: missing confirmation'],
  }).find((s) => s.flowId === 'grandchild')!;
  expect(trace.steps[1].gaps).toEqual([
    '186b3e07-8be8-5cea-ad93-f899c416d066: missing confirmation',
  ]);
  expect(trace.steps[1]).toMatchObject({
    actorRef: '49cf3b57-b5d5-5982-a5a6-dda759fc3da4',
    activity: '发起',
    targetActorRef: '60db6e9d-fb72-5844-a565-ecfdfeabe61b',
    narration,
  });
  const step = trace.steps[1];
  expect(computeStepHash({ ...step, activity: '撤回' })).not.toBe(
    step.stepHash,
  );
  expect(
    computeStepHash({
      ...step,
      values: Object.fromEntries(Object.entries(samples[1]!.values).reverse()),
    }),
  ).toBe(step.stepHash);
  expect(samples[1]!.basedOn).toEqual(['sign']);
});

it('carries HTTP assertions into inherited occurrences without changing their identity', () => {
  const model = createProcurementModel();
  const story = createPaymentSource();
  const sign = issueScene(story).steps[0]!;
  model.stories.push(story, {
    ...createPaymentSource(),
    id: 'replay',
    prerequisites: [{ storyId: story.id, alias: 'earlier' }],
  });
  const replay = () =>
    resolveStoryTraces(model).find(({ flowId }) => flowId === 'replay')!;
  const before = replay();
  sign.expect = { '$.total_minor_units': 200 };
  const after = replay();
  const inherited = after.steps.find(({ ref }) => ref === 'earlier#sign')!;
  expect(after.steps.map(({ ref }) => ref)).toEqual(
    before.steps.map(({ ref }) => ref),
  );
  expect(inherited.derivedAssertions).toEqual(sign.expect);
  expect(inherited.stepHash).not.toBe(
    before.steps.find(({ ref }) => ref === inherited.ref)?.stepHash,
  );
  expect(after.traceDigest).not.toBe(before.traceDigest);
  expect(
    after.steps.find(({ ref }) => ref === 'replay#sign')?.derivedAssertions,
  ).toBeUndefined();
});

it('marks only explicit journeys with a reachable breach as exceptions and incomplete stories as fragments', () => {
  const model = createProcurementModel();
  const primary = createPaymentSource();
  const { steps } = issueScene(primary);
  const slot = '0085166c-6073-5b8f-9d86-fbe31383b602';
  model.entities.push({
    type: 'entity',
    category: 'role',
    kind: 'evidence',
    key: 'role.receipt',
    id: slot,
    name: 'Receipt',
    label: '收据',
    contextRef: primary.contextRef!,
  });
  model.stories.push(
    primary,
    {
      ...primary,
      id: 'late',
      kind: 'breach_branch',
      forkedFrom: { storyId: primary.id, stepId: 'request' },
      scenes: paymentScenes({ ...steps[2]!, basedOn: ['payment#request'] }),
    },
    { ...primary, id: 'remedy', prerequisites: [{ storyId: 'late' }] },
    {
      ...primary,
      id: 'provider',
      inputs: { input: steps[0]!.objectRef },
    },
    {
      ...primary,
      id: 'caller',
      scenes: paymentScenes({ ...steps[0]!, objectRef: slot }),
    },
    { ...primary, id: 'summary', prerequisites: [{ storyId: 'caller' }] },
  );
  for (const rootStoryId of ['payment', 'remedy'])
    upsertStoryComposition(model, {
      type: 'journey',
      id: `case-${rootStoryId}`,
      title: rootStoryId,
      rootStoryId,
      prerequisiteBindings: [],
      roleBindings: [],
    });
  const traces = resolveStoryTraces(model);
  expect(
    traces.filter((flow) => flow.exception).map((flow) => flow.flowId),
  ).toEqual(['case-remedy']);
  expect(
    traces.filter((flow) => flow.fragment).map((flow) => flow.flowId),
  ).toEqual(['provider', 'caller', 'summary']);
});
