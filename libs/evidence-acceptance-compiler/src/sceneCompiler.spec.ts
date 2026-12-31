import { expect, it } from 'vitest';
import type { StoryExecutionInputs } from './sceneCompiler.js';
import { createAcceptanceModel } from '@evidence/api/testing';
import { buildDelivery } from '@evidence/api';
import { applyStoryCatalog } from '@evidence/model-core';
import {
  catalogIds,
  createCatalogModel,
  fixtureRuleOfKind,
  issueScene,
} from '@evidence/model-core/testing';
import type {
  DomainModelDocument,
  Story,
  StoryContent,
} from '@evidence/schema';
import {
  buildAcceptancePlan,
  validateAcceptancePlan,
} from './acceptancePlan.js';
import { projectAcceptanceTests } from './projectSuite.js';
import { acceptanceReviewOf } from './negativeDefenses.js';

const { publisher, admin, ops, context } = catalogIds;
const story: Omit<Story, 'scenes'> = {
  type: 'story',
  id: 'release-order',
  title: '发行与订阅',
  inputs: {},
  provenance: 'record',
};
const publish = {
  id: 'catalog',
  kind: 'reference' as const,
  storyRef: 'publish',
  bindings: {},
};
const launch = (...steps: StoryContent[]) => ({
  id: 'launch',
  title: '发行',
  steps,
});
const inspect = {
  type: 'story',
  id: 'inspect',
  title: '查阅发行状态',
  contextRef: context,
  rootEntityRef: publisher,
  inputs: { book: publisher },
  scenes: [
    {
      id: 'main',
      title: '查阅发行状态',
      steps: [
        {
          kind: 'operation',
          operation: { action: 'read', cardinality: 'one' },
          id: 'lookup',
          activity: '查看',
          actorRef: admin,
          scope: 'authorized',
          objectRef: publisher,
          targetRef: 'input.book',
          expect: { status: 'published' },
        },
      ],
    },
  ],
} satisfies Story;
function compile(model: DomainModelDocument, id?: string) {
  const delivery = buildDelivery(model);
  const suite = projectAcceptanceTests(
    model,
    delivery.routes,
    id,
    delivery.openapi,
    { delivery },
  );
  const plan = buildAcceptancePlan(model, suite);
  validateAcceptancePlan(JSON.parse(JSON.stringify(plan)));
  return suite;
}

it('selects a narrative without emitting an empty HTTP flow', () => {
  const model = createCatalogModel();
  model.stories.push({
    ...story,
    scenes: [
      {
        id: 'launch',
        title: '背景',
        steps: [
          {
            id: 'opening',
            kind: 'narrative',
            text: '开始发行。',
          },
        ],
      },
    ],
  });
  expect(projectAcceptanceTests(model, undefined, story.id).flows).toEqual([]);
});

it('executes inline writes and a public query only inside their authored flow', () => {
  const model = createCatalogModel();
  const source = model.stories[0]!;
  source.origin = 'authored';
  source.scenes[0]!.steps.push({
    kind: 'operation',
    id: 'browse',
    activity: '查看目录',
    actorRef: ops,
    objectRef: publisher,
    operation: { action: 'read', cardinality: 'many' },
    scope: 'public',
  });
  source.scenes[0]!.steps.unshift({
    kind: 'narrative',
    id: 'intro',
    text: '发行后查看目录。',
  });
  applyStoryCatalog(model, [source]);
  const suite = compile(model);
  const roots = suite.flows.filter((flow) => flow.origin === 'authored');
  expect(roots.map((flow) => flow.id)).toEqual([source.id]);
  const steps = roots[0]!.steps.filter((step) => !step.provenance?.purpose);
  expect(steps.map((step) => step.ref)).toEqual([
    'publish/new#new',
    'publish/add#add',
    'publish/release#release',
    'publish/browse#browse',
  ]);
  expect(steps[1]!.dependencies).toContain(steps[0]!.ref);
  expect(steps[3]).toMatchObject({ route: { method: 'GET' }, omitAuth: true });
  expect(suite.storyReadiness.filter((r) => r.storyId !== source.id)).toEqual(
    [],
  );
  expect(() =>
    projectAcceptanceTests(model, undefined, 'publish/browse#browse'),
  ).toThrow(/unknown story/);
});

