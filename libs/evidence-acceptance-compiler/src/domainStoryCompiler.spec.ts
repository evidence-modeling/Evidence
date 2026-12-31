import { expect, it } from 'vitest';
import {
  applyStoryCatalog,
  authoredStories,
  storyExecutionIndex,
} from '@evidence/model-core';
import {
  catalogIds,
  createCatalogModel,
  fixtureRuleOfKind,
} from '@evidence/model-core/testing';
import { buildDelivery } from '@evidence/api';
import { workspaceConfigSchema } from '@evidence/delivery-contracts';
import { projectAcceptanceTests } from './projectSuite.js';
import {
  buildAcceptancePlan,
  validateAcceptancePlan,
} from './acceptancePlan.js';
import {
  compileDomainStory,
  prependDomainStories,
} from './domainStoryCompiler.js';
it('binds a standalone collection to its sole GET, without a body, detail schema or aggregate validator', () => {
  const model = createCatalogModel();
  const story = model.stories[0]!;
  const scene = story.scenes[0]!;
  scene.steps = [
    {
      id: 'browse',
      kind: 'operation',
      operation: { action: 'read', cardinality: 'many' },
      activity: 'browse',
      objectRef: catalogIds.publisher,
      actorRef: catalogIds.ops,
      scope: 'public',
      queryParams: { status: 'a & b', limit: 5 },
      expect: { count: 0 },
    },
  ];
  const { routes, openapi } = buildDelivery(model);
  expect(
    routes.map(({ method, responseShape }) => [method, responseShape]),
  ).toEqual([['GET', 'collection']]);
  const suite = projectAcceptanceTests(model, routes, undefined, openapi);
  const plan = validateAcceptancePlan(buildAcceptancePlan(model, suite));
  const [browse] = plan.data.flows.find(({ id }) => id === story.id)!.steps;
  expect(browse).toMatchObject({
    route: { method: 'GET' },
    inputs: {},
    navigation: {
      kind: 'entry',
      path: `${routes[0]!.path}?status=a+%26+b&limit=5`,
    },
    assertions: { '$.total': 0 },
    captures: {},
  });
  expect(browse!.stepKind).toBeUndefined();
  expect(browse!.responseSchemaRef).toBeUndefined();
});

