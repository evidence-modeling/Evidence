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
import { buildDelivery } from '../../projection/projector.js';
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
const alice = { roleRef: admin, actor: 'alice' };
const bob = { ...alice, actor: 'bob' };

function catalog(
  uses: OperationUse[],
  policy: ReadPolicy = {},
  publicRead = false,
) {
  const document = createCatalogModel({
    publisher: publicRead
      ? [
          { operation: 'read', scope: 'public' },
          { operation: 'list', scope: 'public' },
        ]
      : [
          { operation: 'read', scope: 'own', roleRefs: [admin, ops] },
          { operation: 'list', scope: 'own', roleRefs: [admin, ops] },
        ],
    chapter: [
      { operation: 'read', scope: 'own', roleRefs: [admin] },
      { operation: 'list', scope: 'own', roleRefs: [admin] },
    ],
  });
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
      principal: headers.roleRef
        ? { roleRef: headers.roleRef, actor: headers.actor }
        : undefined,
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
  expect(get('c', { ...alice, roleRef: ops }).status).toBe(403);
  expect(get('', { roleRef: admin }, '?readerId=alice').status).toBe(403);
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
  const { get } = catalog(
    [{ ...reader, scope: 'public', queryParams: { status: 'published' } }],
    {},
    true,
  );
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
  expect(get('c', { ...alice, roleRef: ops }).status).toBe(200);
});

it('never grants a public draft or a public write token on a shared detail URI', () => {
  const uses: OperationUse[] = [
    { ...reader, scope: 'public' },
    { ...reader, origin: 'required_dependency', dependency: 'strong-etag' },
  ];
  expect(catalog(uses).get('a').status).toBe(403);
  const { handle, get, list } = catalog(
    uses,
    {
      authorizeRead: ({ target }) => target.data.status === 'published',
    },
    true,
  );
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
      principal: alice,
      headers: { 'If-Match': guest.headers.etag },
      body: { status: 'draft' },
    }).status,
  ).toBe(412);
  expect(get('a', bob).headers.etag).toMatch(/^"/);
});

it('rechecks the captured live entitlement before GET, HEAD, lists and conditional requests', () => {
  const { chapter } = catalogIds;
  const condition = `entitlement.id == actor && entitlement.status == target.id && asOf < timestamp('2026-02-01T00:00:00Z')`;
  const document = createCatalogModel({
    chapter: (['read', 'list'] as const).map((operation) => ({
      operation,
      roleRefs: [ops, admin],
      scope: 'authorized',
      entitlementTypeRef: publisher,
      condition,
    })),
  });
  const story = document.stories[0]!;
  story.inputs = { right: publisher, article: chapter };
  const query = {
    kind: 'operation' as const,
    actorRef: admin,
    objectRef: chapter,
    scope: 'authorized' as const,
    entitlementRef: 'input.right',
  };
  story.scenes[0]!.steps = [
    {
      ...query,
      id: 'detail',
      activity: 'detail',
      operation: { action: 'read', cardinality: 'one' },
      targetRef: 'input.article',
    },
    {
      ...query,
      id: 'list',
      activity: 'list',
      operation: { action: 'read', cardinality: 'many' },
      parentRef: 'input.right',
    },
    {
      ...query,
      id: 'denied',
      activity: 'denied',
      operation: { action: 'read', cardinality: 'one' },
      targetRef: 'input.article',
      actorRef: ops,
      expect: { '$.status': 403 },
    },
  ];
  const { routes, openapi } = buildDelivery(document);
  const detail = routes.find((r) => r.responseShape === 'item')!;
  expect(detail.access).toMatchObject([
    { roleRefs: [admin], condition, entitlementTypeRef: publisher },
  ]);
  expect(openapi.paths[detail.path]!.get?.description).toContain(condition);
  expect(openapi.paths[detail.path]!.get?.description).not.toContain(ops);
  expect(openapi.paths[detail.path]!.get?.requestBody).toBeUndefined();
  const aggregates = prepareAggregateRuntime(document)();
  aggregates.seed(publisher, ['alice'], { status: 'one' });
  for (const id of ['one', 'two'])
    aggregates.seed(chapter, ['alice', id], { title: id });
  const runtime = createFulfillmentRuntime(document, {
    clock,
    idGenerator: () => 'unused',
  });
  const { handle } = createHttpDispatcher({
    document,
    routes,
    aggregates,
    runtime,
    authorizeRead: () => true,
    hypermedia: weaveHypermedia(document, routes),
  });
  const list = '/publishers/alice/chapters';
  const request = {
    method: 'GET',
    path: list + '/one',
    principal: alice,
    entitlement: { entityRef: publisher, address: ['alice'] },
  };
  const granted = handle(request);
  expect(granted).toMatchObject({ status: 200, body: { title: 'one' } });
  expect(handle({ ...request, path: list }).body.total).toBe(1);
  expect(runtime.instances()).toEqual([]);
  for (const patch of [
    { principal: bob },
    { principal: { ...alice, roleRef: ops } },
    { path: list + '/two' },
    {
      principal: undefined,
      headers: { 'x-evidence-actor': 'alice', 'x-evidence-role': admin },
    },
    {
      entitlement: undefined,
      path: request.path + '?entitlementRef=alice',
      body: { entitlement: { status: 'one' } },
      headers: { 'x-evidence-entitlement': 'alice' },
    },
    {
      method: 'HEAD',
      asOf: '2026-02-01T00:00:00Z',
      headers: { 'If-None-Match': granted.headers.etag },
    },
    { entitlement: { entityRef: publisher, address: ['missing'] } },
  ])
    expect(handle({ ...request, ...patch }).status).toBe(403);
  const current = aggregates.inspect(publisher, ['alice']);
  if (!current.ok) throw Error(current.code);
  expect(
    aggregates.execute({
      entityRef: publisher,
      operation: 'update',
      actingRoleRef: ops,
      actor: 'manager',
      address: ['alice'],
      asOf: clock(),
      values: { status: 'two' },
      ifMatch: current.etag,
    }).ok,
  ).toBe(true);
  expect(
    handle({ ...request, headers: { 'If-None-Match': granted.headers.etag } })
      .status,
  ).toBe(403);
  expect(handle({ ...request, path: list + '/two' }).status).toBe(200);
});