it('keeps an overridden payment inside its caller without publishing a second payment template', () => {
  const model = createAcceptanceModel();
  const payment = model.stories.find(({ id }) => id === 'payment')!;
  applyStoryCatalog(model, [
    payment,
    {
      type: 'story',
      id: 'order',
      title: '订购',
      inputs: {},
      scenes: [
        {
          id: 'checkout',
          title: '结账',
          steps: [
            {
              kind: 'reference',
              id: 'pay',
              storyRef: payment.id,
              bindings: {},
              overrides: { steps: { requested: { values: { quantity: 2 } } } },
            },
          ],
        },
      ],
    },
  ]);
  const suite = compile(model);
  const roots = suite.flows.filter((flow) => flow.origin === 'authored');
  expect(roots.map((flow) => flow.id).sort()).toEqual(['order', 'payment']);
  expect(suite.storyReadiness.map((entry) => entry.storyId).sort()).toEqual([
    'order',
    'payment',
  ]);
  const steps = roots.flatMap((flow) => flow.steps);
  expect(
    steps.find((step) => step.ref === 'order/pay#requested'),
  ).toMatchObject({
    inputs: { quantity: 2 },
  });
  expect(steps.find((step) => step.ref === 'payment#requested')).toMatchObject({
    inputs: { quantity: 10 },
  });
});

it('checks the write inside a query prerequisite without publishing another root or replaying the query in its rejection', () => {
  const model = createCatalogModel();
  const lookup = {
    ...inspect,
    inputs: {},
    prerequisites: [{ storyId: 'publish', stepId: 'release' }],
    scenes: [
      {
        id: 'main',
        title: inspect.title,
        steps: [
          {
            ...inspect.scenes[0]!.steps[0]!,
            targetRef: 'publish#release',
          },
        ],
      },
    ],
  };
  model.stories.push(lookup);
  const rule = fixtureRuleOfKind(
    model.rules.find(({ id }) => id === 'has-content'),
    'invariant',
  );
  const example = {
    id: 'early',
    title: '缺少章节就出版',
    storyId: lookup.id,
    atStepId: 'publish#release',
    basedOn: ['publish#new'],
  };
  rule.counterexamples = [example];
  const { flows } = compile(model, lookup.id);
  expect(flows.map(({ origin }) => origin)).toEqual([
    'authored',
    'rule_counterexample',
  ]);
  const [root, branch] = flows;
  expect(root!.steps.at(-1)).toMatchObject({
    provenance: { stepRef: 'lookup' },
    assertions: { '$["status"]': 'published' },
  });
  const writes = root!.steps.filter((step) => step.stepKind === 'domain_write');
  expect(branch!.counterexample).toMatchObject({
    sourceFlowId: lookup.id,
    sourceStepRef: writes.at(-1)!.ref,
  });
  expect(branch!.steps.at(-1)).toMatchObject({
    ifMatchFrom: writes[0]!.ref,
    status: 409,
    assertions: { '$.failedRuleRef': rule.id },
  });
  example.atStepId = 'lookup';
  expect(() => compile(model, lookup.id)).toThrow('require a successful write');
});

it('binds the first of two live roots by scene and checks its observed state', () => {
  const model = createCatalogModel();
  const inspection = structuredClone(inspect);
  model.stories.push(inspection);
  model.stories.push({
    ...story,
    scenes: [
      launch(
        publish,
        { ...publish, id: 'another' },
        {
          ...publish,
          id: 'check',
          storyRef: 'inspect',
          bindings: { book: 'catalog#new' },
        },
      ),
    ],
  });
  const { flows } = compile(model, story.id);
  expect(flows.map((flow) => flow.id)).toEqual([story.id]);
  const actual = flows[0]!.steps.filter((step) => !step.provenance?.purpose);
  const [first, , released, second] = actual;
  expect(first!.generatedId).not.toEqual(second!.generatedId);
  const check = actual.at(-1)!;
  expect(check.dependencies).toContain(released!.ref);
  expect(Object.values(check.parameters)).toEqual(
    Object.keys(released!.captures),
  );
  expect(check.assertions).toMatchObject({ '$["status"]': 'published' });
  inspection.scenes[0]!.steps[0]!.expect = { status: 'revoked' };
  expect(() => projectAcceptanceTests(model, undefined, story.id)).toThrow(
    /lookup.*不一致/,
  );
});