it('keeps the last strong version across a list, rejected writes and a denied detail', () => {
  const model = createCatalogModel();
  const { chapter, ops, admin } = catalogIds;
  const story = model.stories[0]!;
  const scene = story.scenes[0]!;
  const [create, add, publish] = scene.steps;
  if (!add || !('values' in add)) throw Error('Missing chapter');
  if (publish?.kind !== 'operation') throw Error('Missing publication');
  scene.steps = [
    create!,
    {
      ...publish!,
      id: 'too-soon',
      expect: { '$.status': 409, '$.failedRuleRef': 'has-content' },
    },
    {
      ...add!,
      id: 'bad',
      values: {},
      expect: { '$.status': 422, '$.code': 'input.invalid' },
    },
    {
      ...add!,
      id: 'unauthorized',
      actorRef: ops,
      expect: { '$.status': 403 },
    },
    add!,
    {
      id: 'check',
      kind: 'operation',
      operation: { action: 'read', cardinality: 'one' },
      activity: 'check',
      objectRef: chapter,
      actorRef: admin,
      scope: 'authorized',
      targetRef: 'publish#add',
      expect: { title: 'Intro' },
    },
    {
      id: 'list',
      kind: 'operation',
      operation: { action: 'read', cardinality: 'many' },
      activity: 'list',
      objectRef: chapter,
      actorRef: admin,
      scope: 'authorized',
      parentRef: 'new',
      queryParams: { title: 'Intro' },
      deniedActorRefs: [ops],
      expect: { count: 1, '$.items[0].id': 'thing.chapter-2' },
    },
    {
      id: 'denied',
      kind: 'operation',
      operation: { action: 'read', cardinality: 'one' },
      activity: 'denied',
      objectRef: chapter,
      actorRef: ops,
      scope: 'authorized',
      targetRef: 'check',
      expect: { '$.status': 403 },
    },
    publish!,
  ];
  const { routes, openapi } = buildDelivery(model);
  const compile = () =>
    compileDomainStory(
      model,
      storyExecutionIndex(model).domainStories[0]!,
      routes,
      (key) => key,
    );
  const { steps } = compile().flow;
  for (const index of [1, 2, 3, 7]) {
    const rejected = steps[index]!;
    expect(rejected).toMatchObject({ captures: {}, requiredLinkRels: [] });
    expect(rejected.generatedId).toBeUndefined();
    expect(rejected.responseSchemaRef).toBeUndefined();
    expect(rejected.assertions['$.status']).toEqual(rejected.status);
  }
  expect(steps[4]!.ifMatchFrom).toBe('publish#new');
  expect(steps[5]!.dependencies).toEqual(['publish#add']);
  expect(steps[6]!.assertions).toEqual({
    '$.total': 1,
    [`$._embedded[${JSON.stringify(steps[6]!.route.collectionRel)}][0]["id"]`]:
      steps[4]!.generatedId,
  });
  // A normal chapter read must not replace the last owner write validator.
  expect(steps[8]!.ifMatchFrom).toBe('publish#add');
  const suite = projectAcceptanceTests(model, routes, undefined, openapi);
  const { flows: negatives } = validateAcceptancePlan(
    buildAcceptancePlan(model, suite),
  ).data;
  expect(
    negatives
      .find((flow) => flow.derivation?.sourceStepRef === 'publish#list')
      ?.steps.at(-1),
  ).toMatchObject({
    actingRoleRef: ops,
    status: 403,
    assertions: { '$.code': 'role.forbidden' },
  });
  expect(
    negatives
      .find((flow) => flow.derivation?.sourceStepRef === 'publish#release')
      ?.steps.at(-1)?.status,
  ).toBeGreaterThanOrEqual(400);
  const bad = scene.steps[2]!;
  if (!('values' in bad)) throw Error('Missing rejected chapter');
  bad.values = { title: 'now valid' };
  expect(compile).toThrow('runtime accepted the operation, expected 422');
});

it('reuses an authenticated explicit detail for a matching write and keeps caller-bound instance IDs', () => {
  const model = createCatalogModel();
  const { publisher, chapter, admin } = catalogIds;
  const story = model.stories[0]!;
  const scene = story.scenes[0]!;
  model.entities
    .find((entity) => entity.id === chapter)!
    .attributes!.push({
      name: 'publisher_id',
      label: 'Publisher ID',
      meaning: 'Publisher identity',
      valueType: 'id',
      required: true,
    });
  const addSource = scene.steps[1]!;
  if (!('values' in addSource)) throw Error('Missing chapter');
  addSource.uses = { publisher_id: 'new' };
  scene.steps.splice(2, 0, {
    id: 'inspect',
    kind: 'operation',
    operation: { action: 'read', cardinality: 'one' },
    activity: 'inspect',
    objectRef: publisher,
    actorRef: admin,
    scope: 'authorized',
    targetRef: 'new',
  });
  const { routes, openapi } = buildDelivery(model);
  const suite = projectAcceptanceTests(model, routes, undefined, openapi);
  const { steps } = suite.flows.find((flow) => flow.id === story.id)!;
  const create = steps.find(({ ref }) => ref === 'publish#new')!;
  const add = steps.find(({ ref }) => ref === 'publish#add')!;
  expect(add.inputs.publisher_id).toBe(create.generatedId);
  expect(add.factBindings).toEqual({ publisher_id: 'publish#new' });
  expect(steps.at(-1)).toMatchObject({
    ifMatchFrom: 'publish#inspect',
    navigation: { kind: 'follow-hal', fromStepRef: 'publish#inspect' },
  });
  const plan = validateAcceptancePlan(buildAcceptancePlan(model, suite));
  expect(
    plan.data.flows.find(({ id }) => id === story.id)?.steps.at(-1)?.navigation,
  ).toMatchObject({ rel: 'ev:update-publisher' });
});

