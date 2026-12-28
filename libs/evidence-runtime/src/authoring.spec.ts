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
          targetEntityRef: publisher,
          actorRef: ops,
          deniedActorRefs: [admin],
        },
      ],
    },
  ];
  return document;
}

it('detects a lifecycle actor change to a denied role on the same read', () => {
  const before = catalogWithPublisherRead();
  const story = before.domainStories![0]!;
  const create = story.steps[0]!;
  before.domainStories = [{ ...story, steps: [create] }];

  const after = {
    ...before,
    domainStories: [{ ...story, steps: [{ ...create, actingRoleRef: admin }] }],
  };

  expect(newReadRoleConflict(before, after)).toBe(true);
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

  // The catalog lifecycle already grants the admin access to the publisher.
  expect(newReadRoleConflict({ ...before, readStories: [] }, before)).toBe(
    true,
  );
  expect(newReadRoleConflict(before, after)).toBe(true);
  expect(newReadRoleConflict(after, before)).toBe(false);
});
