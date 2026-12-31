import {
  createDomainGraph,
  createWorkspaceSearchRecords,
  selectStoryPlans,
} from '@evidence/model-core';
import { createDesktopFixture } from '@evidence/desktop-testing';
import {
  flowReviewPreview,
  reviewRoute,
} from '@evidence/desktop-testing/liveDelivery';
import {
  createDesktopStoryFixture,
  storyFlow,
} from '@evidence/desktop-testing/story';
import { canonicalStepRef } from '@evidence/schema';
import { expect, it } from 'vitest';
import { buildStorySearchIndex, searchStories } from './storySearch';

const searchOptions = {
  progress: new Map(),
  diagnostics: new Map(),
  inbox: [],
  contexts: new Map(),
};

it('ranks exact field names ahead of instance matches and keeps repeated story destinations distinct on edit', () => {
  const doc = createDesktopFixture();
  const contract = doc.entities.find(({ key }) => key === 'evidence.contract')!;
  const flow = storyFlow();
  const step = flow.steps[0]!;
  const composed = {
    ...flow,
    composed: true as const,
    steps: [
      {
        ...step,
        ref: 'act-one#sign',
        entityId: contract.id,
        instanceLabel: '签署时间 · 首签',
        values: { signed_at: 'first' },
      },
      {
        ...step,
        ref: 'act-two#sign',
        entityId: contract.id,
        instanceLabel: '第二次签署',
        sequence: 2,
        values: { signed_at: 'second' },
      },
    ],
  };
  const records = createWorkspaceSearchRecords(createDomainGraph(doc), [
    composed,
  ]);
  const index = buildStorySearchIndex({ ...searchOptions, records });
  const destination = (stepKey: string, fieldName?: string) => ({
    kind: 'flow',
    location: {
      flowId: composed.flowId,
      stepKey,
      ...(fieldName && { fieldName }),
    },
  });
  expect(
    searchStories(index, '签署时间').map(({ destination }) => destination),
  ).toEqual([
    destination('act-one#sign', 'signed_at'),
    destination('act-two#sign', 'signed_at'),
    destination('act-one#sign'),
  ]);
  expect(
    searchStories(index, '第二次签署').map(({ destination }) => destination),
  ).toEqual([destination('act-two#sign')]);
  expect(
    searchStories(index, 'ACT-TWO#SIGN').map(({ destination }) => destination),
  ).toEqual([destination('act-two#sign')]);
  expect(searchStories(index, '签署时间', 'breach')).toEqual([]);
  const edited = {
    ...doc,
    entities: doc.entities.map((entity) =>
      entity === contract
        ? {
            ...entity,
            attributes: entity.attributes?.map((field) =>
              field.name === 'signed_at'
                ? { ...field, label: '审签日期' }
                : field,
            ),
          }
        : entity,
    ),
  };
  const revised = buildStorySearchIndex({
    ...searchOptions,
    records: createWorkspaceSearchRecords(createDomainGraph(edited), [
      composed,
    ]),
  });
  expect(
    searchStories(revised, '签署时间').map(({ destination }) => destination),
  ).toEqual([destination('act-one#sign')]);
  expect(
    searchStories(revised, '审签日期').map(({ destination }) => destination),
  ).toEqual([
    destination('act-one#sign', 'signed_at'),
    destination('act-two#sign', 'signed_at'),
  ]);
});

it('locates the matching receipt by major currency units without indexing arbitrary example strings', () => {
  const doc = createDesktopFixture();
  const contract = doc.entities.find(({ key }) => key === 'evidence.contract')!;
  const field = contract.attributes!.find(({ name }) => name === 'signed_at')!;
  contract.attributes = [
    ...contract.attributes!,
    { ...field, name: 'due', label: '应付', valueType: 'money' },
  ];
  const flow = storyFlow();
  const step = {
    ...flow.steps[0]!,
    entityId: contract.id,
    values: {
      due: { currency: 'CNY', minorUnits: 123456 },
      signed_at: 'unlisted-content',
    },
  };
  const records = createWorkspaceSearchRecords(createDomainGraph(doc), [
    { ...flow, steps: [step] },
  ]);
  const index = buildStorySearchIndex({ ...searchOptions, records });
  expect(searchStories(index, '1234.56').map((row) => row.destination)).toEqual(
    [
      {
        kind: 'flow',
        location: { flowId: flow.flowId, stepKey: step.ref, fieldName: 'due' },
      },
    ],
  );
  expect(searchStories(index, 'unlisted-content')).toEqual([]);
});

