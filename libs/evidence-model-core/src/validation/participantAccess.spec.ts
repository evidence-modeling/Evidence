import { expect, it } from 'vitest';
import {
  applyStoryCatalog,
  authoredStories,
  decideParticipantRead,
  parseModelSourceFiles,
  parseSourceDocument,
  resolveParticipantAccess,
  serializeDomainModel,
  strictValidateDomainModel,
} from '../index.js';
import { queryPrograms } from '../story/operationFacts.js';
import { selectStoryPlans } from '../story/selectStoryPlans.js';
import { catalogIds, createCatalogModel } from '../testing/aggregateFixture.js';
import type { DomainModelDocument, ParticipantAccess } from '@evidence/schema';

const { chapter, publisher, admin, ops } = catalogIds;
const lookup = (doc: DomainModelDocument, id: string) => {
  const entity = doc.entities.find((item) => item.id === id);
  if (entity?.category !== 'participant') throw Error(id);
  return entity;
};
function fixture() {
  const model = createCatalogModel();
  const root = lookup(model, publisher);
  root.attributes!.push({
    name: 'expires',
    label: '到期',
    meaning: '到期时间',
    valueType: 'timestamp',
    required: false,
  });
  const item = lookup(model, chapter);
  const condition =
    "actor == entitlement.id && target.title == 'Intro' && asOf < entitlement.expires";
  item.access = [
    { operation: 'create', scope: 'own', roleRefs: [admin] },
    {
      operation: 'read',
      scope: 'authorized',
      roleRefs: [ops],
      entitlementTypeRef: publisher,
      condition,
    },
    {
      operation: 'list',
      scope: 'authorized',
      roleRefs: [ops],
      entitlementTypeRef: publisher,
      condition,
    },
  ];
  return { model, item };
}

it('checks operation, scope, actual grant type and expiration without giving writers read access', () => {
  const { model, item } = fixture();
  expect(strictValidateDomainModel(model).issues).toEqual([]);
  const resolve = (id: string) => model.entities.find((e) => e.id === id);
  const request = {
    actor: 'a',
    operation: 'read',
    roleRef: ops,
    scope: 'authorized',
    target: { id: 't', type: chapter, data: { title: 'Intro' } },
    entitlement: {
      type: publisher,
      id: 'a',
      data: { expires: '2026-10-02T00:00:00Z' },
    },
    asOf: '2026-10-01T00:00:00Z',
  } as const;
  expect(decideParticipantRead(item, request, resolve)).toBe(true);
  for (const patch of [
    { actor: 'b' },
    { roleRef: admin },
    { scope: 'public' as const },
    { entitlement: undefined },
    { entitlement: { ...request.entitlement, type: chapter } },
    { asOf: request.entitlement.data.expires },
    { asOf: undefined },
  ])
    expect(decideParticipantRead(item, { ...request, ...patch }, resolve)).toBe(
      false,
    );
  expect(decideParticipantRead(item, request, () => undefined)).toBe(false);
  expect(
    decideParticipantRead(item, { ...request, asOf: 'not a date' }, resolve),
  ).toBe(false);
  expect(
    decideParticipantRead(
      item,
      { ...request, entitlement: { ...request.entitlement, data: {} } },
      resolve,
    ),
  ).toBe(false);
  expect(resolveParticipantAccess(item, 'delete', admin)).toBeUndefined();
});

it.each([
  { operation: 'read', scope: 'public', roleRefs: [admin] },
  { operation: 'delete', scope: 'authorized', roleRefs: [ops] },
  {
    operation: 'read',
    scope: 'authorized',
    roleRefs: [ops],
    entitlementTypeRef: publisher,
  },
  {
    operation: 'list',
    scope: 'authorized',
    roleRefs: [ops],
    condition: 'target.unknown == 3',
  },
  {
    operation: 'list',
    scope: 'authorized',
    roleRefs: [ops],
    condition: 'target.title',
  },
  {
    operation: 'list',
    scope: 'authorized',
    roleRefs: [ops],
    condition: 'other.id == actor',
  },
  {
    operation: 'read',
    scope: 'authorized',
    roleRefs: [ops],
    condition: 'true',
    entitlementTypeRef: ops,
  },
  { operation: 'update', scope: 'global', roleRefs: [admin] },
  { operation: 'create', scope: 'own', roleRefs: [admin] },
  { operation: 'create', scope: 'own', roleRefs: [admin, admin] },
  { operation: 'read', scope: 'authorized', roleRefs: [ops] },
  { operation: 'read', scope: 'public' },
])('rejects conflicting or ill-typed grants: %j', (grant) => {
  const { model, item } = fixture();
  item.access!.push(grant as ParticipantAccess);
  expect(
    strictValidateDomainModel(model).issues.some((issue) =>
      issue.path.includes('.access'),
    ),
  ).toBe(true);
});

