import { synthesizeReadStories } from '@evidence/api/delivery';
import type { ChangeCommand } from '@evidence/model-core/change-plan';
import {
  catalogIds,
  createCatalogModel,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import {
  createModelSession,
  createReadStorySynthesizer,
} from '@evidence/model-session';
import type { DomainModelDocument } from '@evidence/schema';
import { expect, it } from 'vitest';
import { newReadRoleConflict } from './authoring.js';

const { context, publisher, chapter, ops, admin } = catalogIds;

function editPayment(
  document: DomainModelDocument,
  ...commands: ChangeCommand[]
) {
  const session = createModelSession({
    document,
    maintainReads: createReadStorySynthesizer(synthesizeReadStories),
  });
  const result = session.applyPlan(
    {
      base: session.version(),
      reads: [],
      writes: [],
      affectedFlows: [],
      requiredDecisions: [],
      commands: commands.map((command) => ({
        command,
        origin: { kind: 'ui', action: command.op },
      })),
    },
    { contexts: 'all', createContexts: true, allowHostCommands: true },
  );
  expect(result).toMatchObject({ status: 'applied' });
  return session.getDocument().readStories;
}

it('refreshes companion source references while applying a description', () => {
  const model = createRehearsablePaymentModel();
  model.readStories = synthesizeReadStories(model);
  const story = structuredClone(model.stories[0]!);
  const read = model.readStories.find((read) =>
    read.steps.some((s) => s.sourceStepRef === 'payment#confirm'),
  )!;
  story.steps[2]!.id = 'receipt';
  const saved = editPayment(
    model,
    { op: 'story', story },
    {
      op: 'describe_flow',
      type: 'read_story',
      id: read.id,
      description: '查验付款回执',
    },
  );
  expect(saved.find(({ id }) => id === read.id)).toMatchObject({
    description: '查验付款回执',
    steps: expect.arrayContaining([
      expect.objectContaining({ sourceStepRef: 'payment#receipt' }),
    ]),
  });
});

it('keeps the surviving projected routes when deleting a promoted read during a story edit', () => {
  const model = createRehearsablePaymentModel();
  const generated = synthesizeReadStories(model)[0]!;
  const step = generated.steps.find((s) => s.readKind === 'canonical_detail')!;
  const promoted = {
    ...generated,
    origin: 'authored' as const,
    steps: [{ ...step, sequence: 1 }],
  };
  model.readStories = [promoted];
  model.readStories = synthesizeReadStories(model);
  const survivor = model.readStories.find(
    ({ id }) => id === `${promoted.id}-2`,
  )!;
  const story = { ...model.stories[0]!, title: '修订后的付款' };
  const saved = editPayment(
    model,
    { op: 'story', story },
    { op: 'delete_flows', storyIds: [promoted.id] },
  );
  expect(saved.map((read) => read.id)).not.toContain(promoted.id);
  expect(saved.find(({ id }) => id === survivor.id)).toMatchObject({
    title: expect.stringContaining(story.title),
    steps: survivor.steps,
  });
});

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