it('indexes declared minor units but not ordinary integers or private text as source amounts', () => {
  const doc = createDesktopFixture();
  const contract = doc.entities.find(({ key }) => key === 'evidence.contract')!;
  const field = contract.attributes![0]!;
  contract.attributes = [
    ...contract.attributes!,
    {
      ...field,
      name: 'paid',
      label: '已付',
      valueType: 'int',
      meaning: '单位为人民币分',
    },
    {
      ...field,
      name: 'count',
      label: '件数',
      valueType: 'uint',
      meaning: '订购数量',
    },
  ];
  doc.stories = [
    {
      id: 'payment',
      title: '付款',
      type: 'story',
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: '付款',
          steps: [
            {
              kind: 'operation',
              id: 'settle',
              actorRef: 'buyer',
              operation: { action: 'create' },
              activity: '支付货款',
              objectRef: contract.id,
              values: {
                paid: 1280012,
                count: 654321,
                signed_at: 'not-for-search',
              },
            },
          ],
        },
      ],
    },
  ];
  const index = buildStorySearchIndex({
    ...searchOptions,
    records: createWorkspaceSearchRecords(createDomainGraph(doc), []),
    sources: selectStoryPlans(doc),
  });
  const [payment] = searchStories(index, '12800.12');
  expect(payment?.label).toContain('12,800.12');
  expect(payment?.destination).toEqual({
    kind: 'source',
    id: 'payment',
    stepRef: 'payment#settle',
    fieldName: 'paid',
  });
  expect(searchStories(index, '654321')).toEqual([]);
  expect(searchStories(index, 'not-for-search')).toEqual([]);
});

