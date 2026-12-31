import { assert, expect, it } from 'vitest';
import { compileSource } from '@evidence/compiler';
import { authoredStories, upsertStoryComposition } from '@evidence/model-core';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import {
  applyModelPatches,
  createModelSession,
  type ModelSession,
} from '@evidence/model-session';
import { previewFlowRename } from '@evidence/model-session/contracts';
import type { Assumption, DisputePlayback } from '@evidence/schema';

const scope = { contexts: 'all', createContexts: true } as const;
function prepare(session: ModelSession, source: string) {
  const result = compileSource(source, {
    model: session.getDocument(),
    base: session.version(),
    scope,
  });
  if (result.status !== 'ready') throw Error(JSON.stringify(result));
  return session.preparePlan(result.plan, scope);
}

function prepared(session: ModelSession, source: string) {
  const result = prepare(session, source);
  if (result.status !== 'prepared') throw Error(JSON.stringify(result));
  return result;
}

it('points at the offending EML step, not the last edit of the same story', () => {
  const session = createModelSession({
    document: createRehearsablePaymentModel(),
  });
  const result = prepare(
    session,
    `const s = FindStory("正常付款")
  ChangeStep(s.sign,{remove:["quantity"]})
ChangeStep(s.confirm,{values:{paidMinorUnits:300}})`,
  );
  expect(result).toMatchObject({
    status: 'invalid',
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        code: 'story.input.required',
        origin: { kind: 'eml', line: 2, column: 3 },
      }),
    ]),
  });
  expect(session.canUndo()).toBe(false);
});

it('locates a broken journey at the removal of its root, not an unrelated later rename', () => {
  const document = createRehearsablePaymentModel();
  upsertStoryComposition(document, {
    type: 'journey',
    id: 'journey.payment',
    title: '付款旅程',
    rootStoryId: 'payment',
    roleBindings: [],
    prerequisiteBindings: [],
  });
  const session = createModelSession({ document });
  const candidate = prepare(
    session,
    `  Remove(FindStory("正常付款"))
Change(FindParty("卖方销售"),{label:"销售代表"})`,
  );
  expect(candidate).toMatchObject({
    status: 'invalid',
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        code: 'operator.rejected',
        message: expect.stringContaining('journey.payment#root'),
        origin: { kind: 'eml', line: 1, column: 3 },
      }),
    ]),
  });
  expect(session.getDocument()).toBe(document);
  expect(session.canUndo()).toBe(false);
});

const target = { storyId: 'payment', stepId: 'confirm' };
const assumption: Assumption = {
  type: 'assumption',
  id: 'payment.deadline',
  status: 'ai_assumed',
  category: 'deadline_and_breach',
  impact: 'high',
  summary: '付款完成时间',
  rationale: '合同未约定完成口径',
  currentChoice: '以确认时间为准',
  alternatives: [
    { id: 'request', label: '以请求时间为准', businessEffect: '提前认定付款' },
  ],
  targetRefs: [target],
};
const dispute: DisputePlayback = {
  type: 'dispute_playback',
  id: 'payment.late',
  status: 'pending_review',
  title: '是否逾期',
  challengerRole: '卖方',
  claim: '付款超过期限',
  fieldTarget: { targetStepRef: target, fieldName: 'asOf' },
  evidenceChain: [
    {
      stepRef: target,
      evidenceLabel: '付款确认',
      proofField: 'asOf',
      explanation: '按确认时间判断',
    },
  ],
  verdict: '按时付款',
};
const record = `const paid = Step(FindStory("正常付款"), "confirm")
Assume(paid, {category:"deadline_and_breach",impact:"high",summary:"付款完成时间",
  rationale:"合同未约定完成口径",currentChoice:"以确认时间为准",
  alternatives:[{id:"request",label:"以请求时间为准",businessEffect:"提前认定付款"}]})
Dispute(paid, {title:"是否逾期",challengerRole:"卖方",claim:"付款超过期限",field:"asOf",
  evidence:[{step:paid,evidenceLabel:"付款确认",field:"asOf",explanation:"按确认时间判断"}],
  verdict:"按时付款"})`;

it('records the same pending reviews but undoes an EML publication as a unit and operator edits individually', () => {
  const document = createRehearsablePaymentModel();
  const manual = createModelSession({ document });
  const eml = createModelSession({ document });
  const first = manual.dispatch({
    operator: 'record_assumptions',
    input: { assumptions: [{ ...assumption, status: 'user_confirmed' }] },
  });
  expect(first.transaction?.createdIds).toEqual([assumption.id]);
  const second = manual.dispatch({
    operator: 'upsert_dispute_playbacks',
    input: { disputes: [{ ...dispute, status: 'accepted' }] },
  });
  expect(second.transaction?.createdIds).toEqual([dispute.id]);
  expect(second.document).toEqual({
    ...document,
    assumptions: [assumption],
    disputes: [dispute],
  });

  const candidate = prepared(eml, record);
  expect(eml.getDocument()).toEqual(document);
  expect(eml.canUndo()).toBe(false);
  candidate.publish('review', '登记付款口径与争议');
  const published = eml.getDocument();
  // EML allocates fresh review IDs; operators address records by caller-supplied ID.
  expect(published).toEqual({
    ...second.document,
    assumptions: [{ ...assumption, id: expect.any(String) }],
    disputes: [{ ...dispute, id: expect.any(String) }],
  });
  expect(eml.undo()).toBe(true);
  expect(eml.getDocument()).toEqual(document);
  expect(eml.redo()).toBe(true);
  expect(eml.getDocument()).toEqual(published);
  expect(manual.undo()).toBe(true);
  expect(manual.getDocument()).toEqual({
    ...document,
    assumptions: [assumption],
  });
  expect(manual.undo()).toBe(true);
  expect(manual.getDocument()).toEqual(document);
});