it('checks list privileges in query indexes, keeps their entitlement, and allows a 403 without it', () => {
  const { model } = fixture();
  model.stories.push({
    type: 'story',
    id: 'browse',
    title: '浏览',
    origin: 'authored',
    contextRef: catalogIds.context,
    rootEntityRef: publisher,
    inputs: { parent: publisher, grant: publisher },
    scenes: [
      {
        id: 'main',
        title: '浏览',
        steps: [
          {
            kind: 'operation',
            id: 'list',
            activity: '浏览',
            operation: { action: 'read', cardinality: 'many' },
            objectRef: chapter,
            scope: 'authorized',
            actorRef: ops,
            entitlementRef: 'input.grant',
            parentRef: 'input.parent',
          },
        ],
      },
    ],
  });
  const compiled = parseSourceDocument(model);
  const [plan] = selectStoryPlans(compiled, { rootId: 'browse' });
  expect(plan!.source).toEqual(model.stories.find(({ id }) => id === 'browse'));
  expect(plan!.rows).toMatchObject([
    {
      storyId: 'browse',
      stepId: 'list',
      contextRef: catalogIds.context,
      rootEntityRef: publisher,
      entitlementRef: 'input.grant',
      parentRef: 'input.parent',
      step: {
        objectRef: chapter,
        actorRef: ops,
        operation: 'list',
        activity: '浏览',
        scope: 'authorized',
      },
    },
  ]);
  const indexed = queryPrograms(compiled).find(({ id }) => id === 'browse')!;
  expect(indexed.steps[0]!.entitlementRef).toBe('input.grant');
  const forged = structuredClone(indexed);
  delete forged.steps[0]!.entitlementRef;
  expect(
    strictValidateDomainModel({ ...compiled, readStories: [forged] }).issues,
  ).toContainEqual(
    expect.objectContaining({ code: 'document.shape', path: '$.readStories' }),
  );
  const sources = authoredStories(compiled);
  const list = sources.find((s) => s.id === 'browse')!.scenes[0]!.steps[0]!;
  if (!('entitlementRef' in list)) throw Error('Missing list entitlement');
  delete list.entitlementRef;
  applyStoryCatalog(compiled, sources);
  expect(strictValidateDomainModel(compiled).valid).toBe(false);
  list.expect = { '$.status': 403 };
  applyStoryCatalog(compiled, sources);
  expect(strictValidateDomainModel(compiled).issues).toEqual([]);
  list.actorRef = chapter;
  applyStoryCatalog(compiled, sources);
  expect(strictValidateDomainModel(compiled).valid).toBe(false);
});

it('migrates public legacy queries without inferring permissions when loading new files', () => {
  const model = createCatalogModel();
  const root = lookup(model, publisher);
  const child = lookup(model, chapter);
  delete root.access;
  delete child.access;
  const { manifest, entities, relationships, rules } = model;
  model.stories = [
    {
      type: 'story',
      id: 'browse',
      title: '浏览',
      contextRef: catalogIds.context,
      rootEntityRef: publisher,
      inputs: { parent: publisher },
      scenes: [
        {
          id: 'main',
          title: '浏览',
          steps: [
            {
              kind: 'operation',
              id: 'list',
              activity: '浏览',
              operation: { action: 'read', cardinality: 'many' },
              objectRef: chapter,
              scope: 'public',
              actorRef: ops,
              parentRef: 'input.parent',
            },
          ],
        },
      ],
    },
  ];
  const source = {
    manifest,
    entities,
    relationships,
    rules,
    stories: model.stories,
  };
  expect(() => parseSourceDocument(source)).toThrow(/access declaration/);
  Object.assign(root, { roleRefs: [admin, ops] });
  expect(lookup(parseSourceDocument(source), chapter).access).toEqual([
    { operation: 'list', scope: 'public' },
  ]);
  expect(child.access).toBeUndefined();
});

it('migrates imported write roles once, separating global and root-owned operations and rejecting mixed sources', () => {
  const model = createCatalogModel();
  const root = lookup(model, publisher);
  delete root.access;
  Object.assign(root, { roleRefs: [admin, ops] });
  const { manifest, entities, relationships, rules } = model;
  const source = {
    manifest,
    entities,
    relationships,
    rules,
    stories: model.stories,
  };
  const imported = parseSourceDocument(source);
  const parsed = parseModelSourceFiles(serializeDomainModel(model), {
    validate: true,
  });
  expect(parsed.issues).toEqual([]);
  for (const doc of [imported, parsed.document]) {
    const result = lookup(doc, publisher);
    expect(result).not.toHaveProperty('roleRefs');
    for (const op of ['create', 'update', 'replace', 'delete'] as const) {
      expect(resolveParticipantAccess(result, op, admin)?.scope).toBe('own');
      expect(resolveParticipantAccess(result, op, ops)?.scope).toBe('global');
    }
    expect(resolveParticipantAccess(result, 'read', admin)).toBeUndefined();
  }
  root.access = [{ operation: 'read', scope: 'public' }];
  expect(() => parseSourceDocument(source)).toThrow();
  expect(
    parseModelSourceFiles(serializeDomainModel(model)).issues,
  ).toContainEqual(expect.objectContaining({ code: 'entity.shape' }));
});