it('does not use an anonymous detail or its validator for a protected write', () => {
  const model = createCatalogModel({
    publisher: [{ operation: 'read', scope: 'public' }],
  });
  const story = model.stories[0]!;
  const scene = story.scenes[0]!;
  scene.steps.splice(2, 0, {
    id: 'preview',
    kind: 'operation',
    operation: { action: 'read', cardinality: 'one' },
    activity: 'preview',
    objectRef: catalogIds.publisher,
    actorRef: catalogIds.ops,
    scope: 'public',
    targetRef: 'new',
  });
  const { routes, openapi } = buildDelivery(model);
  const suite = projectAcceptanceTests(model, routes, undefined, openapi);
  const plan = validateAcceptancePlan(buildAcceptancePlan(model, suite));
  const { steps } = plan.data.flows.find(({ id }) => id === story.id)!;
  const preview = steps.find(
    ({ occurrenceId }) => occurrenceId === 'publish#preview',
  )!;
  expect(preview.omitAuth).toBe(true);
  expect(preview.stepKind).toBeUndefined();
  expect(steps.at(-2)).toMatchObject({
    occurrenceId: 'publish#release-discover',
    actingRoleRef: catalogIds.admin,
    stepKind: 'aggregate_read',
  });
  expect(steps.at(-1)?.ifMatchFrom).toBe('publish#release-discover');
});

it('captures ancestor identities, uses the latest root version and covers domain defenses', () => {
  const model = createCatalogModel();
  const { routes, openapi } = buildDelivery(model);
  const suite = projectAcceptanceTests(model, routes, undefined, openapi);
  const [create, add, publish] = suite.flows[0]!.steps.filter(
    (s) => s.stepKind === 'domain_write',
  );
  expect(publish!.navigation).toMatchObject({
    kind: 'follow-hal',
    rel: 'ev:update-publisher',
  });
  expect(Object.values(add!.parameters)).toEqual(Object.keys(create!.captures));
  expect(publish!.ifMatchFrom).toBe('publish#release-discover');
  expect(suite.networkCoverage.domainWrite).toMatchObject({
    covered: 3,
    total: 3,
  });
  expect(
    new Set(suite.flows.flatMap((flow) => flow.derivation?.rule ?? [])),
  ).toEqual(
    new Set([
      'auth.forbidden_role',
      'auth.foreign_instance',
      'auth.unauthenticated',
      'domain.before_write',
      'domain.on_write',
      'request.preconditionFailed',
      'input.forbidden_field',
    ]),
  );
});

it.each([
  [403, 'role.forbidden'],
  [404, 'resource.missing'],
] as const)('derives domain ownership probes for %i %s', (status, code) => {
  const model = createCatalogModel();
  const { routes, openapi } = buildDelivery(model);
  const {
    delivery: { auth },
    acceptance,
  } = workspaceConfigSchema.parse({
    acceptance: { ownership: { mode: 'strict', rejectionStatus: status } },
  });
  const { flows } = projectAcceptanceTests(model, routes, undefined, openapi, {
    execution: { auth, acceptance },
  });
  const foreign = flows.filter(
    ({ derivation }) => derivation?.rule === 'auth.foreign_instance',
  );
  expect(foreign.length).toBeGreaterThan(0);
  for (const flow of foreign) {
    expect(flow.steps.at(-1)).toMatchObject({
      actorSlot: 'foreign',
      status,
      assertions: {
        '$.status': status,
        '$.code': code,
        '$.type': `https://evidence.local/problems/${code}`,
      },
    });
    const rejection = flow.steps.at(-1)!;
    expect(rejection.navigation.kind).toBe('entry');
    expect(
      flow.steps.find(({ ref }) => ref === rejection.ifMatchFrom),
    ).toMatchObject({ stepKind: 'domain_write', status: 201 });
  }
});