it('cuts an inline counterexample at the authored sibling, excluding later writes', () => {
  const model = createCatalogModel();
  const source = model.stories[0]!;
  source.scenes[0]!.steps.unshift({
    kind: 'narrative',
    id: 'intro',
    text: '先创建书籍，再添加章节。',
  });
  applyStoryCatalog(model, [source]);
  const rule = fixtureRuleOfKind(
    model.rules.find(({ id }) => id === 'has-content'),
    'invariant',
  );
  rule.counterexamples = [
    {
      id: 'early',
      title: '缺少章节',
      storyId: source.id,
      atStepId: 'release#release',
      basedOn: ['new'],
    },
  ];
  const branch = compile(model, source.id).flows.find(
    (flow) => flow.counterexample,
  )!;
  expect(branch.counterexample?.sourceStepRef).toBe('publish/release#release');
  const writes = branch.steps.filter((step) => step.route.method !== 'GET');
  expect(writes.map((step) => step.status)).toEqual([201, 409]);
  expect(writes[1]).toMatchObject({
    ifMatchFrom: 'publish/new#new',
    dependencies: ['publish/new#new'],
    assertions: { '$.failedRuleRef': rule.id },
  });
});

it('rewinds only the selected nested release and uses its own earlier aggregate version', () => {
  const model = createCatalogModel();
  const [template] = model.stories;
  const chapter = {
    type: 'story' as const,
    id: 'edition',
    title: '出版一版',
    inputs: {},
    scenes: [
      {
        id: 'prepare',
        title: '出版',
        steps: [
          {
            kind: 'reference' as const,
            id: 'book',
            storyRef: template!.id,
            bindings: {},
          },
        ],
      },
    ],
  };
  applyStoryCatalog(model, [
    template!,
    chapter,
    {
      ...chapter,
      id: 'series',
      scenes: [
        {
          id: 'editions',
          title: '连续出版',
          steps: ['first', 'second'].map((id) => ({
            kind: 'reference' as const,
            id,
            storyRef: chapter.id,
            bindings: {},
          })),
        },
      ],
    },
  ]);
  const rule = fixtureRuleOfKind(
    model.rules.find(({ id }) => id === 'has-content'),
    'invariant',
  );
  const example = {
    id: 'early',
    title: '第二版缺少章节',
    storyId: 'series',
    atStepId: 'second.book#release',
    basedOn: ['new'],
  };
  rule.counterexamples = [example];
  const project = () => compile(model, example.storyId);
  const suite = project();
  const cases = suite.flows.filter(({ counterexample }) => counterexample);
  expect(
    cases.map(({ counterexample }) => counterexample!.sourceStepRef),
  ).toEqual(['series/second.book#release']);
  const branch = cases[0]!.steps.filter(
    (step) => step.provenance?.purpose !== 'discovery',
  );
  expect(branch.slice(0, -1).map(({ ref }) => ref)).toEqual([
    'series/first.book#new',
    'series/first.book#add',
    'series/first.book#release',
    'series/second.book#new',
  ]);
  expect(branch.at(-1)).toMatchObject({
    status: 409,
    ifMatchFrom: 'series/second.book#new',
    dependencies: ['series/second.book#new'],
    assertions: { '$.failedRuleRef': rule.id },
  });
  expect(Object.values(branch.at(-1)!.parameters)).toEqual(
    Object.keys(branch.at(-2)!.captures),
  );
  expect(suite.flows[0]!.steps.at(-1)!.status).toBe(200);
  example.basedOn = ['first.book#new'];
  expect(project).toThrow('missing prefix dependency');
  example.basedOn = ['add'];
  expect(project).toThrow('runtime accepted the counterexample');
  example.atStepId = 'release';
  expect(project).toThrow('ambiguous step');
});

it('reports missing business fixtures and binds a supplied input to the HTTP path', () => {
  const model = createCatalogModel();
  model.stories.push(structuredClone(inspect));
  model.stories.push({
    ...story,
    inputs: { current: publisher },
    scenes: [
      launch({
        ...publish,
        storyRef: 'inspect',
        bindings: { book: 'input.current' },
      }),
    ],
  });
  const absent = compile(model, story.id);
  expect(absent.incompleteStories[0]?.steps[0]?.ownGaps[0]).toMatchObject({
    kind: 'missing_required_input',
    message: expect.stringContaining('current'),
  });
  const suite = projectAcceptanceTests(model, undefined, story.id, undefined, {
    storyInputs: {
      [story.id]: {
        current: {
          id: 'current-book',
          type: publisher,
          data: { status: 'published' },
        },
      },
    },
  });
  const flow = suite.flows[0]!;
  expect(flow.domainSeeds[0]).toMatchObject({
    aggregate: true,
    values: { id: 'current-book' },
  });
  expect(Object.values(flow.steps[0]!.parameters)).toEqual(
    Object.keys(flow.domainSeeds[0]!.captures),
  );
  validateAcceptancePlan(buildAcceptancePlan(model, suite));
});

