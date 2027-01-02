import {
  resourcePrograms,
  type ResourceOperation,
  type QueryProgram,
  type QueryOperation,
} from '@evidence/model-core';
import {
  catalogIds,
  createCatalogModel,
  evidenceScene,
} from '@evidence/model-core/testing';
import { expect, it } from 'vitest';
import { createAcceptanceModel } from '../testing/acceptance.js';
import { bindDomainOperation, bindQueryPrograms } from './queryBinding.js';
import { findCanonicalDetailRoute } from './routeHelpers.js';
import { buildDeliveryRoutes } from './routes.js';

function paymentReads() {
  const model = createAcceptanceModel();
  const payment = model.stories.find(({ id }) => id === 'payment')!;
  const [signed, requested] = evidenceScene(payment).steps;
  const routes = buildDeliveryRoutes(model);
  const detail = findCanonicalDetailRoute(routes, signed!.objectRef)!;
  const ledger = routes.find(
    ({ id }) => id === `route.ledger.${requested!.objectRef}`,
  )!;
  const first: QueryOperation = {
    id: 'agreement',
    sequence: 1,
    actorRef: detail.allowedPartyRoleRefs[0] ?? signed!.actorRef,
    operation: 'read',
    readKind: 'canonical_detail',
    objectRef: detail.entityRef,
  };
  const second: QueryOperation = {
    id: 'payments',
    sequence: 2,
    actorRef: ledger.allowedPartyRoleRefs[0] ?? requested!.actorRef,
    operation: 'list',
    readKind: 'contextual_collection',
    objectRef: ledger.entityRef,
    parentRef: first.id,
  };
  const story: QueryProgram = {
    id: 'read.payment',
    title: '查阅付款',
    origin: 'authored',
    primaryContextRef: ledger.contextRef,
    steps: [first, second],
  };
  model.stories = [payment];
  return { model, story, first, second, routes, detail, ledger, payment };
}

it('binds own-order reads to earlier evidence or a declared input, never future evidence', () => {
  const { model, payment, first, routes, detail } = paymentReads();
  const signed = evidenceScene(payment).steps[0]!;
  payment.inputs = { existing: signed.objectRef };
  const query = {
    id: first.id,
    activity: first.id,
    actorRef: first.actorRef,
    kind: 'operation' as const,
    operation: { action: 'read' as const, cardinality: 'one' as const },
    objectRef: first.objectRef,
    scope: 'authorized' as const,
    targetRef: 'input.existing',
  };
  const { steps } = payment.scenes[0]!;
  steps.splice(1, 0, query);
  for (const targetRef of [
    'input.existing',
    signed.id,
    `${payment.id}#${signed.id}`,
  ]) {
    query.targetRef = targetRef;
    expect(
      bindQueryPrograms(model, routes).bindings.get(
        `${payment.id}#${first.id}`,
      ),
    ).toBe(detail);
  }
  const withoutDetail = routes.filter((route) => route !== detail);
  expect(bindQueryPrograms(model, withoutDetail).diagnostics).toMatchObject([
    { code: 'API_READ_OPERATION_INVALID', targetRef: payment.id },
  ]);
  steps.splice(0, 2, query, signed);
  expect(bindQueryPrograms(model, routes).diagnostics).toMatchObject([
    { code: 'API_STORY_PLAN_INVALID', targetRef: payment.id },
  ]);
});
it('uses sequence to bind a contextual read to the same route in either array order', () => {
  const { model, story, first, second, detail, ledger } = paymentReads();
  const candidates = [
    detail,
    ledger,
    {
      ...ledger,
      id: 'route.alternate-payments',
      path: '/accounts/{accountId}/payments',
      parameterEntityRefs: { accountId: ledger.entityRef },
    },
  ];
  for (const steps of [
    [first, second],
    [second, first],
  ]) {
    story.steps = [...steps];
    const { bindings, diagnostics } = bindQueryPrograms(model, candidates, [
      story,
    ]);
    expect(diagnostics).toEqual([]);
    expect([...bindings]).toEqual([
      [`${story.id}#${first.id}`, detail],
      [`${story.id}#${second.id}`, ledger],
    ]);
    expect(story.steps).toEqual(steps);
  }
});

