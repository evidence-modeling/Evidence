import { catalogIds, createCatalogModel } from '@evidence/model-core/testing';
import type {
  DomainModelDocument,
  OperationStep,
  StoryContent,
} from '@evidence/schema';
import { expect, it } from 'vitest';
import { newReadRoleConflict } from './authoring.js';

const { context, publisher, chapter, ops, admin } = catalogIds;

function catalogWithPublisherRead() {
  const document = createCatalogModel({
    publisher: [{ operation: 'read', scope: 'own', roleRefs: [ops, admin] }],
    chapter: [
      { operation: 'list', scope: 'authorized', roleRefs: [ops, admin] },
    ],
  });
  document.stories.push({
    type: 'story',
    id: 'read.publisher',
    title: 'Read a publisher',
    origin: 'authored',
    contextRef: context,
    rootEntityRef: publisher,
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: 'Read a publisher',
        steps: [
          {
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            id: 'detail',
            activity: 'detail',
            sequence: 1,
            readKind: 'canonical_detail',
            scope: 'own',
            objectRef: publisher,
            actorRef: ops,
            deniedActorRefs: [admin],
          },
        ],
      },
    ],
  });
  return document;
}

it('checks an update actor against an explicit denial for the required owner ETag read', () => {
  const before = createCatalogModel({
    publisher: [{ operation: 'read', scope: 'own', roleRefs: [ops, admin] }],
  });
  const story = before.stories[0]!;
  const scene = story.scenes[0]!;
  const create = scene.steps[0]!;
  const update = scene.steps[2]!;
  if (update.kind !== 'operation') throw Error('Missing update');
  const query = {
    kind: 'operation',
    id: 'review',
    activity: 'review',
    operation: { action: 'read', cardinality: 'one' },
    objectRef: publisher,
    actorRef: ops,
    targetRef: create.id,
    scope: 'own',
    deniedActorRefs: [admin],
  } satisfies OperationStep;
  const withSteps = (...steps: StoryContent[]) => ({
    ...before,
    stories: [{ ...story, scenes: [{ ...scene, steps }] }],
  });
  before.stories = withSteps(create, query, {
    ...update,
    actorRef: ops,
  }).stories;
  const after = withSteps(create, query, update);
  expect(newReadRoleConflict(before, after)).toBe(true);
  expect(newReadRoleConflict(after, before)).toBe(false);
  expect(
    newReadRoleConflict(before, {
      ...createCatalogModel(),
      stories: withSteps(create, { ...query, scope: 'authorized' }, update)
        .stories,
    }),
  ).toBe(false);
});

it('detects a conflict on a newly bound collection and allows its repair while another conflict remains', () => {
  const after = catalogWithPublisherRead();
  after.stories.push({
    type: 'story',
    id: 'read.chapters',
    title: 'Read chapters of a publisher',
    origin: 'authored',
    contextRef: context,
    rootEntityRef: publisher,
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: 'Read chapters of a publisher',
        steps: [
          {
            id: 'operator',
            activity: 'operator',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'many' },
            scope: 'authorized',
            sequence: 1,
            readKind: 'contextual_collection',
            objectRef: chapter,
            actorRef: ops,
            deniedActorRefs: [admin],
          },
          {
            id: 'admin',
            activity: 'admin',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'many' },
            scope: 'authorized',
            sequence: 2,
            readKind: 'contextual_collection',
            objectRef: chapter,
            actorRef: admin,
          },
        ],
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
  expect(
    newReadRoleConflict(
      { ...before, stories: before.stories.filter((story) => !story.origin) },
      before,
    ),
  ).toBe(true);
  expect(newReadRoleConflict(before, after)).toBe(true);
  expect(newReadRoleConflict(after, before)).toBe(false);
});