it('uses the bound seed and its own strong validator for a rejection before the first write', () => {
  const model = createCatalogModel();
  model.stories.push({
    ...inspect,
    id: 'review',
    scenes: [
      {
        id: 'main',
        title: inspect.title,
        steps: [
          {
            id: 'mark',
            kind: 'operation',
            operation: { action: 'update', mode: 'partial' },
            actorRef: admin,
            activity: '修改出版状态',
            objectRef: publisher,
            targetRef: 'input.book',
            values: { status: 'review' },
          },
        ],
      },
    ],
  });
  model.stories.push({
    ...story,
    inputs: { edition: publisher },
    scenes: [
      launch({
        ...publish,
        storyRef: 'review',
        bindings: { book: 'input.edition' },
      }),
    ],
  });
  const rule = fixtureRuleOfKind(
    model.rules.find(({ id }) => id === 'has-content'),
    'invariant',
  );
  rule.counterexamples = [
    {
      id: 'without-content',
      storyId: story.id,
      atStepId: 'catalog#mark',
      title: '还未添加章节',
      basedOn: ['input.book'],
      inputs: { status: 'published' },
    },
  ];
  const delivery = buildDelivery(model);
  const suite = projectAcceptanceTests(
    model,
    delivery.routes,
    story.id,
    delivery.openapi,
    {
      delivery,
      storyInputs: {
        [story.id]: {
          edition: {
            type: publisher,
            id: 'seed-book',
            data: { status: 'draft' },
            owner: 'primary',
          },
        },
      },
    },
  );
  const branch = suite.flows.find(({ counterexample }) => counterexample)!;
  const [discovery, rejection] = branch.steps;
  expect(discovery).toMatchObject({
    stepKind: 'aggregate_read',
    dependencies: [`${story.id}#input.edition`],
  });
  expect(rejection).toMatchObject({
    status: 409,
    ifMatchFrom: discovery!.ref,
    assertions: { '$.failedRuleRef': rule.id },
  });
  validateAcceptancePlan(buildAcceptancePlan(model, suite));
});

it('locates an absent simulated field after a successful scene without shipping a partial flow', () => {
  const model = createCatalogModel();
  model.stories.push({
    ...inspect,
    id: 'add-chapter',
    inputs: { book: publisher },
    scenes: [
      {
        id: 'main',
        title: inspect.title,
        steps: [
          {
            kind: 'operation',
            operation: { action: 'create' },
            id: 'chapter',
            activity: '添加章节',
            actorRef: admin,
            objectRef: catalogIds.chapter,
            parentRef: 'input.book',
          },
        ],
      },
    ],
  });
  model.stories.push({
    ...story,
    provenance: 'simulation',
    scenes: [
      launch(publish, {
        ...publish,
        id: 'append',
        storyRef: 'add-chapter',
        bindings: { book: 'catalog#new' },
      }),
    ],
  });
  const suite = compile(model);
  expect(suite.flows.some((flow) => flow.id === story.id)).toBe(false);
  const report = suite.incompleteStories.find(
    (item) => item.storyId === story.id,
  )!;
  expect(report).toMatchObject({
    fullyReady: false,
    frontierStepId: 'chapter',
    frontierStepSequence: 4,
  });
  expect(report.steps[3]).toMatchObject({
    stepKey: 'append#chapter',
    status: 'frontier',
    ownGaps: [
      {
        kind: 'missing_required_input',
        message: expect.stringContaining('名称'),
      },
    ],
  });
});