it('keeps review receipts distinct from the final diff and rolls back a failed decision batch', () => {
  const document = createRehearsablePaymentModel();
  const session = createModelSession({ document });
  const recorded = session.dispatch({
    operator: 'record_assumptions',
    input: { assumptions: [assumption] },
  });
  expect(recorded.result.createdIds).toEqual([assumption.id]);
  const updated = session.dispatch({
    operator: 'record_assumptions',
    input: { assumptions: [{ ...assumption, currentChoice: '确认后一天' }] },
  });
  expect(updated.result.createdIds).toEqual([]);
  expect(updated.transaction?.affectedIds).toEqual([assumption.id]);
  const before = session.version();
  const confirm = { id: assumption.id, action: 'confirm' } as const;
  expect(() =>
    session.dispatch({
      operator: 'resolve_assumptions',
      input: { resolutions: [confirm, { ...confirm, id: 'absent' }] },
    }),
  ).toThrow('已不存在');
  expect(session.version()).toEqual(before);
  expect(session.getDocument()).toBe(updated.document);
  expect(session.getCheckpoints()).toEqual([]);
  const resolved = session.dispatch({
    operator: 'resolve_assumptions',
    input: { resolutions: [confirm] },
  });
  assert.isNotNull(resolved.transaction);
  expect(resolved.result.createdIds).toEqual([]);
  expect(resolved.document.assumptions?.[0].status).toBe('user_confirmed');
  expect(
    applyModelPatches(resolved.document, resolved.transaction.inversePatches),
  ).toEqual(updated.document);
  expect(session.getCheckpoints()).toHaveLength(1);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(updated.document);
  expect(session.redo()).toBe(true);
  expect(session.getDocument()).toBe(resolved.document);
});

it('rejects a dispute decision against unsupported proof without publishing a checkpoint', () => {
  const session = createModelSession({
    document: createRehearsablePaymentModel(),
  });
  const recorded = session.dispatch({
    operator: 'upsert_dispute_playbacks',
    input: {
      disputes: [
        {
          ...dispute,
          evidenceChain: [
            { ...dispute.evidenceChain[0], proofValue: '2026-01-01T00:45:00Z' },
          ],
        },
      ],
    },
  });
  expect(recorded.result.createdIds).toEqual([dispute.id]);
  expect(() =>
    session.dispatch({
      operator: 'review_dispute',
      input: { id: dispute.id, status: 'accepted' },
    }),
  ).toThrow('凭证');
  expect(session.getDocument()).toBe(recorded.document);
  expect(session.getCheckpoints()).toEqual([]);
  const reviewed = session.dispatch({
    operator: 'review_dispute',
    input: { id: dispute.id, status: 'gap_reported' },
  });
  expect(reviewed.result.createdIds).toEqual([]);
  expect(reviewed.document.disputes?.[0].status).toBe('gap_reported');
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(recorded.document);
});

it('preserves a human decision on a repeated EML proposal and rejects a manual batch that overwrites it', () => {
  const session = createModelSession({
    document: createRehearsablePaymentModel(),
  });
  const initial = prepared(session, record);
  initial.publish('first', '登记付款口径');
  const id = session.getDocument().assumptions?.[0]?.id;
  assert.isDefined(id);
  const stale = prepared(session, record);
  const { document: confirmed } = session.dispatch({
    operator: 'resolve_assumptions',
    input: { resolutions: [{ id, action: 'confirm' }] },
  });
  const version = session.version();
  expect(() => stale.publish('stale', '过期提案')).toThrow(
    expect.objectContaining({ code: 'transaction.stale' }),
  );
  expect(() =>
    session.dispatch({
      operator: 'record_assumptions',
      input: { assumptions: [assumption, { ...assumption, id }] },
    }),
  ).toThrow('已审阅的业务口径');
  expect(session.version()).toEqual(version);
  expect(session.getDocument()).toEqual(confirmed);

  const repeated = prepared(session, record);
  repeated.publish('second', '再次登记');
  const items = session.getDocument().assumptions;
  assert.isDefined(items);
  expect(items).toEqual([
    { ...assumption, id, status: 'user_confirmed' },
    { ...assumption, id: expect.any(String) },
  ]);
  expect(items[1].id).not.toBe(id);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toEqual(confirmed);
});

