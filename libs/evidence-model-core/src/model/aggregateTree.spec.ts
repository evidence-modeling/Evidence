import { expect, it } from 'vitest';
import { strictValidateDomainModel } from '../validation/strictValidate.js';
import { createCatalogModel, catalogIds } from '../testing/aggregateFixture.js';
import { aggregateTree } from './aggregateTree.js';

it('inherits the root owner role and keeps global roles separate', () => {
  const document = createCatalogModel();
  expect(strictValidateDomainModel(document).issues).toEqual([]);
  const { publisher, chapter, ops, admin } = catalogIds;
  expect(aggregateTree(document).get(chapter)).toMatchObject({
    path: [publisher, chapter],
    ownerRoleRefs: [admin],
    globalRoleRefs: [ops],
  });
});

it('uses the single required local party as the owner of a Thing root', () => {
  const document = createCatalogModel();
  const { publisher, chapter, admin, context } = catalogIds;
  const root = document.entities.find(({ id }) => id === publisher)!;
  if (root.category !== 'participant')
    throw new Error('Expected a participant');
  const party = '12345678-1234-4234-8234-123456789006';
  root.kind = 'thing';
  root.key = 'thing.catalog';
  document.entities.push({
    type: 'entity',
    id: party,
    key: 'party.owner',
    category: 'participant',
    kind: 'party',
    name: 'Catalog Owner',
    label: '目录所有人',
    contextRef: context,
  });
  document.relationships.find(({ kind }) => kind === 'plays_role')!.sourceRef =
    party;
  const ownership = {
    type: 'relationship',
    id: 'owned-by',
    kind: 'references',
    sourceRef: publisher,
    targetRef: party,
    label: '归属',
    targetCardinality: { min: 1, max: 1 },
  } as const;
  document.relationships.push(ownership);
  expect(strictValidateDomainModel(document).issues).toEqual([]);
  expect(aggregateTree(document).get(chapter)?.ownerRoleRefs).toEqual([admin]);

  document.relationships.pop();
  expect(
    strictValidateDomainModel(document).issues.map(({ code }) => code),
  ).toContain('entity.roleRefs.foreign');
});

it('validates aggregate derivation scope, caller inputs and explicit clocks', () => {
  const document = createCatalogModel();
  const { publisher, chapter, context } = catalogIds;
  const root = document.entities.find(({ id }) => id === publisher)!;
  root.attributes!.push({
    name: 'computed_at',
    label: 'Computed at',
    meaning: 'Business clock at the write',
    required: true,
    valueType: 'timestamp',
    derivedByRuleRef: 'rule.computed-at',
  });
  document.rules.push({
    type: 'rule',
    id: 'rule.computed-at',
    kind: 'derivation',
    label: 'Computed at',
    description: 'Use the current business clock.',
    contextRef: context,
    bindings: {
      chapters: { ref: chapter, cardinality: 'many' },
      now: { type: 'timestamp' },
    },
    expression: 'now',
    resultType: 'timestamp',
    target: { entityRef: publisher, attribute: 'computed_at' },
  });
  const [create, , release] = document.stories[0]!.scenes[0]!.steps;
  if (
    create?.kind !== 'operation' ||
    !('values' in create) ||
    !create.values ||
    release?.kind !== 'operation'
  )
    throw Error('Expected publication operations');
  const asOf = '2026-12-01T00:00:00Z';
  create.values.computed_at = asOf;
  expect(strictValidateDomainModel(document).issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        code: 'rule.binding.noSource',
        path: 'rules[2].bindings.chapters',
      }),
      expect.objectContaining({
        code: 'domainStory.invalid',
        path: 'stories[0].scenes[0].steps[0].values.computed_at',
      }),
      expect.objectContaining({
        code: 'domainStory.invalid',
        path: 'stories[0].scenes[0].steps[0].asOf',
      }),
    ]),
  );
  delete document.rules[2]!.bindings.chapters;
  delete create.values.computed_at;
  create.asOf = asOf;
  release.asOf = asOf;
  expect(strictValidateDomainModel(document).issues).toEqual([]);
});

it('rejects an inaccessible child, the wrong parent and a role outside the aggregate', () => {
  const document = createCatalogModel();
  const child = document.stories[0]!.scenes[0]!.steps[1]!;
  if (child.kind !== 'operation' || !('parentRef' in child))
    throw Error('Expected a child creation');
  child.parentRef = 'release';
  child.actorRef = catalogIds.ops;
  expect(strictValidateDomainModel(document).issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        code: 'domainStory.invalid',
        path: 'stories[0].scenes[0].steps[1].actorRef',
      }),
      expect.objectContaining({
        code: 'domainStory.invalid',
        path: 'stories[0].scenes[0].steps[1].parentRef',
      }),
    ]),
  );
  document.relationships.shift();
  expect(
    strictValidateDomainModel(document).issues.map((issue) => issue.code),
  ).toContain('entity.domainHierarchy.unrooted');
});