it.each([0, 1, 4])(
  'retains the first rejected prefix with %i unrelated roots',
  (count) => {
    const model = createCatalogModel();
    const scene = model.stories[0]!.scenes[0]!;
    const [create, add, publish] = scene.steps;
    scene.steps = [
      ...Array.from({ length: count }, (_, i) => ({
        ...create!,
        id: `other-${i}`,
      })),
      create!,
      {
        id: 'inspect',
        kind: 'operation',
        operation: { action: 'read', cardinality: 'one' },
        activity: 'inspect',
        objectRef: catalogIds.publisher,
        actorRef: catalogIds.ops,
        scope: 'authorized',
        targetRef: 'new',
      },
      add!,
      publish!,
    ];
    const { routes, openapi } = buildDelivery(model);
    const { flows } = projectAcceptanceTests(model, routes, undefined, openapi);
    const guard = flows.find(
      ({ derivation }) => derivation?.rule === 'domain.before_write',
    );
    expect(
      guard?.steps.filter((s) => !s.ref.endsWith('-discover')),
    ).toHaveLength(scene.steps.length + 1);
    expect(guard?.steps.at(-1)).toMatchObject({
      ifMatchFrom: 'publish#release',
      assertions: { '$.status': 409, '$.failedRuleRef': 'editable' },
    });
    const invariant = flows.find(
      ({ derivation }) => derivation?.rule === 'domain.on_write',
    );
    expect(
      invariant?.steps.filter((s) => !s.ref.endsWith('-discover')),
    ).toHaveLength(count + 2);
    expect(invariant?.steps.at(-1)).toMatchObject({
      ifMatchFrom: 'publish#new',
      dependencies: ['publish#new'],
      assertions: {
        '$.status': 409,
        '$.code': 'invariant.violated',
        '$.type': 'https://evidence.local/problems/invariant.violated',
        '$.failedRuleRef': 'has-content',
      },
    });
  },
);

it('replays each declared domain counterexample even without automatic probes', () => {
  const model = createCatalogModel();
  const example = {
    id: 'empty',
    title: '拒绝空白出版',
    storyId: 'publish',
    atStepId: 'new',
    inputs: { status: 'published' },
    expect: { '$.title': 'Conflict' },
  };
  const rule = fixtureRuleOfKind(
    model.rules.find(({ id }) => id === 'has-content'),
    'invariant',
  );
  rule.counterexamples = [
    example,
    { ...example, id: 'early', atStepId: 'release', basedOn: ['new'] },
  ];
  const project = () => projectAcceptanceTests(model, undefined, 'publish');
  const cases = project().flows.filter(
    (flow) => flow.origin === 'rule_counterexample',
  );
  expect(
    cases.map(({ counterexample }) => counterexample?.counterexampleId),
  ).toEqual(['empty', 'early']);
  for (const flow of cases)
    expect(flow.steps.at(-1)).toMatchObject({
      status: 409,
      assertions: {
        '$.status': 409,
        '$.code': 'invariant.violated',
        '$.type': 'https://evidence.local/problems/invariant.violated',
        '$.failedRuleRef': rule.id,
        '$.title': 'Conflict',
      },
    });
  expect(cases[1]!.steps.at(-1)?.ifMatchFrom).toBe('publish#new');
  example.expect['$.title'] = 'Other';
  expect(project).toThrow(
    "runtime response disagrees with assertion '$.title'",
  );
  example.expect['$.title'] = 'Conflict';
  model.rules.unshift({ ...rule, id: 'other', counterexamples: [] });
  expect(project).toThrow(
    'runtime returned 409 invariant.violated (other), expected 409 invariant.violated (has-content)',
  );
  model.rules.shift();
  example.inputs.status = 'draft';
  expect(project).toThrow('runtime accepted the counterexample');
});

