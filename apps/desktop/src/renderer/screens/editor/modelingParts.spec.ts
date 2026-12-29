import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import { expect, it } from 'vitest';
import { projectModelingTurn } from './modelingParts';
import { summarizeModelingTurn } from './useModelingConversation';

const base = { revision: 8, digest: 'a'.repeat(64) };
const savedBase = { revision: 9, digest: 'b'.repeat(64) };
const common = { version: 1 as const, taskId: 'task', turnId: 'turn', base };

function checked(sequence: number, operationId: string) {
  return {
    ...common,
    kind: 'draft.checked' as const,
    sequence,
    operationId,
    diff: [],
    impact: [],
    gaps: [],
    requiredApprovals: [],
  };
}

function committed(sequence: number, operationId: string) {
  return {
    ...common,
    base: savedBase,
    kind: 'model.committed' as const,
    sequence,
    operationId,
    checkpoint: { kind: 'checkpoint' as const, id: operationId },
    changes: [{ kind: 'entity' as const, id: 'business-object' }],
    checks: [],
  };
}

function project(events: ModelingWorkbenchEvent[]) {
  return projectModelingTurn(
    summarizeModelingTurn(events),
    events,
    false,
    false,
    false,
  );
}

it('keeps independent writes, approvals and prechecks after a verified publication', () => {
  const unknown = {
    ...common,
    kind: 'task.blocked' as const,
    sequence: 1,
    reason: 'unknown' as const,
    operationRef: { kind: 'operation' as const, id: 'uncertain-write' },
  };
  const approval = {
    ...unknown,
    operationRef: undefined,
    sequence: 2,
    reason: 'approval' as const,
    operationId: 'awaiting-approval',
    proposal: {
      proposalRef: { kind: 'proposal' as const, id: 'proposal' },
      operationId: 'awaiting-approval',
      digest: 'c'.repeat(64),
      expires: 1,
      base,
      diff: [],
      impact: [],
    },
  };
  const projected = project([
    unknown,
    approval,
    checked(3, 'published'),
    checked(4, 'preview-only'),
    committed(5, 'published'),
    {
      ...common,
      sequence: 6,
      kind: 'task.finished',
      status: 'completed',
      saved: true,
      verified: false,
    },
  ]);
  expect(projected.presentation.task).toBe('waiting');
  expect(projected.blockers).toEqual([unknown, approval]);
  expect(projected.receipts).toMatchObject([
    { kind: 'precheck', operationId: 'preview-only', unknown: false },
    {
      kind: 'save',
      operationId: 'published',
      preview: { operationId: 'published' },
    },
  ]);
  expect(projected.content).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'data-recovery', data: 0 }),
      expect.objectContaining({ type: 'data-approval', data: 1 }),
    ]),
  );
});

it('preserves partial saves and unknown writes after restoring a cancelled turn', () => {
  const unknown = {
    ...common,
    base: savedBase,
    kind: 'task.blocked' as const,
    sequence: 2,
    reason: 'unknown' as const,
    operationRef: { kind: 'operation' as const, id: 'verify-original' },
  };
  const restored: ModelingWorkbenchEvent[] = [
    committed(1, 'first'),
    unknown,
    {
      ...common,
      base: savedBase,
      sequence: 3,
      kind: 'task.finished',
      status: 'cancelled',
      saved: true,
      verified: false,
    },
  ];
  const before = project(restored);
  expect(before.presentation.task).toBe('cancelled');
  expect(before.saved).toBe(true);
  expect(before.blocked).toEqual(unknown);
  const recovered = project([
    ...restored,
    {
      ...committed(4, 'verify-original'),
      base: { revision: 10, digest: 'd'.repeat(64) },
    },
    {
      ...common,
      sequence: 5,
      kind: 'task.finished',
      status: 'completed',
      saved: true,
      verified: false,
    },
  ]);
  expect(recovered.presentation.task).toBe('cancelled');
  expect(recovered.blockers).toEqual([]);
  expect(recovered.receipts).toMatchObject([
    { kind: 'save', operationId: 'first' },
    { kind: 'save', operationId: 'verify-original' },
  ]);
  expect(recovered.content.some(({ type }) => type === 'data-outcome')).toBe(
    true,
  );
});

