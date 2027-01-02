import { expect, it } from 'vitest';
import {
  resolveOperationSemantics,
  storyOperation,
  tryResolveOperationSemantics,
} from '../../src/story/operationSemantics.js';
import { StoryOperationSchema } from '@evidence/schema';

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
