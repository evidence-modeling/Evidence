import { applyStorySources, storySources } from '@evidence/model-core';
import { catalogIds, createCatalogModel } from '@evidence/model-core/testing';
import type {
  DomainStoryStep,
  ReadStoryAST,
  ReadStoryStep,
} from '@evidence/schema';
import { expect, it } from 'vitest';
import { createAcceptanceModel } from '../testing/acceptance.js';
import { bindDomainOperation, bindReadStories } from './readStoryBinding.js';
import { findCanonicalDetailRoute } from './routeHelpers.js';
import { buildDeliveryRoutes } from './routes.js';

function paymentReads() {
  const model = createAcceptanceModel();
  const payment = model.stories.find(({ id }) => id === 'payment')!;
  const signed = payment.steps[0]!;
  const requested = payment.steps[1]!;
  const routes = buildDeliveryRoutes(model);
  const detail = findCanonicalDetailRoute(routes, signed.workObjectRef)!;
  const ledger = routes.find(
    ({ id }) => id === `route.ledger.${requested.workObjectRef}`,
  )!;
  const first: ReadStoryStep = {
    id: 'agreement',
    sequence: 1,
    actorRef: detail.allowedPartyRoleRefs[0] ?? signed.actorRef,
    readKind: 'canonical_detail',
    targetEntityRef: detail.entityRef,
  };
  const second: ReadStoryStep = {
    id: 'payments',
    sequence: 2,
    actorRef: ledger.allowedPartyRoleRefs[0] ?? requested.actorRef,
    readKind: 'contextual_collection',
    targetEntityRef: ledger.entityRef,
    sourceStepRef: first.id,
  };
  const story: ReadStoryAST = {
    type: 'read_story',
    id: 'read.payment',
    title: '查阅付款',
    origin: 'authored',
    primaryContextRef: ledger.contextRef,
    steps: [first, second],
  };
  model.readStories = [story];
  return { model, story, first, second, routes, detail, ledger, payment };
}

it('binds own-order reads to an earlier issue or a declared input, never a future issue', () => {
  const { model, payment, first, routes, detail } = paymentReads();
  const signed = payment.steps[0]!;
  payment.inputs = [{ id: 'existing', entityRef: signed.workObjectRef }];
  const read = model.readStories[0]!;
  read.id = payment.id;
  read.fulfillmentStoryRef = payment.id;
  read.steps = [{ ...first, sequence: 2, sourcePosition: 2 }];
  for (const sourceStepRef of [
    'input.existing',
    signed.id,
    `${payment.id}#${signed.id}`,
  ]) {
    read.steps[0]!.sourceStepRef = sourceStepRef;
    expect(
      bindReadStories(model, routes).bindings.get(`${payment.id}#${first.id}`),
    ).toBe(detail);
  }
  signed.sourcePosition = 3;
  expect(bindReadStories(model, routes).diagnostics).toContainEqual(
    expect.objectContaining({ code: 'API_READ_STORY_INVALID' }),
  );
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
    const { bindings, diagnostics } = bindReadStories(model, candidates);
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
    const halRead: ReadStoryStep = {
      ...first,
      id: 'follow-self',
      sequence: 2,
      sourceStepRef: first.id,
      halRel: 'self',
    };
    const dependent: ReadStoryStep = {
      ...second,
      sequence: 4,
      sourceStepRef: halRead.id,
      halRel: `ev:child-${ledger.path.split('/').at(-1)}`,
    };
    story.steps = [first, halRead, dependent];
    const healthy = bindReadStories(model, routes);
    expect(healthy.diagnostics).toEqual([]);
    expect(healthy.bindings.get(`${story.id}#${halRead.id}`)).toEqual(detail);
    expect(healthy.bindings.get(`${story.id}#${dependent.id}`)).toEqual(ledger);

    let candidates = routes;
    if (failure === 'missing') story.steps = [halRead, dependent];
    if (failure === 'later')
      story.steps = [{ ...first, sequence: 3 }, halRead, dependent];
    if (failure === 'shadowed') {
      story.prerequisites = [{ storyId: payment.id, stepId: 'signed' }];
      story.steps = [
        { ...first, id: 'signed' },
        { ...halRead, sourceStepRef: 'signed' },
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

    const { bindings, diagnostics } = bindReadStories(model, candidates);
    for (const step of [halRead, dependent]) {
      const key = `${story.id}#${step.id}`;
      expect(bindings.has(key)).toBe(false);
      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'API_READ_STORY_INVALID',
          location: key,
        }),
      );
    }
  },
);