it('keeps a rejected domain mutation out of the subsequently observed state', () => {
  const model = createCatalogModel();
  const issue = model.stories[0]!.scenes[0]!;
  const [create, , update] = issue.steps;
  if (update?.kind !== 'operation') throw Error('Expected a catalog update');
  issue.steps = [
    create!,
    {
      ...update,
      expect: { '$.status': 409, '$.failedRuleRef': 'has-content' },
    },
    {
      kind: 'operation',
      operation: { action: 'read', cardinality: 'one' },
      id: 'verify',
      actorRef: ops,
      activity: '仍未发布',
      scope: 'authorized',
      targetRef: 'new',
      objectRef: publisher,
      expect: { status: 'draft' },
    },
  ];
  model.stories.push({ ...story, scenes: [launch(publish)] });
  const { flows } = compile(model, story.id);
  const refusal = flows[0]!.steps.find((s) => s.status === 409)!;
  expect(refusal.assertions).toMatchObject({
    '$.failedRuleRef': 'has-content',
    '$.code': 'invariant.violated',
  });
  expect(refusal.exampleRef).toBeUndefined();
  expect(flows[0]!.steps.at(-1)!.assertions).toMatchObject({
    '$["status"]': 'draft',
  });
});

it('authorizes against the observed grant, not the expected state or an unrelated result', () => {
  const model = createCatalogModel({
    chapter: [
      {
        operation: 'read',
        scope: 'authorized',
        roleRefs: [admin],
        entitlementTypeRef: publisher,
        condition:
          "entitlement.status == 'published' && target.title == 'Intro'",
      },
    ],
  });
  const { chapter } = catalogIds;
  model.stories.push({
    ...inspect,
    id: 'preview',
    inputs: { article: chapter, right: publisher },
    scenes: [
      {
        id: 'main',
        title: inspect.title,
        steps: [
          {
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            id: 'full',
            actorRef: admin,
            activity: '凭授权阅读',
            targetRef: 'input.article',
            entitlementRef: 'input.right',
            objectRef: chapter,
            scope: 'authorized',
            expect: { title: 'Intro' },
            deniedActorRefs: [ops],
          },
        ],
      },
    ],
  });
  model.stories.push({
    ...story,
    scenes: [
      launch(publish, {
        ...publish,
        storyRef: 'preview',
        id: 'read',
        bindings: {
          article: 'catalog#add',
          right: 'catalog#new',
        },
      }),
    ],
  });
  expect(
    projectAcceptanceTests(model, undefined, story.id).flows[0]?.steps.at(-1)
      ?.status,
  ).toBe(200);
  const delivery = buildDelivery(model);
  const inputs: StoryExecutionInputs = {
    authorizeEntitlement: ({ entitlement, target }) =>
      entitlement.data?.status === 'published' &&
      target.data?.title === 'Intro',
  };
  const review = acceptanceReviewOf(
    model,
    delivery.routes,
    delivery.openapi,
    delivery,
    undefined,
    inputs,
  );
  expect(review.state).toBe('compiled');
  expect(
    review.flows.find(({ id }) => id === story.id)?.steps.at(-1)?.status,
  ).toBe(200);
  const suite = projectAcceptanceTests(
    model,
    delivery.routes,
    story.id,
    delivery.openapi,
    { delivery, includeDerivedNegative: true, ...inputs },
  );
  validateAcceptancePlan(buildAcceptancePlan(model, suite));
  const steps = suite.flows[0]!.steps;
  expect(steps.at(-1)!.entitlementRef).toBe(`${story.id}/catalog#release`);
  expect(steps.at(-1)!.dependencies).toContain(
    steps.find(
      (s) => s.provenance?.stepRef === 'release' && !s.provenance.purpose,
    )!.ref,
  );
  expect(
    suite.flows
      .find((flow) => flow.derivation?.rule === 'auth.forbidden_role')
      ?.steps.at(-1),
  ).toMatchObject({
    actingRoleRef: ops,
    status: 403,
    assertions: { '$.code': 'role.forbidden' },
  });
  model.stories[0]!.scenes[0]!.steps.pop();
  expect(() =>
    projectAcceptanceTests(model, undefined, story.id, undefined, {
      authorizeEntitlement: () => true,
    }),
  ).toThrow(/full.*无权/);
});

