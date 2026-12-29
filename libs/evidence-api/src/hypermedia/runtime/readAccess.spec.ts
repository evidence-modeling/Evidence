import { expect, it } from 'vitest';
import {
  createFulfillmentRuntime,
  prepareAggregateRuntime,
} from '@evidence/fulfillment';
import {
  catalogIds,
  createCatalogModel,
  createPaymentStory,
  createProcurementModel,
} from '@evidence/model-core/testing';
import { buildDeliveryRoutes } from '../../projection/routes.js';
import type { OperationUse } from '../../schemas/apiProjectionSchema.js';
import { weaveHypermedia } from '../weaver.js';
import { createHttpDispatcher, prepareHttpDispatcher } from './dispatcher.js';
import type { ReadPolicy } from './readAccess.js';

const clock = () => '2026-01-01T10:00:00Z';
const { publisher, admin, ops } = catalogIds;
const reader = {
  system: 'domain',
  origin: 'explicit',
  operation: 'read',
  scope: 'own',
  actorRef: admin,
  storyId: 'browse',
  stepId: 'detail',
} as const;
const alice = { 'x-evidence-role': admin, 'x-evidence-actor': 'alice' };
const bob = { ...alice, 'x-evidence-actor': 'bob' };

function catalog(uses: OperationUse[], policy: ReadPolicy = {}) {
  const document = createCatalogModel();
  const aggregates = prepareAggregateRuntime(document)();
  for (const [id, status, owner] of [
    ['a', 'draft', 'bob'],
    ['b', 'published', 'alice'],
    ['c', 'draft', 'alice'],
  ] as const)
    aggregates.seed(publisher, [id], { status }, owner);
  const routes = buildDeliveryRoutes(document);
  const detail = routes.find(
    (route) => route.id === `route.read.${publisher}`,
  )!;
  const list = routes.find(
    (route) =>
      route.entityRef === publisher && route.responseShape === 'collection',
  )!;
  detail.operationUses = uses;
  detail.cacheContract = {
    supportsEtag: true,
    cacheControl: 'private, no-store',
    vary: ['Authorization'],
  };
  list.operationUses = uses.flatMap((use) =>
    use.origin === 'explicit' ? [{ ...use, operation: 'list' as const }] : [],
  );
  list.pagination = { style: 'offset', defaultPageSize: 1, maxPageSize: 10 };
  const { handle } = createHttpDispatcher({
    ...policy,
    document,
    routes,
    aggregates,
    runtime: createFulfillmentRuntime(document, {
      clock,
      idGenerator: () => 'new',
    }),
    hypermedia: weaveHypermedia(document, routes),
  });
  const get = (id: string, headers: Record<string, string> = {}, query = '') =>
    handle({
      method: 'GET',
      path: `${list.path}${id ? '/' + id : ''}${query}`,
      headers,
    });
  return { handle, get, list };
}

it('checks ownership before validators and pages only the matching owned records', () => {
  const { get, list } = catalog([
    {
      ...reader,
      queryParams: { status: 'draft', id: 'c' },
      deniedActorRefs: [ops],
    },
    { ...reader, actorRef: ops, scope: 'authorized', expectedStatus: 403 },
  ]);
  const own = get('c', alice);
  expect(own.status).toBe(200);
  expect(
    get(
      'c',
      { ...bob, 'If-None-Match': own.headers.etag! },
      '?id=c&readerId=alice',
    ),
  ).toMatchObject({ status: 403, body: { code: 'role.forbidden' } });
  expect(get('c', { ...alice, 'x-evidence-role': ops }).status).toBe(403);
  expect(get('', { 'x-evidence-role': admin }, '?readerId=alice').status).toBe(
    403,
  );
  expect(get('c', alice, '?status=published').status).toBe(404);
  expect(get('', alice).body).toMatchObject({
    total: 2,
    _embedded: { [list.collectionRel!]: [{ id: 'b' }] },
  });
  expect(get('', alice, '?limit=1&status=draft').body).toMatchObject({
    total: 1,
    _embedded: { [list.collectionRel!]: [{ id: 'c' }] },
  });
  expect(get('', alice, '?id=a').body.total).toBe(0);
  expect(get('', alice, '?status=draft&status=published').status).toBe(400);
});

it('serves anonymous public reads without treating the example filter as an access grant', () => {
  const { get } = catalog([
    { ...reader, scope: 'public', queryParams: { status: 'published' } },
  ]);
  expect(get('b').status).toBe(200);
  expect(get('b', {}, '?status=draft').status).toBe(404);
  expect(get('', {}, '?status=published').body.total).toBe(1);
});

