import { catalogIds, createCatalogModel } from '@evidence/model-core/testing';
import type { DomainModelDocument } from '@evidence/schema';
import { expect, it } from 'vitest';
import { newReadRoleConflict } from './authoring.js';

const { context, publisher, chapter, ops, admin } = catalogIds;

function catalogWithPublisherRead() {
  const document = createCatalogModel();
  document.readStories = [
    {
      type: 'read_story',
      id: 'read.publisher',
      title: 'Read a publisher',
      origin: 'authored',
      primaryContextRef: context,
      steps: [
        {
          id: 'detail',
          sequence: 1,
          readKind: 'canonical_detail',
          scope: 'own',
          targetEntityRef: publisher,
          actorRef: ops,
          deniedActorRefs: [admin],
        },
      ],
    },
  ];
  return document;
}

it('checks an update actor against an explicit denial for the required owner ETag read', () => {
  const before = createCatalogModel();
  const story = before.domainStories![0]!;
  const create = story.steps[0]!;
  const update = story.steps[2]!;
  const query = {
    id: 'review',
    operation: 'read' as const,
    entityRef: publisher,
    actingRoleRef: ops,
    targetStepRef: create.id,
    scope: 'own' as const,
    deniedActorRefs: [admin],
    values: {},
  };
  before.domainStories = [
    { ...story, steps: [create, query, { ...update, actingRoleRef: ops }] },
  ];
  const after = {
    ...before,
    domainStories: [{ ...story, steps: [create, query, update] }],
  };
  expect(newReadRoleConflict(before, after)).toBe(true);
  expect(newReadRoleConflict(after, before)).toBe(false);
  expect(
    newReadRoleConflict(before, {
      ...after,
      domainStories: [
        {
          ...story,
          steps: [create, { ...query, scope: 'authorized' }, update],
        },
      ],
    }),
  ).toBe(false);
});

it('detects a conflict on a newly bound collection and allows its repair while another conflict remains', () => {
  const after = catalogWithPublisherRead();
  after.readStories.push({
    type: 'read_story',
    id: 'read.chapters',
    title: 'Read chapters of a publisher',
    origin: 'authored',
    primaryContextRef: context,
    steps: [
      {
        id: 'operator',
        sequence: 1,
        readKind: 'contextual_collection',
        targetEntityRef: chapter,
        actorRef: ops,
        deniedActorRefs: [admin],
      },
      {
        id: 'admin',
        sequence: 2,
        readKind: 'contextual_collection',
        targetEntityRef: chapter,
        actorRef: admin,
      },
    ],
  });
  const before: DomainModelDocument = {
    ...after,
    relationships: after.relationships.map((edge) =>
      edge.sourceRef === chapter && edge.targetRef === publisher
        ? { ...edge, sourceCardinality: { min: 0, max: 1 } }
        : edge,
    ),
  };

  // The chapter creation and publication require an owner-scoped ETag read.
  expect(newReadRoleConflict({ ...before, readStories: [] }, before)).toBe(
    true,
  );
  expect(newReadRoleConflict(before, after)).toBe(true);
  expect(newReadRoleConflict(after, before)).toBe(false);
});
