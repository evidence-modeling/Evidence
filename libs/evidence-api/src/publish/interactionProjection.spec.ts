import {
  createProcurementModel,
  createPaymentSource,
  evidenceScene,
} from '@evidence/model-core/testing';
import {
  problemCategories,
  problemCodes,
  workspaceConfigSchema,
} from '@evidence/delivery-contracts';
import { rootLinks } from '../hypermedia/discovery.js';
import { buildDelivery } from '../projection/projector.js';
import { allowedCallerRoleRefs } from '../projection/addressing.js';
import {
  interactionProjection,
  transitionsByRequest,
} from './interactionProjection.js';
import { releaseFilesOf } from './releaseFiles.js';

function publicationModel() {
  const model = createProcurementModel();
  const story = createPaymentSource();
  model.stories.push(story);
  const product = model.entities.find((e) => e.key === 'thing.product');
  if (!product || product.category !== 'participant')
    throw new Error('Missing product');
  product.access = [{ operation: 'list', scope: 'public' }];
  model.stories.push({
    type: 'story',
    inputs: {},
    id: 'read.catalog',
    title: '查阅商品',
    origin: 'authored',
    contextRef: product.contextRef,
    scenes: [
      {
        id: 'main',
        title: '查阅商品',
        steps: [
          {
            id: 'list',
            sequence: 1,
            actorRef: evidenceScene(story).steps[0]!.actorRef,
            kind: 'operation',
            activity: 'list',
            operation: { action: 'read', cardinality: 'many' },
            objectRef: product.id,
            scope: 'public',
            readKind: 'top_level_collection',
          },
        ],
      },
    ],
  });
  return model;
}

it('publishes only story operations, with distinct root relations, public reads and an exhaustive problem catalog', () => {
  const model = publicationModel();
  const { delivery } = workspaceConfigSchema.parse({
    delivery: { auth: { publicReadContexts: ['domain'] } },
  });
  const bundle = buildDelivery(model, delivery);
  const map = interactionProjection(bundle);
  const published = releaseFilesOf(bundle).find(
    (file) => file.path === 'interaction-map.json',
  )!;
  expect(JSON.parse(published.content)).toEqual(map);
  expect(map.problems).toEqual(
    problemCodes.map((code) => ({
      code,
      category: problemCategories[code],
    })),
  );
  expect(map.roles.find((r) => r.roleRef === 'anonymous')?.operations).toEqual(
    expect.arrayContaining([expect.objectContaining({ method: 'GET' })]),
  );
  for (const role of map.roles) {
    const links = rootLinks(bundle.routes, delivery.hypermedia, role.roleRef);
    if (role.roleRef === 'anonymous') expect(role.entryRels).toEqual([]);
    else
      expect(role.entryRels).toEqual(
        Object.keys(links)
          .filter((rel) => rel.startsWith('ev:'))
          .sort(),
      );
    for (const op of role.operations) {
      expect(
        bundle.openapi.paths[op.path]?.[op.method === 'GET' ? 'get' : 'post']
          ?.operationId,
      ).toBe(op.operationId);
      if (role.roleRef === 'anonymous') expect(op.method).toBe('GET');
    }
  }
  const hidden = buildDelivery(model, {
    ...delivery,
    hypermedia: { ...delivery.hypermedia, exposeApiRoot: false },
  });
  const selected = interactionProjection(hidden);
  expect(selected.roles.flatMap((role) => role.entryRels)).toEqual([]);
  expect(new Set(selected.resources.map((r) => r.entityRef))).toEqual(
    new Set(hidden.routes.map((route) => route.entityRef)),
  );
});

it.each([
  { scheme: 'none' },
  { scheme: 'bearer', publicReadContexts: ['domain'] },
  { scheme: 'bearer', publicReadContexts: ['domain', 'contract'] },
])('limits anonymous discovery under auth policy %j', (auth) => {
  const model = publicationModel();
  const { delivery } = workspaceConfigSchema.parse({
    delivery: { auth },
  });
  const bundle = buildDelivery(model, delivery);
  const anonymous = interactionProjection(bundle).roles.find(
    (role) => role.roleRef === 'anonymous',
  )!;
  const links = rootLinks(bundle.routes, delivery.hypermedia);
  expect(anonymous.entryRels).toEqual(
    bundle.openapi.paths['/']?.get?.security?.length
      ? []
      : Object.keys(links)
          .filter((rel) => rel.startsWith('ev:'))
          .sort(),
  );
  expect(anonymous.operations.map((op) => op.operationId)).toEqual(
    bundle.routes
      .filter(
        (route) =>
          route.requiresAuth === false &&
          allowedCallerRoleRefs(route).length === 0,
      )
      .map((route) => route.operationId),
  );
});

it('keeps denied domain reads out of anonymous discovery in a public context', () => {
  const model = publicationModel();
  const story = model.stories.find((s) => s.id === 'read.catalog')!;
  const query = story.scenes[0]!.steps[0]!;
  if (!('scope' in query)) throw new Error('Missing catalog query');
  query.scope = 'authorized';
  const product = model.entities.find((e) => e.id === query.objectRef);
  if (product?.category !== 'participant') throw new Error('Missing product');
  product.access = [
    {
      operation: 'list',
      scope: 'authorized',
      roleRefs: [query.actorRef],
    },
  ];
  query.deniedActorRefs = [evidenceScene(model.stories[0]!).steps[1]!.actorRef];
  const { delivery } = workspaceConfigSchema.parse({
    delivery: { auth: { publicReadContexts: ['domain'] } },
  });
  const bundle = buildDelivery(model, delivery);
  const route = bundle.routes.find((r) =>
    r.activatedByStories?.includes(story.id),
  )!;
  expect(route.requiresAuth).toBe(true);
  expect(route.allowedPartyRoleRefs).toEqual([query.actorRef]);
  const anonymous = interactionProjection(bundle).roles.find(
    (r) => r.roleRef === 'anonymous',
  );
  expect(anonymous?.operations.map((op) => op.operationId) ?? []).not.toContain(
    route.operationId,
  );
});

it('uses the confirmation request for writes and the trigger subject for deadlines', () => {
  const bundle = buildDelivery(publicationModel());
  const route = bundle.routes.find(({ method }) => method === 'POST')!;
  const subjectRef = route.entityRef;
  const requestRef = 'request';
  const rule = {
    expression: 'true',
    bindings: {},
    resultType: 'bool' as const,
  };
  const transitions = transitionsByRequest(
    new Map([
      [
        subjectRef,
        [
          {
            ...route,
            rules: [
              {
                ...rule,
                id: 'write',
                kind: 'completion',
                trigger: { event: 'on_write', subjectRef, requestRef },
              },
              {
                ...rule,
                id: 'deadline',
                kind: 'breach',
                trigger: { event: 'on_deadline', subjectRef },
              },
              {
                ...rule,
                id: 'missing-request',
                kind: 'completion',
                trigger: { event: 'on_write', subjectRef },
              },
            ],
          },
        ],
      ],
    ]),
  );
  expect([...transitions.values()].flat()).toEqual([
    {
      requestRef,
      from: 'open',
      to: 'completed',
      event: 'on_write',
      ruleRef: 'write',
      operationIds: [route.operationId],
    },
    {
      requestRef: subjectRef,
      from: 'open',
      to: 'breached',
      event: 'on_deadline',
      ruleRef: 'deadline',
      operationIds: [],
    },
  ]);
});