it('drops only the abandoned staged apply when cancelling after an independent precheck', () => {
  const projected = project([
    checked(1, 'preview-only'),
    checked(2, 'abandoned-candidate'),
    {
      ...common,
      kind: 'task.activity',
      sequence: 3,
      activityId: 'staged',
      phase: 'tool',
      label: '提交变更',
      toolName: 'execute',
      view: 'apply',
      operationId: 'abandoned-candidate',
      status: 'completed',
      outcome: 'previewed',
    },
    {
      ...common,
      sequence: 4,
      kind: 'task.finished',
      status: 'cancelled',
      saved: false,
      verified: false,
    },
  ]);
  expect(projected.receipts).toMatchObject([
    { kind: 'precheck', operationId: 'preview-only' },
  ]);
  expect(projected.presentation.activityResults.get('staged')).toMatchObject({
    write: 'cancelled',
  });
  expect(projected.saved).toBe(false);
});

it('keeps failed invalid answers actionable without turning them into success', () => {
  const blocked = {
    ...common,
    kind: 'task.blocked' as const,
    sequence: 1,
    reason: 'failed' as const,
    code: 'invalid_answer',
  };
  const projected = project([
    blocked,
    {
      ...common,
      kind: 'task.finished' as const,
      sequence: 2,
      status: 'failed' as const,
      saved: false,
      verified: false,
      answer: '请补充交付期限。',
      unresolved: ['交付期限'],
      candidates: ['2026-12-31', '待确认'],
    },
  ]);
  expect(projected.finished?.status).toBe('failed');
  expect(projected.presentation.task).toBe('interrupted');
  expect(projected.blocked).toEqual(blocked);
  expect(projected.content).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'data-questions' }),
    ]),
  );
});

it('keeps a legacy unlinked invalid record without claiming another operation repaired it', () => {
  const invalid = {
    ...common,
    kind: 'task.activity',
    sequence: 2,
    activityId: 'unlinked',
    phase: 'tool',
    label: '修正工作稿',
    toolName: 'execute',
    view: 'repair',
    outcome: 'invalid',
    status: 'failed',
  } as const;
  const projected = project([
    {
      ...common,
      kind: 'task.blocked',
      sequence: 1,
      reason: 'invalid',
      operationId: 'old-attempt',
    },
    invalid,
    checked(3, 'different-operation'),
    committed(4, 'different-operation'),
    {
      ...common,
      sequence: 5,
      kind: 'task.finished',
      status: 'completed',
      saved: true,
      verified: false,
    },
  ]);
  expect(projected.history).toEqual([invalid]);
  expect(projected.presentation.activityResults.has('unlinked')).toBe(false);
  expect(projected.blockers).toEqual([]);
});
it('does not promote a checked draft to a save or apply a replay to another model digest', () => {
  const precheckOnly = project([
    checked(1, 'preflight'),
    {
      ...common,
      sequence: 2,
      kind: 'task.finished',
      status: 'completed',
      saved: false,
      verified: false,
    },
  ]);
  expect(precheckOnly.saved).toBe(false);
  expect(precheckOnly.receipts).toMatchObject([
    { kind: 'precheck', operationId: 'preflight' },
  ]);

  const replay = {
    ...common,
    base: savedBase,
    kind: 'rehearsal.finished' as const,
    mode: 'replay' as const,
    passed: false,
    compiledCount: 1,
    totalCount: 2,
    gaps: [{ code: 'missing.review', message: '没有验收记录。' }],
    sequence: 2,
  };
  const projected = project([
    committed(1, 'publication'),
    replay,
    {
      ...replay,
      sequence: 3,
      passed: true,
      compiledCount: 2,
      gaps: [],
      base: { ...savedBase, digest: 'c'.repeat(64) },
    },
  ]);
  expect(projected.receipts).toMatchObject([
    { kind: 'save', replays: [replay] },
    { kind: 'replay', rehearsal: { passed: true } },
  ]);
});