it('scopes repeated mixed scenes by alias alongside standalone sources in both lenses', () => {
  const doc = createDesktopFixture();
  const flow = storyFlow();
  const customer = doc.entities.find(({ key }) => key === 'participant.buyer')!;
  const catalog = doc.entities.find(({ key }) => key === 'context.catalog')!;
  if (catalog.category !== 'context') throw Error('Expected catalog');
  catalog.rootRefs!.push(customer.id);
  const contract = flow.steps[0]!;
  doc.stories = [
    {
      type: 'story',
      id: 'orders',
      title: '多次订购',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'first',
          title: '首单',
          steps: [
            { kind: 'narrative', id: 'intro', text: '双方达成协议' },
            {
              kind: 'reference',
              id: 'trial',
              storyRef: 'purchase',
              bindings: {},
            },
          ],
        },
        {
          id: 'next',
          title: '复购',
          steps: [
            {
              kind: 'reference',
              id: 'again',
              storyRef: 'purchase',
              bindings: {},
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'profile',
      title: '客户档案',
      inputs: {},
      rootEntityRef: customer.id,
      scenes: [
        {
          id: 'main',
          title: '客户档案',
          steps: [
            {
              kind: 'operation',
              id: 'lookup',
              operation: { action: 'read', cardinality: 'many' },
              scope: 'public',
              activity: '列出客户',
              actorRef: 'worker',
              objectRef: customer.id,
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'purchase',
      title: '签约与查询',
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: '签约与查询',
          steps: [
            {
              kind: 'operation',
              id: 'sign',
              operation: { action: 'create' },
              activity: '订立合同',
              actorRef: contract.actorRef,
              objectRef: contract.entityId,
              values: { signed_at: '2026-11-12T00:00:00Z' },
            },
            {
              kind: 'operation',
              id: 'lookup',
              operation: { action: 'read', cardinality: 'one' },
              scope: 'authorized',
              activity: '查看合同',
              actorRef: contract.actorRef,
              objectRef: contract.entityId,
              targetRef: 'sign',
            },
          ],
        },
      ],
    },
  ];
  const options = {
    ...searchOptions,
    sources: selectStoryPlans(doc),
    records: createWorkspaceSearchRecords(createDomainGraph(doc), [flow]),
  };
  const business = buildStorySearchIndex({ ...options, engineering: false });
  expect(
    searchStories(business, '查看合同').map((row) => row.destination),
  ).toEqual([
    {
      kind: 'source',
      id: 'orders',
      sectionId: 'first',
      stepRef: 'trial#lookup',
    },
    {
      kind: 'source',
      id: 'orders',
      sectionId: 'next',
      stepRef: 'again#lookup',
    },
    { kind: 'source', id: 'purchase', stepRef: 'purchase#lookup' },
  ]);
  expect(
    searchStories(business, 'signed_at').map((row) => row.destination),
  ).toEqual([
    {
      kind: 'source',
      id: 'orders',
      sectionId: 'first',
      stepRef: 'trial#sign',
      fieldName: 'signed_at',
    },
    {
      kind: 'source',
      id: 'orders',
      sectionId: 'next',
      stepRef: 'again#sign',
      fieldName: 'signed_at',
    },
    {
      kind: 'source',
      id: 'purchase',
      stepRef: 'purchase#sign',
      fieldName: 'signed_at',
    },
  ]);
  expect(searchStories(business, '首单').map((row) => row.destination)).toEqual(
    [{ kind: 'source', id: 'orders', sectionId: 'first' }],
  );
  const engineering = buildStorySearchIndex({ ...options, engineering: true });
  for (const index of [business, engineering]) {
    expect(
      searchStories(index, '列出客户').map((row) => row.destination),
    ).toEqual([{ kind: 'source', id: 'profile', stepRef: 'profile#lookup' }]);
    expect(
      searchStories(index, '查看合同').map((row) => row.destination),
    ).toEqual(
      searchStories(business, '查看合同').map((row) => row.destination),
    );
  }
  const hidden = buildStorySearchIndex({
    ...options,
    sources: options.sources.filter((plan) => plan.storyId !== 'purchase'),
  });
  expect(
    searchStories(hidden, '查看合同').map((row) => row.destination),
  ).toEqual([
    {
      kind: 'source',
      id: 'orders',
      sectionId: 'first',
      stepRef: 'trial#lookup',
    },
    {
      kind: 'source',
      id: 'orders',
      sectionId: 'next',
      stepRef: 'again#lookup',
    },
  ]);
});

it('merges projected fields, readiness and titles into one selectable authored occurrence', () => {
  const document = createDesktopStoryFixture();
  const flow = storyFlow();
  // Its technical name also appears in CEL rules on other receipts.
  const receipt = document.entities.find(
    ({ id }) => id === flow.steps[1]!.entityId,
  )!;
  const field = receipt.attributes!.find(({ name }) => name === 'expired_at')!;
  field.label = '约定交货截止时间';
  const options = {
    ...searchOptions,
    sources: selectStoryPlans(document),
    records: createWorkspaceSearchRecords(createDomainGraph(document), [flow]),
    progress: new Map([
      [
        flow.flowId,
        { compiledCount: 1, totalCount: 3, frontierStepSequence: 2 },
      ],
    ]),
  };
  for (const engineering of [false, true]) {
    const index = buildStorySearchIndex({ ...options, engineering });
    const step = {
      kind: 'source',
      id: flow.flowId,
      stepRef: 'procurement#step-2',
    };
    expect(
      searchStories(index, flow.flowTitle).map((row) => row.destination),
    ).toEqual([{ kind: 'source', id: flow.flowId }]);
    expect(
      searchStories(index, field.label).map((row) => row.destination),
    ).toEqual([{ ...step, fieldName: 'expired_at' }]);
    if (engineering) {
      expect(
        searchStories(index, '', 'all', true).map((row) => row.destination),
      ).toEqual([step]);
    }
  }
});

it('allows draft read story search and exposes only uniquely bound GET destinations', () => {
  const doc = createDesktopFixture();
  const {
    primaryContextRef,
    steps: [step],
  } = storyFlow();
  const id = 'read-signing';
  const stepId = 'lookup';
  const route = reviewRoute('signature-route', 'read', { path: '/Signatures' });
  const ref = canonicalStepRef(id, stepId);
  doc.stories.push({
    type: 'story',
    id,
    title: '查阅签署',
    inputs: {},
    origin: 'authored',
    contextRef: primaryContextRef,
    scenes: [
      {
        id: 'main',
        title: '查阅签署',
        steps: [
          {
            kind: 'operation',
            id: stepId,
            activity: stepId,
            sequence: 1,
            actorRef: step!.actorRef,
            operation: { action: 'read', cardinality: 'one' },
            scope: 'authorized',
            readKind: 'canonical_detail',
            objectRef: step!.entityId,
          },
        ],
      },
    ],
  });
  const records = createWorkspaceSearchRecords(createDomainGraph(doc), []);
  const binding = {
    ref,
    storyId: id,
    stepId,
    routeId: route.id,
    contextRef: '',
    allowedPartyRoleRefs: [],
  };
  const analysis = {
    ...flowReviewPreview(),
    reviewRoutes: [route],
    readBindings: [binding],
  };
  const options = { ...searchOptions, sources: selectStoryPlans(doc), records };
  const draft = buildStorySearchIndex(options);
  expect(
    searchStories(draft, '查阅签署').map((row) => row.destination),
  ).toEqual([{ kind: 'source', id }]);
  expect(searchStories(draft, '/signatures')).toEqual([]);
  const bound = buildStorySearchIndex({ ...options, analysis });
  expect(
    searchStories(bound, ' get /signatures ').map((row) => row.destination),
  ).toEqual([{ kind: 'route', id, routeId: route.id, stepRef: ref }]);
  const ambiguous = buildStorySearchIndex({
    ...options,
    analysis: {
      ...analysis,
      readBindings: [binding, { ...binding, routeId: 'other' }],
    },
  });
  expect(searchStories(ambiguous, '/signatures')).toEqual([]);
  expect(
    searchStories(ambiguous, '查阅签署').map((row) => row.destination),
  ).toEqual([{ kind: 'source', id }]);
});
