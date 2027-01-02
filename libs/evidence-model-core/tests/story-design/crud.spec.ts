import { expect, it } from 'vitest';
import {
  isEvidenceCreation,
  resolveOperationSemantics,
  storyOperation,
  tryResolveOperationSemantics,
} from '../../src/story/operationSemantics.js';
import {
  StoryOperationSchema,
  type EntityAST,
  type OperationStep,
} from '@evidence/schema';
import { resolveStep } from '../../src/story/storyOperations.js';
import { createRehearsablePaymentModel } from '../../src/testing/modelFixture.js';

it.each([
  ['participant', 'create', { action: 'create' }],
  ['evidence', 'create', { action: 'create' }],
  ['participant', 'update', { action: 'update', mode: 'partial' }],
  ['participant', 'replace', { action: 'update', mode: 'full' }],
  ['participant', 'delete', { action: 'delete' }],
  ['participant', 'read', { action: 'read', cardinality: 'one' }],
  ['participant', 'list', { action: 'read', cardinality: 'many' }],
  ['evidence', 'read', { action: 'read', cardinality: 'one' }],
  ['evidence', 'list', { action: 'read', cardinality: 'many' }],
] as const)(
  'resolves %s %s without losing cardinality or write mode',
  (category, method, input) => {
    expect(
      resolveOperationSemantics(category, StoryOperationSchema.parse(input)),
    ).toBe(method);
    expect(storyOperation(method)).toEqual(input);
  },
);

it('allows an evidence role to stand in for evidence creation but not retrieval or mutation', () => {
  const slot = { category: 'role', kind: 'evidence' } as const;
  expect(resolveOperationSemantics(slot, { action: 'create' })).toBe('create');
  for (const method of ['read', 'list', 'update', 'replace', 'delete'] as const)
    expect(
      tryResolveOperationSemantics(slot, storyOperation(method)),
    ).toBeUndefined();
  expect(() =>
    resolveOperationSemantics(
      { category: 'role', kind: 'party' },
      { action: 'create' },
    ),
  ).toThrow('role');
});

it('resolves a credential role as evidence creation without aggregate fields', () => {
  const model = createRehearsablePaymentModel();
  const source = model.stories[0]!.scenes[0]!.steps[0];
  if (source?.kind !== 'operation') throw Error('Expected an operation');
  const actor = model.entities.find((entity) => entity.id === source.actorRef);
  if (actor?.category !== 'role') throw Error('Expected a role');
  const slot = { ...actor, kind: 'evidence' } as const;
  const nodes = new Map<string, EntityAST>([[slot.id, slot]]);
  const create = {
    kind: 'operation',
    id: 'issue',
    actorRef: actor.id,
    activity: 'Issue the credential',
    actorSlot: 'primary',
    parentRef: 'previous',
    objectRef: slot.id,
    operation: { action: 'create' },
  } satisfies OperationStep;
  const step = resolveStep(nodes, create);
  expect(isEvidenceCreation(step)).toBe(true);
  expect(step).toEqual({
    id: create.id,
    actorRef: create.actorRef,
    activity: create.activity,
    operation: 'create',
    objectRef: slot.id,
    objectKind: 'evidence',
  });
  const common = {
    kind: create.kind,
    id: 'use',
    actorRef: create.actorRef,
    activity: 'Use the credential',
    objectRef: slot.id,
  };
  const invalid: OperationStep[] = [
    {
      ...common,
      operation: { action: 'read', cardinality: 'one' },
      scope: 'public',
    },
    {
      ...common,
      operation: { action: 'read', cardinality: 'many' },
      scope: 'public',
    },
    {
      ...common,
      operation: { action: 'update', mode: 'partial' },
      targetRef: create.id,
    },
    {
      ...common,
      operation: { action: 'update', mode: 'full' },
      targetRef: create.id,
    },
    { ...common, operation: { action: 'delete' }, targetRef: create.id },
  ];
  for (const step of invalid)
    expect(() => resolveStep(nodes, step)).toThrow(
      `Cannot ${step.operation.action} a role node`,
    );
});

it('rejects invalid targets, ambiguous updates and unbounded query shapes', () => {
  for (const target of ['role', 'context'] as const) {
    for (const method of [
      'create',
      'read',
      'list',
      'update',
      'replace',
      'delete',
    ] as const)
      expect(() =>
        resolveOperationSemantics(target, storyOperation(method)),
      ).toThrow(target);
  }
  for (const method of ['update', 'replace', 'delete'] as const)
    expect(() =>
      resolveOperationSemantics('evidence', storyOperation(method)),
    ).toThrow('evidence');
  for (const action of [
    { action: 'read' },
    { action: 'update' },
    { action: 'create', mode: 'full' },
    { action: 'list' },
  ])
    expect(StoryOperationSchema.safeParse(action).success).toBe(false);
});