it('does not turn a HAL dependency or a conflicting allowance into a second ownership grant', () => {
  const { get } = catalog([
    reader,
    { ...reader, actorRef: ops, deniedActorRefs: [admin] },
    {
      ...reader,
      origin: 'required_dependency',
      scope: 'actor',
      dependency: 'hal',
    },
  ]);
  expect(get('c', alice).status).toBe(403);
  expect(get('c', { ...alice, 'x-evidence-role': ops }).status).toBe(200);
});

it('never grants a public draft or a public write token on a shared detail URI', () => {
  const uses: OperationUse[] = [
    { ...reader, scope: 'public' },
    { ...reader, origin: 'required_dependency', dependency: 'strong-etag' },
  ];
  expect(catalog(uses).get('a').status).toBe(403);
  const { handle, get, list } = catalog(uses, {
    authorizeRead: ({ target }) => target.data.status === 'published',
  });
  expect(get('a', alice, '?status=published').status).toBe(403);
  const guest = get('b');
  expect(guest.status).toBe(200);
  expect(guest.headers.etag).toMatch(/^W\//);
  expect(get('b', { 'If-None-Match': guest.headers.etag! }).status).toBe(304);
  const owner = get('b', { ...alice, 'If-None-Match': guest.headers.etag! });
  expect(owner.status).toBe(200);
  expect(owner.headers.etag).toMatch(/^"/);
  expect(
    handle({
      method: 'PATCH',
      path: `${list.path}/b`,
      headers: { ...alice, 'If-Match': guest.headers.etag },
      body: { status: 'draft' },
    }).status,
  ).toBe(412);
  expect(get('a', bob).headers.etag).toMatch(/^"/);
});

it('requires a live entitlement per actor, target and scene; a trial or query cannot stand in for it', () => {
  const trial = { ...reader, scope: 'authorized', stepId: 'trial' } as const;
  const full = {
    ...trial,
    stepId: 'full',
    entitlementRef: 'subscription/grant#right',
    sceneId: 'read',
  };
  const query = '?entitlementRef=subscription%2Fgrant%23right&readerId=alice';
  expect(catalog([full]).get('c', alice, query).status).toBe(403);
  expect(catalog([trial, full]).get('c', alice, query).status).toBe(403);
  let active = true;
  const { get } = catalog([trial, full], {
    authorizeRead: ({ actor, target, use }) =>
      use.stepId === 'trial'
        ? target.id === 'b'
        : use.sceneId === 'read' &&
          use.entitlementRef === full.entitlementRef &&
          actor === 'alice' &&
          target.id === 'c' &&
          active,
  });
  const allowed = get('c', alice);
  expect(allowed.status).toBe(200);
  expect(get('b', bob).status).toBe(200);
  expect(get('a', alice, query).status).toBe(403);
  expect(get('c', bob, query).status).toBe(403);
  active = false;
  expect(
    get('c', { ...alice, 'If-None-Match': allowed.headers.etag! }).status,
  ).toBe(403);
});

it('checks the root owner for every nested list and detail even when child IDs repeat', () => {
  const document = createCatalogModel();
  const aggregates = prepareAggregateRuntime(document)();
  const routes = buildDeliveryRoutes(document);
  for (const id of ['alice', 'bob']) {
    aggregates.seed(publisher, [id], { status: 'draft' }, id);
    aggregates.seed(catalogIds.chapter, [id, 'one'], { title: id });
  }
  const chapter = routes.find(
    (route) =>
      route.entityRef === catalogIds.chapter &&
      route.responseShape === 'collection',
  )!;
  chapter.operationUses = [{ ...reader, operation: 'list' }];
  routes.find(
    (route) => route.id === `route.read.${catalogIds.chapter}`,
  )!.operationUses = [reader];
  const { handle } = createHttpDispatcher({
    document,
    routes,
    aggregates,
    ownershipRejectionStatus: 404,
    runtime: createFulfillmentRuntime(document, {
      clock,
      idGenerator: () => 'new',
    }),
    hypermedia: weaveHypermedia(document, routes),
  });
  const path = chapter.path.replace(/\{[^{}]+\}/, 'alice');
  expect(handle({ method: 'GET', path, headers: alice }).body.total).toBe(1);
  expect(handle({ method: 'GET', path, headers: bob }).body.total).toBe(0);
  expect(
    handle({ method: 'GET', path: `${path}/one`, headers: bob }),
  ).toMatchObject({
    status: 404,
    body: { code: 'resource.missing' },
  });
});

it('accepts a trusted snapshot owner but never promotes a fixture validator to a write token', () => {
  const document = createCatalogModel();
  const routes = buildDeliveryRoutes(document);
  const detail = routes.find(
    (route) => route.id === `route.read.${publisher}`,
  )!;
  detail.operationUses = [
    { ...reader, origin: 'required_dependency', dependency: 'strong-etag' },
  ];
  detail.cacheContract = {
    supportsEtag: true,
    cacheControl: 'private, no-store',
    vary: ['Authorization'],
  };
  const runtime = createFulfillmentRuntime(document, {
    clock,
    idGenerator: () => 'new',
  });
  runtime.seedDomainFact({
    entityRef: publisher,
    instanceId: 'existing',
    values: { id: 'existing', status: 'draft' },
    parentRefs: [],
  });
  const bind = prepareHttpDispatcher({
    document,
    routes,
    ownerOfFact: () => ({ actorRef: admin, actor: 'alice' }),
    hypermedia: weaveHypermedia(document, routes),
  });
  const { handle } = bind(runtime);
  const path = detail.path.replace(/\{[^{}]+\}/, 'existing');
  const result = handle({ method: 'GET', path, headers: alice });
  expect(result.status).toBe(200);
  expect(result.headers.etag).toMatch(/^W\//);
  expect(handle({ method: 'HEAD', path, headers: bob }).status).toBe(403);
  const other = bind(runtime, undefined, () => ({ actor: 'bob' }));
  expect(other.handle({ method: 'GET', path, headers: bob }).status).toBe(200);
  expect(other.handle({ method: 'GET', path, headers: alice }).status).toBe(
    403,
  );
  expect(handle({ method: 'GET', path, headers: bob }).status).toBe(403);
});

it('shares committed domain values with fulfillment without resurrecting deleted snapshots', () => {
  const document = createCatalogModel();
  const procurement = createProcurementModel();
  document.entities.push(...procurement.entities);
  document.relationships.push(...procurement.relationships);
  document.rules.push(...procurement.rules);
  const routes = buildDeliveryRoutes(document);
  const runtime = createFulfillmentRuntime(document, {
    clock,
    idGenerator: () => 'new',
  });
  const { handle } = createHttpDispatcher({
    document,
    routes,
    runtime,
    hypermedia: weaveHypermedia(document, routes),
  });
  const root = routes.find(
    (route) => route.id === `route.create.${publisher}`,
  )!;
  const created = handle({
    method: 'POST',
    path: root.path,
    headers: { ...alice, 'x-evidence-role': ops },
    injectedInstanceId: 'issued-by',
    body: { status: 'draft' },
  });
  const path = created.headers.Location!;
  expect(created.status).toBe(201);
  expect(runtime.get('issued-by')?.values.status).toBe('draft');
  expect(handle({ method: 'GET', path: root.path }).body.total).toBe(1);
  const removed = handle({
    method: 'DELETE',
    path,
    headers: { ...alice, 'If-Match': created.headers.etag },
  });
  expect(removed.status).toBe(204);
  expect(handle({ method: 'GET', path }).status).toBe(404);
  expect(handle({ method: 'GET', path: root.path }).body.total).toBe(0);
});

it('isolates issued facts even for callers with the same role and filters before HAL totals', () => {
  const document = createProcurementModel();
  const sign = createPaymentStory().steps[0]!;
  const routes = buildDeliveryRoutes(document);
  const role = sign.actorRef;
  const issue = routes.find(({ purpose }) => purpose === 'sign')!;
  for (const route of routes) {
    if (route.entityRef !== issue.entityRef || route.method !== 'GET') continue;
    route.operationUses = [
      {
        ...reader,
        system: 'fulfillment',
        operation: route.responseShape === 'collection' ? 'list' : 'read',
        actorRef: role,
        queryParams: { quantity: 1 },
      },
    ];
  }
  const { handle } = createHttpDispatcher({
    document,
    routes,
    runtime: createFulfillmentRuntime(document, {
      clock,
      idGenerator: (_, n) => `order-${n}`,
    }),
    hypermedia: weaveHypermedia(document, routes),
  });
  const headers = { ...alice, 'x-evidence-role': role };
  const create = (actor: string, quantity: number) =>
    handle({
      method: 'POST',
      path: issue.path,
      headers: { ...headers, 'x-evidence-actor': actor },
      body: { quantity },
    });
  const first = create('alice', 2);
  const other = create('bob', 3);
  expect(first.status).toBe(201);
  expect(other.status).toBe(201);
  const get = (path: string) => handle({ method: 'GET', path, headers });
  expect(get(first.headers.Location!).status).toBe(200);
  expect(get(`${first.headers.Location}?quantity=3`).status).toBe(404);
  expect(get(`${other.headers.Location}?readerId=bob`).status).toBe(403);
  expect(get(issue.path).body.total).toBe(1);
  expect(get(`${issue.path}?quantity=3`).body.total).toBe(0);
});