it.each(['missing', 'later', 'unauthorized', 'shadowed'] as const)(
  'rejects a HAL read and its dependent when the explicit source is %s',
  (failure) => {
    const { model, story, first, second, detail, ledger, routes, payment } =
      paymentReads();
    const halRead: QueryOperation = {
      ...first,
      id: 'follow-self',
      sequence: 2,
      targetRef: first.id,
      halRel: 'self',
    };
    const dependent: QueryOperation = {
      ...second,
      sequence: 4,
      parentRef: halRead.id,
      halRel: `ev:child-${ledger.path.split('/').at(-1)}`,
    };
    story.steps = [first, halRead, dependent];
    const healthy = bindQueryPrograms(model, routes, [story]);
    expect(healthy.diagnostics).toEqual([]);
    expect(healthy.bindings.get(`${story.id}#${halRead.id}`)).toEqual(detail);
    expect(healthy.bindings.get(`${story.id}#${dependent.id}`)).toEqual(ledger);

    let candidates = routes;
    if (failure === 'missing') story.steps = [halRead, dependent];
    if (failure === 'later')
      story.steps = [{ ...first, sequence: 3 }, halRead, dependent];
    if (failure === 'shadowed') {
      story.prerequisites = [{ storyId: payment.id, stepId: 'signed' }];
      model.stories.push({
        ...payment,
        id: story.id,
        prerequisites: story.prerequisites,
        scenes: [
          {
            id: 'main',
            title: story.title,
            steps: [
              {
                kind: 'operation',
                id: 'signed',
                activity: 'signed',
                operation: { action: 'read', cardinality: 'one' },
                objectRef: first.objectRef,
                actorRef: first.actorRef,
                scope: 'authorized',
              },
            ],
          },
        ],
      });
      story.steps = [
        { ...first, id: 'signed' },
        { ...halRead, targetRef: 'signed' },
        dependent,
      ];
    }
    if (failure === 'unauthorized' || failure === 'shadowed') {
      const other = model.entities.find(
        (entity) =>
          entity.category === 'role' &&
          entity.kind === 'party' &&
          entity.id !== first.actorRef,
      )!;
      candidates = routes.map((route) =>
        route.id === detail.id
          ? { ...detail, allowedPartyRoleRefs: [other.id] }
          : route,
      );
    }

    const { bindings, diagnostics } = bindQueryPrograms(model, candidates, [
      story,
    ]);
    for (const step of [halRead, dependent]) {
      const key = `${story.id}#${step.id}`;
      expect(bindings.has(key)).toBe(false);
      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'API_READ_OPERATION_INVALID',
          location: key,
        }),
      );
    }
  },
);

it('keeps qualified and bare sources inside an aliased prerequisite cutoff', () => {
  const { model, second, routes, ledger, payment } = paymentReads();
  const query = {
    kind: 'operation' as const,
    activity: '查看付款',
    id: second.id,
    actorRef: second.actorRef,
    operation: { action: 'read', cardinality: 'many' } as const,
    scope: 'authorized' as const,
    objectRef: ledger.entityRef,
    parentRef: 'setup#signed',
  };
  const story = {
    ...payment,
    id: 'read.payment',
    prerequisites: [{ storyId: payment.id, alias: 'setup', stepId: 'signed' }],
    scenes: [{ id: 'main', title: '查看付款', steps: [query] }],
  };
  model.stories.push(story);
  for (const sourceStepRef of ['setup#signed', 'signed']) {
    query.parentRef = sourceStepRef;
    const { bindings, diagnostics } = bindQueryPrograms(model, routes);
    expect(diagnostics).toEqual([]);
    expect(bindings.get(`${story.id}#${second.id}`)).toEqual(ledger);
  }
  for (const sourceStepRef of ['setup#requested', `${payment.id}#signed`]) {
    query.parentRef = sourceStepRef;
    const { bindings, diagnostics } = bindQueryPrograms(model, routes);
    expect(bindings.size).toBe(0);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: 'API_STORY_PLAN_INVALID' }),
    );
  }
  story.prerequisites[0]!.stepId = 'missing';
  query.parentRef = 'setup#signed';
  const { bindings, diagnostics } = bindQueryPrograms(model, routes);
  expect(bindings.size).toBe(0);
  expect(diagnostics.map(({ code }) => code)).toEqual([
    'API_READ_PREREQUISITE_INVALID',
    'API_STORY_PLAN_INVALID',
  ]);
});