it('runs a resource counterexample only in its selected scene and verifies the real rejection', () => {
  const model = createCatalogModel();
  const [publish] = authoredStories(model);
  applyStoryCatalog(model, [
    publish!,
    {
      type: 'story',
      id: 'release-order',
      title: '发行',
      inputs: {},
      scenes: [
        {
          id: 'launch',
          title: '出版',
          steps: [
            {
              kind: 'reference',
              id: 'book',
              storyRef: publish!.id,
              bindings: {},
            },
          ],
        },
      ],
    },
  ]);
  const rule = fixtureRuleOfKind(
    model.rules.find(({ id }) => id === 'has-content'),
    'invariant',
  );
  rule.counterexamples = [
    {
      id: 'empty',
      title: '拒绝空白出版',
      storyId: 'release-order',
      atStepId: 'book#new',
      inputs: { status: 'published' },
    },
  ];
  const observed: string[] = [];
  const cases = projectAcceptanceTests(model, undefined, undefined, undefined, {
    observeRules(story, ref, outcomes) {
      for (const outcome of outcomes)
        if (outcome.ruleRef === rule.id && outcome.value === true)
          observed.push(`${story}/${ref}`);
    },
  }).flows.filter((flow) => flow.counterexample);
  expect(observed).toEqual(
    expect.arrayContaining([
      'publish/publish#new',
      'release-order/release-order/book#new',
    ]),
  );
  expect(cases).toMatchObject([
    {
      parentFlowId: 'release-order',
      counterexample: {
        ruleRef: rule.id,
        sourceFlowId: 'release-order',
        sourceStepRef: 'release-order/book#new',
      },
    },
  ]);
  expect(cases[0]!.steps.at(-1)).toMatchObject({
    status: 409,
    inputs: { status: 'published' },
    assertions: { '$.failedRuleRef': rule.id },
  });
  const { routes, openapi } = buildDelivery(model);
  const suite = projectAcceptanceTests(model, routes, undefined, openapi);
  validateAcceptancePlan(buildAcceptancePlan(model, suite));
  rule.counterexamples[0]!.inputs = { status: 'draft' };
  expect(() => projectAcceptanceTests(model)).toThrow(
    'runtime accepted the counterexample',
  );
});

it('projects computed aggregate examples and checks independent assertions against them', () => {
  const model = createCatalogModel();
  const { chapter, context, publisher } = catalogIds;
  const entity = model.entities.find(({ id }) => id === chapter)!;
  entity.attributes!.push({
    name: 'summary',
    label: 'Summary',
    meaning: 'Chapter heading qualified by publisher status',
    valueType: 'map',
    required: true,
    derivedByRuleRef: 'rule.summary',
  });
  model.rules.push({
    type: 'rule',
    id: 'rule.summary',
    contextRef: context,
    kind: 'derivation',
    label: 'Summary',
    description: 'Derive a structured heading from the written branch.',
    resultType: 'map',
    target: { entityRef: chapter, attribute: 'summary' },
    bindings: { publisher: { ref: publisher }, chapter: { ref: chapter } },
    expression: '{"heading": publisher.status + ":" + chapter.title}',
  });
  const add = model.stories[0]!.scenes[0]!.steps[1]!;
  if (!('values' in add) || !add.values) throw Error('Missing chapter');
  const { routes, openapi } = buildDelivery(model);
  const compile = () =>
    compileDomainStory(
      model,
      storyExecutionIndex(model).domainStories[0]!,
      routes,
      () => undefined,
    );
  const route = routes.find(
    ({ entityRef, purpose }) => entityRef === chapter && purpose === 'create',
  );
  expect(route?.fields.map(({ name }) => name)).toEqual(['title']);
  expect(route?.derived.map(({ name }) => name)).toEqual(['summary']);
  expect(route?.examples[0]).toMatchObject({
    inputs: { title: 'Intro' },
    value: { summary: { heading: 'draft:Intro' } },
  });
  expect(compile().flow.steps[1]?.assertions['$["summary"]']).toEqual({
    heading: 'draft:Intro',
  });
  const suite = projectAcceptanceTests(model, routes, undefined, openapi);
  expect(
    suite.flows
      .find(({ derivation }) => derivation?.distinguishingKey === 'summary')
      ?.steps.at(-1),
  ).toMatchObject({
    inputs: { title: 'Intro', summary: 'forbidden' },
    assertions: { '$.code': 'input.forbiddenField' },
  });
  for (const path of ['$.summary', '$["summary"]', "$['summary']"]) {
    add.expect = { [path]: { heading: 'draft:Intro' } };
    expect(compile().flow.steps[1]?.assertions['$["summary"]']).toEqual({
      heading: 'draft:Intro',
    });
    add.expect = { [path]: { heading: 'published:Intro' } };
    expect(compile).toThrow(
      `runtime response disagrees with assertion '${path}'`,
    );
  }
  add.expect = { '$.summary.heading': 'published:Intro' };
  expect(compile).toThrow(
    "runtime response disagrees with assertion '$.summary.heading'",
  );
  delete add.expect;
  add.values.summary = { heading: 'draft:Intro' };
  expect(compile).toThrow('publish#add: 422 input.forbiddenField summary');
});

