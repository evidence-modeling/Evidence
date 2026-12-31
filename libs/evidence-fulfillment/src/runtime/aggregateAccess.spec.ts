import { expect, it, vi } from 'vitest';
import { catalogIds, createCatalogModel } from '@evidence/model-core/testing';
import { createAggregateRuntime, rehearseStory } from '../index.js';

const { publisher, chapter, admin, ops, context } = catalogIds;
const asOf = '2026-01-01T00:00:00Z';
const expires = '2026-02-01T00:00:00Z';
const reader = {
  actor: 'lin',
  actingRoleRef: ops,
  scope: 'authorized',
  entitlement: { entityRef: publisher, address: ['lin'] },
  asOf,
} as const;
function membershipModel() {
  const model = createCatalogModel({
    chapter: (['list', 'read'] as const).map((operation) => ({
      operation,
      roleRefs: [ops],
      scope: 'authorized',
      entitlementTypeRef: publisher,
      condition:
        'entitlement.id == actor && entitlement.status == target.id && asOf < entitlement.expires',
    })),
  });
  model.entities
    .find((entity) => entity.id === publisher)!
    .attributes!.push({
      name: 'expires',
      label: '到期',
      meaning: '截止时间',
      valueType: 'timestamp',
      required: true,
    });
  return model;
}
const right = { type: publisher, id: 'lin', data: { status: 'one', expires } };
const first = {
  type: chapter,
  id: 'one',
  data: { title: 'Intro' },
  parentId: 'lin',
};
const second = { ...first, id: 'two' };

it('resolves current grants and targets by address for detail and list, never from request fields', () => {
  const runtime = createAggregateRuntime(membershipModel());
  runtime.seed(publisher, ['lin'], right.data);
  for (const item of [first, second])
    runtime.seed(chapter, ['lin', item.id], item.data);
  const query = {
    ...reader,
    entityRef: chapter,
    operation: 'read' as const,
    address: ['lin', 'one'],
  };
  expect(runtime.execute(query)).toMatchObject({ status: 200, id: 'one' });
  expect(
    runtime.list(chapter, ['lin'], reader)?.map((item) => item.instanceId),
  ).toEqual(['one']);
  for (const patch of [
    { actor: '' },
    { actor: 'other' },
    { actingRoleRef: admin },
    { asOf: expires },
    { asOf: undefined },
    { entitlement: undefined, values: right.data },
    { scope: 'public' as const },
    { entitlement: { ...reader.entitlement, address: ['missing'] } },
    { address: ['lin', 'two'], values: { id: 'one' } },
  ])
    expect(runtime.execute({ ...query, ...patch })).toMatchObject({
      status: 403,
    });
  const current = runtime.inspect(publisher, ['lin']);
  if (!current.ok) throw Error(current.code);
  expect(
    runtime.execute({
      operation: 'update',
      entityRef: publisher,
      address: ['lin'],
      actingRoleRef: ops,
      actor: 'manager',
      asOf,
      ifMatch: current.etag,
      values: { status: 'two' },
    }),
  ).toMatchObject({ status: 200 });
  expect(
    runtime.execute({
      ...query,
      address: ['lin', 'two'],
      asOf: '2025-12-31T00:00:00Z',
    }),
  ).toMatchObject({ status: 403 });
  expect(runtime.execute(query)).toMatchObject({ status: 403 });
  expect(
    runtime.list(chapter, ['lin'], reader)?.map((item) => item.instanceId),
  ).toEqual(['two']);
});