it('executes a mixed issuance and query once, in source order, preserving asynchronous result bindings', () => {
  const model = createAcceptanceModel();
  model.stories = model.stories.filter(({ id }) => id === 'payment');
  const payment = model.stories[0]!;
  const request = issueScene(payment).steps[1]!;
  const entity = model.entities.find((e) => e.id === request.objectRef);
  if (entity?.category !== 'evidence') throw new Error('Expected request');
  entity.asyncAcceptance = true;
  const check = {
    kind: 'operation' as const,
    operation: { action: 'read', cardinality: 'one' } as const,
    id: 'check',
    actorRef: request.actorRef,
    activity: '查询支付',
    scope: 'authorized' as const,
    targetRef: request.id,
    objectRef: request.objectRef,
    expect: { quantity: 10 },
  };
  payment.scenes[0]!.steps.splice(2, 0, check);
  const suite = compile(model);
  expect(
    suite.flows
      .filter(({ origin }) => origin === 'authored')
      .map(({ id }) => id),
  ).toEqual([payment.id]);
  expect(suite.storyReadiness).toMatchObject([
    { storyId: payment.id, fullyReady: true, compiledPrefixLength: 3 },
  ]);
  const steps = suite.flows[0]!.steps.filter(
    (step) => !step.provenance?.purpose,
  );
  expect(steps.map((step) => step.provenance!.stepRef)).toEqual([
    'signed',
    'requested',
    'check',
    'confirmed',
  ]);
  expect(steps[2]!.dependencies).toContain(steps[1]!.ref);
  expect(steps[2]!.assertions).toMatchObject({ '$["quantity"]': 10 });
  expect(steps[1]!.asyncPoll?.results[0]?.afterStepRef).toBe(steps[3]!.ref);
  check.expect.quantity = 20;
  expect(() => projectAcceptanceTests(model, undefined, payment.id)).toThrow(
    /check.*不一致/,
  );
});

function boundPayment() {
  const model = createAcceptanceModel();
  const catalog = createCatalogModel();
  model.entities.push(...catalog.entities);
  model.rules.push(...catalog.rules);
  model.relationships.push(...catalog.relationships);
  model.stories = [
    model.stories.find(({ id }) => id === 'payment')!,
    ...catalog.stories,
  ];
  model.manifest.entryContextRefs.push(context);
  const payment = model.stories[0]!;
  payment.inputs = { book: publisher };
  const signed = issueScene(payment).steps[0]!;
  signed.uses = { book: 'input.book' };
  catalog.stories[0]!.scenes[0]!.steps.length = 1;
  const charge = {
    ...publish,
    storyRef: payment.id,
    id: 'charge',
    bindings: { book: 'catalog#new' },
  };
  return { model, payment, charge };
}

it('runs a bound guard at the selected agreement, not at a later paid state', () => {
  const { model, payment, charge } = boundPayment();
  const { steps } = issueScene(payment);
  const [signed, request, receipt] = steps;
  if (!request) throw Error('Expected request');
  steps.push({
    ...request,
    id: 'next-order',
    sequence: 4,
    values: { ...request.values, id: 'request-002', quantity: 20 },
    basedOn: [receipt!.id],
  });
  const example = {
    id: 'unpaid',
    title: '未付款就追加订购',
    storyId: payment.id,
    atStepId: 'next-order',
    basedOn: [signed!.id],
  };
  model.rules.push({
    type: 'rule',
    id: 'rule.previous-payment',
    kind: 'precondition',
    label: '前一笔付款',
    description: '超过十件需要前一笔付款凭证',
    contextRef: payment.contextRef!,
    trigger: { event: 'before_emit', subjectRef: request.objectRef },
    bindings: {
      request: { ref: request.objectRef },
      receipts: { ref: receipt!.objectRef, cardinality: 'many' },
    },
    expression: 'request.quantity <= 10 || size(receipts) > 0',
    resultType: 'bool',
    counterexamples: [example],
  });
  model.stories.push({ ...story, scenes: [launch(publish, charge)] });
  const rejected = compile(model, story.id).flows.find(
    (flow) => flow.counterexample?.counterexampleId === 'unpaid',
  );
  expect(rejected?.counterexample).toMatchObject({
    sourceFlowId: story.id,
    sourceStepRef: `${story.id}/charge#next-order`,
  });
  expect(rejected?.steps.map((step) => step.ref)).toEqual([
    `${story.id}/catalog#new-discover`,
    `${story.id}/catalog#new`,
    `${story.id}/charge#signed`,
    `${rejected!.id}#reject`,
  ]);
  expect(rejected?.steps.at(-1)).toMatchObject({
    status: 409,
    basedOn: [`${story.id}/charge#signed`],
    assertions: { '$.failedRuleRef': 'rule.previous-payment' },
  });
  example.basedOn = [receipt!.id];
  expect(() => compile(model, story.id)).toThrow(
    'runtime accepted the counterexample',
  );
});