it('selects domain detail, top-level and nested lists from explicit inputs and prior reads', () => {
  const model = createCatalogModel();
  const story = structuredClone(resourcePrograms(model)[0]!);
  const { ops, publisher, chapter } = catalogIds;
  story.inputs = [{ id: 'item', entityRef: publisher }];
  const browse: ResourceOperation = {
    id: 'browse',
    scope: 'public',
    actorRef: ops,
    objectRef: publisher,
    operation: 'list',
    values: {},
  };
  const read: ResourceOperation = {
    ...browse,
    id: 'inspect',
    scope: 'authorized',
    sequence: 10,
    operation: 'read',
    targetRef: 'input.item',
  };
  const list: ResourceOperation = {
    ...browse,
    id: 'chapters',
    actorRef: catalogIds.admin,
    scope: 'authorized',
    sequence: 1,
    objectRef: chapter,
    parentRef: `${story.id}#inspect`,
    halRel: 'ev:child-chapters',
  };
  story.steps = [browse, read, list];
  const routes = buildDeliveryRoutes(model);
  const bind = (step: ResourceOperation) =>
    bindDomainOperation(model, routes, story, step);
  expect(bind(browse)?.id).toBe(`route.list.${publisher}`);
  expect(bind(read)?.id).toBe(`route.read.${publisher}`);
  expect(bind({ ...read, targetRef: undefined })).toBeUndefined();
  expect(
    bind({ ...read, targetRef: undefined, readKind: 'canonical_detail' })?.id,
  ).toBe(`route.read.${publisher}`);
  expect(bind(list)?.id).toBe(`route.list.${chapter}`);
  expect(
    bind({ ...list, halRel: undefined, readKind: 'top_level_collection' }),
  ).toBeUndefined();
  expect(bind({ ...list, halRel: 'ev:missing' })).toBeUndefined();
  expect(bind({ ...list, parentRef: browse.id })).toBeUndefined();
  expect(bind({ ...read, objectRef: chapter })).toBeUndefined();
  read.expect = { '$.status': 403 };
  expect(bind(list)).toBeUndefined();
});

it('keeps an explicit canonical detail entrance without fabricating a target from a list', () => {
  const { admin, publisher } = catalogIds;
  const model = createCatalogModel();
  const source = model.stories[0]!;
  const browse = {
    kind: 'operation' as const,
    actorRef: admin,
    objectRef: publisher,
    activity: '查目录',
    id: 'browse',
    operation: { action: 'read', cardinality: 'many' } as const,
    readKind: 'top_level_collection' as const,
    scope: 'public' as const,
  };
  source.scenes[0]!.steps = [
    browse,
    {
      ...browse,
      id: 'detail',
      operation: { action: 'read', cardinality: 'one' },
      readKind: 'canonical_detail',
      scope: 'authorized',
    },
  ];
  const { bindings, diagnostics } = bindQueryPrograms(
    model,
    buildDeliveryRoutes(model),
  );
  expect(diagnostics).toEqual([]);
  expect(bindings.get('publish#browse')?.id).toBe(`route.list.${publisher}`);
  expect(bindings.get('publish#detail')?.id).toBe(`route.read.${publisher}`);
});

it('binds refusals but does not allow business errors to bypass write authorization', () => {
  const model = createCatalogModel();
  const story = resourcePrograms(model)[0]!;
  const routes = buildDeliveryRoutes(model);
  const step = { ...story.steps[1]!, actorRef: catalogIds.ops };
  const bind = (status: number) =>
    bindDomainOperation(model, routes, story, {
      ...step,
      expect: { '$.status': status },
    });
  expect(bind(403)?.id).toBe(`route.create.${catalogIds.chapter}`);
  expect(bind(409)).toBeUndefined();
  expect(bind(404)).toBeUndefined();
});