it('does not promote a writer to a reader, infer ownership from role, or conflate global and own writes', () => {
  const model = createCatalogModel({
    publisher: [{ operation: 'list', scope: 'own', roleRefs: [admin] }],
  });
  const runtime = createAggregateRuntime(model);
  const command = {
    entityRef: publisher,
    address: [],
    actingRoleRef: ops,
    actor: 'lin',
    values: { status: 'draft' },
    operation: 'create' as const,
  };
  const first = runtime.execute(command);
  if (!first.ok) throw Error(first.code);
  runtime.execute({ ...command, actor: 'other' });
  expect(
    runtime
      .list(publisher, [], { actor: 'lin', actingRoleRef: admin })
      ?.map((item) => item.instanceId),
  ).toEqual([first.id]);
  expect(runtime.list(publisher, [])).toBeUndefined();
  const different = {
    ...command,
    address: [first.id],
    actor: 'other',
    ifMatch: first.etag,
  };
  expect(runtime.execute({ ...different, operation: 'read' })).toMatchObject({
    status: 403,
  });
  expect(
    runtime.execute({
      ...different,
      operation: 'update',
      actingRoleRef: admin,
    }),
  ).toMatchObject({ status: 403 });
  expect(runtime.execute({ ...different, operation: 'update' })).toMatchObject({
    status: 200,
  });
  const root = model.entities.find((e) => e.id === publisher);
  if (root?.category !== 'participant') throw Error(publisher);
  root.access = [{ operation: 'create', scope: 'own', roleRefs: [ops] }];
  expect(createAggregateRuntime(model).execute(command)).toMatchObject({
    status: 403,
  });
});

it('filters each replayed row, denies missing trusted context and keeps host grants simulation-only', () => {
  const model = membershipModel();
  const inputs = { book: publisher, access: publisher, text: chapter };
  const common = {
    actorRef: ops,
    activity: '阅读',
    kind: 'operation',
    objectRef: chapter,
    scope: 'authorized',
    entitlementRef: 'input.access',
  } as const;
  model.stories.push({
    type: 'story',
    id: 'browse',
    title: '阅读',
    contextRef: context,
    rootEntityRef: publisher,
    inputs,
    scenes: [
      {
        id: 'main',
        title: '阅读',
        steps: [
          {
            ...common,
            id: 'list',
            operation: { action: 'read', cardinality: 'many' },
            parentRef: 'input.book',
          },
          {
            ...common,
            id: 'read',
            operation: { action: 'read', cardinality: 'one' },
            targetRef: 'input.text',
          },
        ],
      },
    ],
  });
  model.stories.push({
    type: 'story',
    id: 'review',
    title: '试阅',
    provenance: 'simulation',
    inputs,
    scenes: [
      {
        id: 'view',
        title: '阅读',
        steps: [
          {
            kind: 'reference',
            id: 'view',
            storyRef: 'browse',
            bindings: {
              book: 'input.book',
              access: 'input.access',
              text: 'input.text',
            },
          },
        ],
      },
    ],
  });
  const options = {
    storyId: 'browse',
    asOf,
    actors: { [ops]: 'lin' },
    inputs: { book: right, access: right, text: first },
    seeds: [second],
    canRead: () => true,
  };
  const host = vi.fn(() => true);
  const run = rehearseStory(model, { ...options, authorizeEntitlement: host });
  expect(run.gaps).toEqual([]);
  expect(run.results).toMatchObject([
    { result: [{ id: 'one' }] },
    { result: { id: 'one' } },
  ]);
  expect(host).not.toHaveBeenCalled();
  for (const patch of [
    { actors: undefined },
    { actorForStep: () => undefined, useActorSlots: true },
    { actorForStep: () => 'other' },
    { asOf: undefined },
    { asOf: expires },
    { actors: { [ops]: 'other' } },
    { canRead: () => false },
  ])
    expect(
      rehearseStory(model, { ...options, ...patch, authorizeEntitlement: host })
        .gaps,
    ).toMatchObject([{ code: 'role.forbidden' }]);
  const simulation = { ...options, storyId: 'review' };
  expect(rehearseStory(model, simulation).gaps).toMatchObject([
    { code: 'entitlement_policy_missing' },
  ]);
  expect(
    rehearseStory(model, { ...simulation, authorizeEntitlement: host }).gaps,
  ).toEqual([]);
  expect(host).toHaveBeenCalledWith(
    expect.objectContaining({
      actor: 'lin',
      simulation: { modelId: model.manifest.id, storyId: 'review' },
      target: expect.objectContaining({ id: 'one' }),
    }),
  );
  delete model.stories.find(({ id }) => id === 'review')!.provenance;
  expect(rehearseStory(model, simulation).gaps).toMatchObject([
    { code: 'entitlement_policy_missing' },
  ]);
  expect(
    rehearseStory(model, {
      ...simulation,
      asOf: expires,
      authorizeEntitlement: host,
    }).gaps,
  ).toMatchObject([{ code: 'role.forbidden' }]);
});