it('keeps accepted proof on title edits via either path and migrates its references on an operator ID change', () => {
  const document = createRehearsablePaymentModel();
  document.disputes = [{ ...dispute, status: 'accepted' }];
  const manual = createModelSession({ document });
  const eml = createModelSession({ document });
  const source = { kind: 'story', id: 'payment' } as const;
  const rename = { source, mode: 'title', newTitle: '按期付款' } as const;
  const { previewRevision } = previewFlowRename(document, rename);
  const edited = manual.dispatch({
    operator: 'rename_flow',
    input: { rename, previewRevision },
  });
  const candidate = prepared(
    eml,
    'Change(FindStory("正常付款"),{label:"按期付款"})',
  );
  expect(candidate.document.stories[0].title).toBe('按期付款');
  expect(candidate.document.disputes).toEqual(document.disputes);
  expect(candidate.document).toEqual(edited.document);

  const move = { source, mode: 'id', newId: 'settlement' } as const;
  const preview = previewFlowRename(edited.document, move);
  const moved = manual.dispatch({
    operator: 'rename_flow',
    input: { rename: move, previewRevision: preview.previewRevision },
  });
  const step = { ...target, storyId: move.newId };
  expect(moved.document.disputes).toMatchObject([
    {
      status: 'accepted',
      fieldTarget: { targetStepRef: step },
      evidenceChain: [{ stepRef: step }],
    },
  ]);
  expect(moved.transaction?.createdIds).toEqual([]);
  expect(manual.undo()).toBe(true);
  expect(manual.getDocument()).toEqual(edited.document);
});

it('reopens the same accepted dispute on either path when the proof timestamp changes', () => {
  const document = createRehearsablePaymentModel();
  document.disputes = [{ ...dispute, status: 'accepted' }];
  const manual = createModelSession({ document });
  const eml = createModelSession({ document });
  const asOf = '2026-01-01T00:45:00Z';
  const source = authoredStories(document).find(
    (s) => s.id === target.storyId,
  )!;
  const proof = source.scenes[0]!.steps.find((s) => s.id === target.stepId)!;
  if (proof.kind !== 'operation') throw Error('Missing receipt');
  proof.asOf = asOf;
  const edited = manual.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [source] } },
  });
  const candidate = prepared(
    eml,
    `ChangeStep(Step(FindStory("正常付款"),"confirm"),{asOf:"${asOf}"})`,
  );
  expect(candidate.document.stories[0].scenes[0]!.steps).toContainEqual(
    expect.objectContaining({ id: target.stepId, asOf }),
  );
  expect(candidate.document.disputes).toEqual([dispute]);
  expect(candidate.document).toEqual(edited.document);
  expect(eml.getDocument().disputes).toEqual(document.disputes);
  expect(manual.undo()).toBe(true);
  expect(manual.getDocument()).toEqual(document);
});

it('traces each broken target in the same review to its own removal', () => {
  const document = createRehearsablePaymentModel();
  document.stories.push({
    ...document.stories[0]!,
    id: 'other',
    title: '另一笔付款',
  });
  document.assumptions = [
    { ...assumption, targetRefs: [target, { ...target, storyId: 'other' }] },
  ];
  const session = createModelSession({ document });
  const result = prepare(
    session,
    `Remove(FindStory("正常付款"))
Remove(FindStory("另一笔付款"))
Change(FindParty("卖方销售"),{label:"销售代表"})`,
  );
  assert(result.status === 'invalid');
  expect(
    result.diagnostics
      .filter(({ code }) => code === 'story.reviewReference')
      .map(({ origin, message }) => ({ origin, message })),
  ).toEqual([
    {
      origin: { kind: 'eml', line: 1, column: 1 },
      message: expect.stringContaining("'payment'"),
    },
    {
      origin: { kind: 'eml', line: 2, column: 1 },
      message: expect.stringContaining("'other'"),
    },
  ]);
  expect(session.canUndo()).toBe(false);
  expect(session.getDocument()).toBe(document);
});

it('rejects dangling EML review targets while story deletion recycles only reviews of the removed story', () => {
  const document = createRehearsablePaymentModel();
  const other = { ...document.stories[0], id: 'other', title: '另一笔付款' };
  document.stories.push(other);
  const survivor = { ...target, storyId: other.id };
  document.assumptions = [{ ...assumption, targetRefs: [target, survivor] }];
  document.disputes = [dispute];
  const session = createModelSession({ document });
  const result = prepare(
    session,
    `Remove(FindStory("正常付款"))
Change(FindParty("卖方销售"),{label:"销售代表"})`,
  );
  expect(result).toMatchObject({
    status: 'invalid',
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        code: 'story.reviewReference',
        origin: { kind: 'eml', line: 1, column: 1 },
      }),
    ]),
  });
  expect(session.getDocument()).toEqual(document);
  expect(session.canUndo()).toBe(false);
  const removed = session.dispatch({
    operator: 'delete_stories',
    input: { storyIds: ['payment'] },
  });
  expect(removed.document).toEqual({
    ...document,
    stories: [other],
    assumptions: [{ ...assumption, targetRefs: [survivor] }],
    disputes: [],
  });
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toEqual(document);
});