it('uses the authored input name and evidence creation position of a mixed fulfillment query index', () => {
  const { model, payment, first, detail, routes } = paymentReads();
  payment.inputs = { signed: detail.entityRef };
  const query = {
    id: 'before',
    activity: 'Inspect agreement',
    actorRef: first.actorRef,
    kind: 'operation' as const,
    operation: { action: 'read' as const, cardinality: 'one' as const },
    objectRef: detail.entityRef,
    targetRef: 'input.signed',
    scope: 'authorized' as const,
  };
  const { steps } = payment.scenes[0]!;
  steps.unshift(query);
  steps.push({ ...query, id: 'after', targetRef: 'signed' });
  const { diagnostics, bindings } = bindQueryPrograms(model, routes);
  expect(diagnostics).toEqual([]);
  expect(bindings.get(`${payment.id}#before`)).toBe(detail);
  expect(bindings.get(`${payment.id}#after`)).toBe(detail);
  query.targetRef = 'signed';
  expect(
    bindQueryPrograms(model, routes).bindings.has(`${payment.id}#before`),
  ).toBe(false);
});

it('does not turn a denied or mistyped query into a source for later reads', () => {
  const { model, story, first, second, routes, detail, ledger } =
    paymentReads();
  story.inputs = [{ id: 'item', entityRef: detail.entityRef }];
  first.targetRef = 'input.item';
  const candidates = routes.map((route) =>
    route === detail
      ? { ...route, allowedPartyRoleRefs: [catalogIds.admin] }
      : route,
  );
  first.expect = { '$.status': 403 };
  const { bindings } = bindQueryPrograms(model, candidates, [story]);
  expect(bindings.get(`${story.id}#${first.id}`)?.id).toBe(detail.id);
  expect(bindings.has(`${story.id}#${second.id}`)).toBe(false);
  delete first.expect;
  expect(
    bindQueryPrograms(model, routes, [story]).bindings.get(
      `${story.id}#${second.id}`,
    ),
  ).toBe(ledger);
  story.inputs[0]!.entityRef = ledger.entityRef;
  expect(bindQueryPrograms(model, routes, [story]).bindings.size).toBe(0);
});

it('binds the asynchronous status resource and only its linked results', () => {
  const { model, payment } = paymentReads();
  const [, request, confirmation] = evidenceScene(payment).steps;
  const entity = model.entities.find(({ id }) => id === request!.objectRef)!;
  if (entity.category !== 'evidence' || entity.kind !== 'fulfillment_request')
    throw new Error('Expected a fulfillment request');
  entity.asyncAcceptance = true;
  const story = {
    ...payment,
    id: 'read.payment',
    prerequisites: [{ storyId: payment.id }],
    scenes: [
      {
        id: 'main',
        title: '轮询付款',
        steps: [
          {
            kind: 'operation' as const,
            activity: 'poll',
            id: 'poll',
            sequence: 1,
            actorRef: request!.actorRef,
            operation: { action: 'read', cardinality: 'one' } as const,
            scope: 'authorized' as const,
            readKind: 'async_poll_result' as const,
            objectRef: entity.id,
            targetRef: `${payment.id}#${request!.id}`,
            halRel: 'status',
          },
        ],
      },
    ],
  };
  model.stories.push(story);
  const routes = buildDeliveryRoutes(model);
  const { bindings, results } = bindQueryPrograms(model, routes);
  const status = bindings.get(`${story.id}#poll`)!;
  expect(status.id).toBe(`route.read.${entity.id}`);
  expect(results.get(status.id)?.map(({ id }) => id)).toEqual([
    `route.read.${confirmation!.objectRef}`,
  ]);
  delete entity.asyncAcceptance;
  expect(
    bindQueryPrograms(model, buildDeliveryRoutes(model)).bindings.size,
  ).toBe(0);
});