it('keeps qualified and bare sources inside an aliased prerequisite cutoff', () => {
  const { model, story, second, routes, ledger, payment } = paymentReads();
  story.prerequisites = [
    { storyId: payment.id, alias: 'setup', stepId: 'signed' },
  ];
  for (const sourceStepRef of ['setup#signed', 'signed']) {
    story.steps = [{ ...second, sourceStepRef }];
    const { bindings, diagnostics } = bindReadStories(model, routes);
    expect(diagnostics).toEqual([]);
    expect(bindings.get(`${story.id}#${second.id}`)).toEqual(ledger);
  }
  for (const sourceStepRef of ['setup#requested', `${payment.id}#signed`]) {
    story.steps = [{ ...second, sourceStepRef }];
    const { bindings, diagnostics } = bindReadStories(model, routes);
    expect(bindings.size).toBe(0);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: 'API_READ_STORY_INVALID' }),
    );
  }
  story.prerequisites[0]!.stepId = 'missing';
  story.steps = [{ ...second, sourceStepRef: 'setup#signed' }];
  const { bindings, diagnostics } = bindReadStories(model, routes);
  expect(bindings.size).toBe(0);
  expect(diagnostics.map(({ code }) => code)).toEqual([
    'API_READ_PREREQUISITE_INVALID',
    'API_READ_STORY_INVALID',
  ]);
});

it('selects domain detail, top-level and nested lists from explicit inputs and prior reads', () => {
  const model = createCatalogModel();
  const story = model.domainStories![0]!;
  const { ops, publisher, chapter } = catalogIds;
  story.inputs = [{ id: 'item', entityRef: publisher }];
  const browse: DomainStoryStep = {
    id: 'browse',
    scope: 'public',
    actingRoleRef: ops,
    entityRef: publisher,
    operation: 'list',
    values: {},
  };
  const read: DomainStoryStep = {
    ...browse,
    id: 'inspect',
    scope: 'authorized',
    sequence: 10,
    operation: 'read',
    targetStepRef: 'input.item',
  };
  const list: DomainStoryStep = {
    ...browse,
    id: 'chapters',
    actingRoleRef: catalogIds.admin,
    scope: 'authorized',
    sequence: 1,
    entityRef: chapter,
    parentStepRef: `${story.id}#inspect`,
    halRel: 'ev:child-chapters',
  };
  story.steps = [browse, read, list];
  const routes = buildDeliveryRoutes(model);
  const bind = (step: DomainStoryStep) =>
    bindDomainOperation(model, routes, story, step);
  expect(bind(browse)?.id).toBe(`route.list.${publisher}`);
  expect(bind(read)?.id).toBe(`route.read.${publisher}`);
  expect(bind(list)?.id).toBe(`route.list.${chapter}`);
  expect(bind({ ...list, halRel: 'ev:missing' })).toBeUndefined();
  expect(bind({ ...list, parentStepRef: browse.id })).toBeUndefined();
  expect(bind({ ...read, entityRef: chapter })).toBeUndefined();
  read.expect = { '$.status': 403 };
  expect(bind(list)).toBeUndefined();
});