it('checks the root owner for every nested list and detail even when child IDs repeat', () => {
  const document = createCatalogModel({
    chapter: [
      { operation: 'read', scope: 'own', roleRefs: [admin] },
      { operation: 'list', scope: 'own', roleRefs: [admin] },
    ],
  });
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
  expect(handle({ method: 'GET', path, principal: alice }).body.total).toBe(1);
  expect(handle({ method: 'GET', path, principal: bob }).body.total).toBe(0);
  expect(
    handle({ method: 'GET', path: `${path}/one`, principal: bob }),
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
  const result = handle({ method: 'GET', path, principal: alice });
  expect(result.status).toBe(200);
  expect(result.headers.etag).toMatch(/^W\//);
  expect(handle({ method: 'HEAD', path, principal: bob }).status).toBe(403);
  const other = bind(runtime, undefined, () => ({ actor: 'bob' }));
  expect(other.handle({ method: 'GET', path, principal: bob }).status).toBe(
    200,
  );
  expect(other.handle({ method: 'GET', path, principal: alice }).status).toBe(
    403,
  );
  expect(handle({ method: 'GET', path, principal: bob }).status).toBe(403);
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
    principal: { ...alice, roleRef: ops },
    injectedInstanceId: 'created-by',
    body: { status: 'draft' },
  });
  const path = created.headers.Location!;
  expect(created.status).toBe(201);
  expect(runtime.get('created-by')?.values.status).toBe('draft');
  expect(handle({ method: 'GET', path: root.path }).body.total).toBe(1);
  const removed = handle({
    method: 'DELETE',
    path,
    principal: alice,
    headers: { 'If-Match': created.headers.etag },
  });
  expect(removed.status).toBe(204);
  expect(handle({ method: 'GET', path, principal: alice }).status).toBe(404);
  expect(handle({ method: 'GET', path: root.path }).body.total).toBe(0);
});

it('isolates evidence even for callers with the same role and filters before HAL totals', () => {
  const document = createProcurementModel();
  const sign = createPaymentStory().steps[0]!;
  const routes = buildDeliveryRoutes(document);
  const role = sign.actorRef;
  const signRoute = routes.find(({ purpose }) => purpose === 'sign')!;
  for (const route of routes) {
    if (route.entityRef !== signRoute.entityRef || route.method !== 'GET')
      continue;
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
  const principal = { ...alice, roleRef: role };
  const create = (actor: string, quantity: number) =>
    handle({
      method: 'POST',
      path: signRoute.path,
      principal: { ...principal, actor },
      body: { quantity },
    });
  const first = create('alice', 2);
  const other = create('bob', 3);
  expect(first.status).toBe(201);
  expect(other.status).toBe(201);
  const get = (path: string) => handle({ method: 'GET', path, principal });
  expect(get(first.headers.Location!).status).toBe(200);
  expect(get(`${first.headers.Location}?quantity=3`).status).toBe(404);
  expect(get(`${other.headers.Location}?readerId=bob`).status).toBe(403);
  expect(get(signRoute.path).body.total).toBe(1);
  expect(get(`${signRoute.path}?quantity=3`).body.total).toBe(0);
});