it('shares the issued evidence and the exact aggregate across system boundaries', () => {
  const { model, payment, charge } = boundPayment();
  const confirmation = issueScene(payment).steps[2]!;
  model.stories.push({
    ...inspect,
    id: 'verify-payment',
    inputs: { book: publisher, receipt: confirmation.objectRef },
    scenes: [
      {
        id: 'main',
        title: inspect.title,
        steps: [
          {
            kind: 'operation',
            operation: { action: 'update', mode: 'partial' },
            id: 'verify',
            objectRef: publisher,
            actorRef: admin,
            targetRef: 'input.book',
            uses: { payment: 'input.receipt' },
            activity: '收款后标记',
            values: { status: 'paid' },
          },
        ],
      },
    ],
  });
  model.stories.push({
    ...story,
    scenes: [
      launch(publish, charge, {
        ...publish,
        storyRef: 'verify-payment',
        id: 'paid',
        bindings: { book: 'catalog#new', receipt: 'charge#confirmed' },
      }),
    ],
  });
  const { flows } = compile(model, story.id);
  const steps = flows[0]!.steps.filter((item) => !item.provenance?.purpose);
  expect(steps[1]!.factBindings).toEqual({ book: steps[0]!.ref });
  expect(steps[1]!.inputs).not.toHaveProperty('book');
  expect(steps.at(-1)!.factBindings).toEqual({ payment: steps[3]!.ref });
  expect(steps.at(-1)!.assertions).toMatchObject({ '$["status"]': 'paid' });
  // Insert a newer write to the same instance after the receipt. A trial at
  // the receipt must use the old aggregate, but still see the actual payment.
  model.stories.push({
    ...inspect,
    id: 'audit',
    scenes: [
      {
        id: 'main',
        title: inspect.title,
        steps: [
          {
            kind: 'operation',
            operation: { action: 'update', mode: 'partial' },
            id: 'check',
            objectRef: publisher,
            actorRef: admin,
            targetRef: 'input.book',
            activity: '核对订单',
            values: { status: 'audited' },
          },
        ],
      },
    ],
  });
  const order = model.stories.find(({ id }) => id === story.id)!;
  order.scenes[0]!.steps.splice(2, 0, {
    ...publish,
    storyRef: 'audit',
    id: 'audit',
    bindings: { book: 'catalog#new' },
  });
  const example = {
    id: 'cannot-undo-payment',
    title: '已有收款凭证时不能否认付款',
    storyId: 'verify-payment',
    atStepId: 'verify',
    basedOn: ['input.receipt'],
    inputs: { status: 'denied' },
  };
  model.rules.push({
    type: 'rule',
    id: 'payment-recorded',
    kind: 'precondition',
    label: '核对收款凭证',
    description: '已有收款凭证时不能否认付款',
    contextRef: context,
    trigger: { event: 'before_write', subjectRef: publisher },
    bindings: { payment: { ref: confirmation.objectRef } },
    expression:
      "next.status != 'denied' || payment == null || previous.status != 'draft'",
    resultType: 'bool',
    counterexamples: [example],
  });
  const branch = compile(model, story.id).flows.find(
    (flow) => flow.counterexample,
  )!;
  expect(branch.counterexample?.sourceStepRef).toBe(`${story.id}/paid#verify`);
  expect(
    branch.steps.some(({ ref }) => ref === `${story.id}/audit#check`),
  ).toBe(false);
  expect(branch.steps.at(-1)).toMatchObject({
    status: 409,
    inputs: { status: 'denied' },
    factBindings: { payment: steps[3]!.ref },
    ifMatchFrom: steps[0]!.ref,
    assertions: { '$.failedRuleRef': 'payment-recorded' },
  });
  example.basedOn = ['audit#check'];
  expect(() => compile(model, story.id)).toThrow(
    'runtime accepted the counterexample',
  );
  example.basedOn = ['input.book'];
  expect(() => compile(model, story.id)).toThrow('missing prefix dependency');
  example.basedOn = ['input.receipt'];
  const full = compile(model);
  expect(full.incompleteStories).toEqual([]);
  expect(
    full.flows
      .filter((flow) => flow.origin === 'authored')
      .map((flow) => flow.id),
  ).toContain(story.id);
});