it('binds refusals but does not allow business errors to bypass write authorization', () => {
  const model = createCatalogModel();
  const story = model.domainStories![0]!;
  const routes = buildDeliveryRoutes(model);
  const step = { ...story.steps[1]!, actingRoleRef: catalogIds.ops };
  const bind = (status: number) =>
    bindDomainOperation(model, routes, story, {
      ...step,
      expect: { '$.status': status },
    });
  expect(bind(403)?.id).toBe(`route.create.${catalogIds.chapter}`);
  expect(bind(409)).toBeUndefined();
  expect(bind(404)).toBeUndefined();
});

it('uses the authored input name and issue position of a mixed fulfillment query index', () => {
  const { model, payment, first, detail, routes } = paymentReads();
  model.readStories = [];
  const set = storySources(model);
  const source = set.fulfillmentStories.find(({ id }) => id === payment.id)!;
  source.inputs = { signed: detail.entityRef };
  const query = {
    id: 'before',
    activity: 'Inspect agreement',
    actorRef: first.actorRef,
    operation: 'read' as const,
    evidenceRef: detail.entityRef,
    targetRef: 'input.signed',
    scope: 'authorized' as const,
  };
  source.steps.unshift(query);
  source.steps.push({ ...query, id: 'after', targetRef: 'signed' });
  applyStorySources(model, set);
  const { diagnostics, bindings } = bindReadStories(model, routes);
  expect(diagnostics).toEqual([]);
  expect(bindings.get(`${payment.id}#before`)).toBe(detail);
  expect(bindings.get(`${payment.id}#after`)).toBe(detail);
  model.readStories[0]!.steps[0]!.sourceStepRef = 'signed';
  expect(
    bindReadStories(model, routes).bindings.has(`${payment.id}#before`),
  ).toBe(false);
});

it('does not turn a denied or mistyped query into a source for later reads', () => {
  const { model, story, first, second, routes, detail, ledger } =
    paymentReads();
  story.inputs = [{ id: 'item', entityRef: detail.entityRef }];
  first.sourceStepRef = 'input.item';
  const candidates = routes.map((route) =>
    route === detail
      ? { ...route, allowedPartyRoleRefs: [catalogIds.admin] }
      : route,
  );
  first.expect = { '$.status': 403 };
  const { bindings } = bindReadStories(model, candidates);
  expect(bindings.get(`${story.id}#${first.id}`)?.id).toBe(detail.id);
  expect(bindings.has(`${story.id}#${second.id}`)).toBe(false);
  delete first.expect;
  expect(
    bindReadStories(model, routes).bindings.get(`${story.id}#${second.id}`),
  ).toBe(ledger);
  story.inputs[0]!.entityRef = ledger.entityRef;
  expect(bindReadStories(model, routes).bindings.size).toBe(0);
});

it('binds the asynchronous status resource and only its linked results', () => {
  const { model, payment, story } = paymentReads();
  const [, request, confirmation] = payment.steps;
  const entity = model.entities.find(
    ({ id }) => id === request!.workObjectRef,
  )!;
  if (entity.category !== 'evidence' || entity.kind !== 'fulfillment_request')
    throw new Error('Expected a fulfillment request');
  entity.asyncAcceptance = true;
  story.prerequisites = [{ storyId: payment.id }];
  story.steps = [
    {
      id: 'poll',
      sequence: 1,
      actorRef: request!.actorRef,
      readKind: 'async_poll_result',
      targetEntityRef: entity.id,
      sourceStepRef: `${payment.id}#${request!.id}`,
      halRel: 'status',
    },
  ];
  const routes = buildDeliveryRoutes(model);
  const { bindings, results } = bindReadStories(model, routes);
  const status = bindings.get(`${story.id}#poll`)!;
  expect(status.id).toBe(`route.read.${entity.id}`);
  expect(results.get(status.id)?.map(({ id }) => id)).toEqual([
    `route.read.${confirmation!.workObjectRef}`,
  ]);
  delete entity.asyncAcceptance;
  expect(bindReadStories(model, buildDeliveryRoutes(model)).bindings.size).toBe(
    0,
  );
});