it('requires an authored clock for time-dependent writes, including rehearsal', () => {
  const model = createCatalogModel();
  const { chapter, context } = catalogIds;
  model.entities
    .find(({ id }) => id === chapter)!
    .attributes!.push({
      name: 'computed_at',
      label: 'Computed at',
      meaning: 'Clock when written',
      required: true,
      valueType: 'timestamp',
      derivedByRuleRef: 'rule.computed-at',
    });
  model.rules.push({
    type: 'rule',
    id: 'rule.computed-at',
    contextRef: context,
    kind: 'derivation',
    label: 'Computed at',
    description: 'Preserve the time of the modeled write.',
    resultType: 'timestamp',
    target: { entityRef: chapter, attribute: 'computed_at' },
    bindings: { now: { type: 'timestamp' } },
    expression: 'now',
  });
  const add = model.stories[0]!.scenes[0]!.steps[1]!;
  if (!('values' in add) || !add.values) throw Error('Missing chapter');
  const asOf = '2026-12-25T09:00:00Z';
  add.asOf = asOf;
  const { routes } = buildDelivery(model);
  const compile = () =>
    compileDomainStory(
      model,
      storyExecutionIndex(model).domainStories[0]!,
      routes,
      () => undefined,
    );
  expect(compile().flow.steps[1]).toMatchObject({
    asOf,
    assertions: { '$["computed_at"]': asOf },
  });
  delete add.asOf;
  expect(compile).toThrow(/publish#add: 422 derivation.failed.*explicit asOf/u);
});

it('sets immutable caller fields on create and probes their rejection on replacement', () => {
  const model = createCatalogModel();
  const { chapter, admin } = catalogIds;
  const entity = model.entities.find(({ id }) => id === chapter)!;
  entity.attributes!.push({
    name: 'chapter_code',
    label: '章节代码',
    meaning: '登记时确定的章节代码',
    valueType: 'string',
    required: true,
    immutable: true,
  });
  const scene = model.stories[0]!.scenes[0]!;
  const add = scene.steps[1]!;
  if (!('values' in add) || !add.values) throw Error('Missing chapter');
  add.values.chapter_code = 'intro';
  scene.steps.push({
    id: 'replace',
    kind: 'operation',
    activity: 'replace',
    operation: { action: 'update', mode: 'full' },
    objectRef: chapter,
    targetRef: 'add',
    actorRef: admin,
    values: { title: 'Revised intro' },
  });

  const { routes, openapi } = buildDelivery(model);
  const { flows } = projectAcceptanceTests(model, routes, undefined, openapi);
  const replacement = flows[0]!.steps.at(-1)!;
  expect(replacement.route.fields.map(({ name }) => name)).toEqual(['title']);
  expect(replacement.assertions['$["chapter_code"]']).toBe('intro');
  expect(
    flows
      .find(
        ({ derivation }) => derivation?.distinguishingKey === 'chapter_code',
      )
      ?.steps.at(-1),
  ).toMatchObject({
    inputs: { title: 'Revised intro', chapter_code: 'forbidden' },
    assertions: {
      '$.code': 'input.forbiddenField',
      '$.type': 'https://evidence.local/problems/input.forbiddenField',
    },
  });
});

it('recalculates ID-dependent values across independent prerequisites sharing one HTTP session', () => {
  const model = createCatalogModel();
  const { publisher, context } = catalogIds;
  model.entities
    .find(({ id }) => id === publisher)!
    .attributes!.push({
      name: 'code',
      label: 'Code',
      meaning: 'Publisher code',
      required: true,
      valueType: 'string',
      derivedByRuleRef: 'rule.publisher-code',
    });
  model.rules.push({
    type: 'rule',
    id: 'rule.publisher-code',
    kind: 'derivation',
    contextRef: context,
    label: 'Code',
    description: 'Code based on generated ID.',
    resultType: 'string',
    target: { entityRef: publisher, attribute: 'code' },
    bindings: { publisher: { ref: publisher } },
    expression: '"pub:" + publisher.id',
  });
  const { routes } = buildDelivery(model);
  const story = storyExecutionIndex(model).domainStories[0]!;
  const prerequisites = ['first', 'second'].map((id) =>
    compileDomainStory(model, { ...story, id }, routes, () => undefined),
  );
  const flow: (typeof prerequisites)[number]['flow'] = {
    ...prerequisites[0]!.flow,
    id: 'combined',
    steps: [],
  };
  prependDomainStories(model, flow, prerequisites, new Map());
  const [first, second] = flow.steps.filter(
    ({ route, generatedId }) => route.entityRef === publisher && generatedId,
  );
  expect(first!.generatedId).not.toEqual(second!.generatedId);
  for (const created of [first!, second!]) {
    const id = created.generatedId;
    expect(created.assertions).toMatchObject({
      '$["id"]': id,
      '$["code"]': `pub:${id}`,
    });
    const update = flow.steps.find(
      (step) =>
        step.ifMatchFrom &&
        step.ref === created.ref.replace('#new', '#release'),
    );
    expect(update!.assertions['$["code"]']).toBe(`pub:${id}`);
  }
});

it.each(['root', 'chapter', 'unrelated'] as const)(
  'only binds journey fixtures to live instances after deleting the %s',
  (deleted) => {
    const { publisher, chapter, context, admin } = catalogIds;
    const model = createCatalogModel();
    model.entities
      .find(({ id }) => id === chapter)!
      .attributes!.push({
        name: 'chapter_code',
        label: 'Chapter code',
        meaning: 'Code tied to the generated identity',
        required: true,
        valueType: 'string',
        derivedByRuleRef: 'rule.chapter-code',
      });
    model.rules.push({
      type: 'rule',
      id: 'rule.chapter-code',
      contextRef: context,
      kind: 'derivation',
      label: 'Chapter code',
      description: 'Derive the chapter code from its identity.',
      resultType: 'string',
      target: { entityRef: chapter, attribute: 'chapter_code' },
      bindings: { chapter: { ref: chapter } },
      expression: '"book:" + chapter.id',
    });
    const scene = model.stories[0]!.scenes[0]!;
    const [create, add] = scene.steps;
    if (create?.kind !== 'operation') throw Error('Missing publisher');
    scene.steps = [
      create!,
      add!,
      {
        id: 'inspect',
        kind: 'operation',
        operation: { action: 'read', cardinality: 'one' },
        activity: 'inspect',
        objectRef: chapter,
        actorRef: admin,
        scope: 'authorized',
        targetRef: 'add',
      },
      { ...create!, id: 'other' },
      {
        id: 'remove',
        kind: 'operation',
        activity: 'remove',
        operation: { action: 'delete' },
        objectRef: deleted === 'chapter' ? chapter : publisher,
        targetRef: { root: 'new', chapter: 'add', unrelated: 'other' }[deleted],
        actorRef: deleted === 'unrelated' ? create.actorRef : admin,
      },
    ];
    const { routes } = buildDelivery(model);
    const prerequisite = compileDomainStory(
      model,
      storyExecutionIndex(model).domainStories[0]!,
      routes,
      () => undefined,
    );
    const path = '/publishers/publisher-fixture/chapters/chapter-fixture';
    const seed = {
      ref: 'journey#chapter',
      entityRef: chapter,
      path,
      dependsOn: [],
      values: { id: 'chapter-fixture', title: 'Intro' },
      captures: {},
    };
    const read = {
      ...structuredClone(prerequisite.flow.steps[2]!),
      stepKind: 'domain_read' as const,
      ref: seed.ref,
      parameters: {},
      dependencies: [],
      navigation: { kind: 'entry' as const, path },
    };
    const flow = {
      ...prerequisite.flow,
      id: 'journey',
      steps: [read],
      domainSeeds: [seed],
    };
    prependDomainStories(model, flow, [prerequisite], new Map());
    if (deleted === 'unrelated') {
      expect(read.navigation.path).toBe(read.route.path);
      expect(read.dependencies).toEqual(['publish#add']);
      expect(flow.steps[1]).toMatchObject({
        generatedId: 'chapter-fixture',
        assertions: { '$["chapter_code"]': 'book:chapter-fixture' },
      });
      expect(flow.steps[2]?.assertions['$["chapter_code"]']).toBe(
        'book:chapter-fixture',
      );
    } else {
      expect(read.navigation.path).toBe(path);
      expect(read.dependencies).toEqual([]);
    }
  },
);
