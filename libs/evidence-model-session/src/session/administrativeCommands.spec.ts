import {
  createPaymentSource,
  createProcurementModel,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import { authoredStories, issuanceFacts } from '@evidence/model-core';
import type { Assumption, DisputePlayback } from '@evidence/schema';
import { expect, it } from 'vitest';
import { previewFlowRename } from '../operators/renameFlow.js';
import { applyHostPlan as apply } from '../testing/applyHostPlan.js';
import { replayStory } from '../testing/replayStory.js';
import { createModelSession } from './createModelSession.js';

function paymentModel() {
  const document = createRehearsablePaymentModel();
  return { document, story: issuanceFacts(document)[0] };
}

function paymentDispute(storyId: string): DisputePlayback {
  return {
    type: 'dispute_playback',
    id: 'payment-amount',
    title: '到账金额争议',
    challengerRole: '卖方',
    claim: '到账金额是 200。',
    evidenceChain: [
      {
        stepRef: { storyId, stepId: 'confirm' },
        evidenceLabel: '到账确认',
        proofField: 'paid_minor_units',
        proofValue: 200,
        explanation: '以确认单的到账金额为准。',
      },
    ],
    verdict: '确认单记录了实际到账金额。',
    status: 'accepted',
  };
}

it('uses a newly created context as an entry and rejects two aliases of the same entry', () => {
  const session = createModelSession({ document: createProcurementModel() });
  const key = 'context.returns';
  expect(
    apply(
      session,
      {
        op: 'create',
        entity: {
          type: 'entity',
          category: 'context',
          kind: 'domain',
          key,
          name: 'Returns',
          label: '退货',
        },
      },
      {
        op: 'create',
        entity: {
          type: 'entity',
          category: 'participant',
          kind: 'thing',
          key: 'thing.returned-item',
          name: 'Returned Item',
          label: '退回商品',
          contextRef: key,
        },
      },
      { op: 'update_model_manifest', entryContextRefs: [key] },
    ).status,
  ).toBe('applied');
  const before = session.getDocument();
  const entry = before.entities.find((entity) => entity.key === key);
  if (!entry) throw new Error('Missing returns context');
  expect(before.manifest.entryContextRefs).toEqual([entry.id]);
  expect(
    apply(
      session,
      { op: 'update_model_manifest', name: '未提交的名称' },
      { op: 'update_model_manifest', entryContextRefs: [key, entry.id] },
    ),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'manifest.entryContextRefs.duplicate' }],
  });
  expect(session.getDocument()).toBe(before);
});

it('saves an explicit assumption ID without accepting its supplied status or overwriting a resolution', () => {
  const { document, story } = paymentModel();
  const session = createModelSession({ document });
  const assumption: Assumption = {
    type: 'assumption',
    id: 'payment-window',
    category: 'deadline_and_breach',
    impact: 'high',
    summary: '付款时限',
    rationale: '合同未明确付款时限。',
    currentChoice: '一小时',
    alternatives: [
      { id: 'one-day', label: '一天', businessEffect: '延后违约判断。' },
    ],
    status: 'user_confirmed',
    targetRefs: [
      { storyId: story.id, stepId: 'request', entityIds: ['request.payment'] },
    ],
  };
  expect(
    apply(session, { op: 'record_assumptions', assumptions: [assumption] })
      .status,
  ).toBe('applied');
  expect(session.getDocument().assumptions).toMatchObject([
    {
      id: assumption.id,
      status: 'ai_assumed',
      targetRefs: [{ entityIds: [story.steps[1].workObjectRef] }],
    },
  ]);
  expect(
    apply(session, {
      op: 'resolve_assumptions',
      resolutions: [
        {
          id: assumption.id,
          action: 'select_alternative',
          alternativeId: 'one-day',
        },
      ],
    }).status,
  ).toBe('applied');
  const reviewed = session.getDocument();
  expect(reviewed.assumptions).toMatchObject([
    {
      id: assumption.id,
      status: 'user_overridden',
      currentChoice: '一天',
      alternatives: [{ id: 'one-day', label: assumption.currentChoice }],
    },
  ]);
  expect(
    apply(session, { op: 'record_assumptions', assumptions: [assumption] }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'operator.rejected' }],
  });
  expect(session.getDocument()).toBe(reviewed);
});

it('only accepts a dispute when an explicit review can corroborate its saved proof', () => {
  const { document, story } = paymentModel();
  const session = createModelSession({ document });
  const dispute = paymentDispute(story.id);
  const mismatched = {
    ...dispute,
    evidenceChain: [{ ...dispute.evidenceChain[0], proofValue: 300 }],
  };
  expect(
    apply(session, { op: 'upsert_dispute_playbacks', disputes: [mismatched] })
      .status,
  ).toBe('applied');
  const review = {
    op: 'review_dispute',
    id: dispute.id,
    status: 'accepted',
  } as const;
  expect(apply(session, review)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'operator.rejected' }],
  });
  expect(session.getDocument().disputes).toMatchObject([
    { id: dispute.id, status: 'pending_review' },
  ]);
  expect(
    apply(session, { op: 'upsert_dispute_playbacks', disputes: [dispute] })
      .status,
  ).toBe('applied');
  // Even if the decision appears first, it must check the final story values.
  const [source] = authoredStories(session.getDocument());
  const confirm = source.scenes[0].steps[2];
  if (confirm.kind !== 'operation' || !('values' in confirm))
    throw Error('Expected payment confirmation');
  confirm.values = { ...confirm.values, paid_minor_units: 300 };
  expect(
    apply(session, review, {
      op: 'edit_story_sources',
      upsert: [source],
    }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'operator.rejected' }],
  });
  expect(
    issuanceFacts(session.getDocument())[0].steps[2].values.paid_minor_units,
  ).toBe(200);
  expect(apply(session, review).status).toBe('applied');
  expect(session.getDocument().disputes).toEqual([dispute]);
});

it('locates a missing rename target by story ID after its composition is deleted', () => {
  const document = createRehearsablePaymentModel();
  const replay = replayStory(document.stories[0]);
  document.stories.push(replay);
  const session = createModelSession({ document });
  const rename = {
    mode: 'title',
    source: { kind: 'story', id: replay.id },
    newTitle: '核对付款',
  } as const;
  session.dispatch({
    operator: 'delete_stories',
    input: { storyIds: [replay.id] },
  });
  expect(() => previewFlowRename(session.getDocument(), rename)).toThrow(
    expect.objectContaining({
      code: 'flowRename.sourceNotFound',
      target: {
        kind: 'story',
        reference: replay.id,
        path: ['rename', 'source', 'id'],
      },
    }),
  );
});

it('rejects a stale rename preview on a fresh plan and migrates accepted evidence with a renewed preview', () => {
  const { document, story } = paymentModel();
  const dispute = paymentDispute(story.id);
  document.disputes = [dispute];
  const session = createModelSession({ document });
  const rename = {
    mode: 'id',
    source: { kind: 'story', id: story.id },
    newId: 'payment-revised',
  } as const;
  const { previewRevision } = previewFlowRename(session.getDocument(), rename);
  expect(
    apply(session, { op: 'update_model_manifest', name: '付款演练' }).status,
  ).toBe('applied');
  expect(
    apply(session, { op: 'rename_flow', rename, previewRevision }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'flowRename.stalePreview' }],
  });
  const renewed = previewFlowRename(session.getDocument(), rename);
  const migrated = apply(session, {
    op: 'rename_flow',
    rename,
    previewRevision: renewed.previewRevision,
  });
  expect(migrated).toMatchObject({
    status: 'applied',
    changes: {
      createdIds: [],
      affectedIds: expect.arrayContaining([story.id, rename.newId]),
    },
  });
  expect(session.getDocument().disputes).toMatchObject([
    {
      id: dispute.id,
      status: 'accepted',
      evidenceChain: [
        { stepRef: { storyId: rename.newId, stepId: 'confirm' } },
      ],
    },
  ]);
});

it('rejects a term rename with stale wording even though the entity key still resolves', () => {
  const document = createProcurementModel();
  const story = createPaymentSource();
  document.stories.push(story);
  const contract = document.entities.find(
    ({ key }) => key === 'contract.procurement',
  );
  if (!contract) throw new Error('Missing procurement contract');
  story.title = `签署${contract.label}`;
  document.stories.push({
    ...replayStory(story),
    title: `重演${contract.label}`,
    description: `复核${contract.label}`,
  });
  const session = createModelSession({ document });
  const command = {
    op: 'rename_ubiquitous_term',
    target: { kind: 'entity', entityId: contract.key },
    previousLabel: contract.label,
    label: '采购协议',
  } as const;
  expect(apply(session, command).status).toBe('applied');
  expect(session.getDocument().stories[0]?.title).toBe('签署采购协议');
  expect(
    session.getDocument().stories.filter((s) => s.composition),
  ).toMatchObject([
    {
      title: '重演采购协议',
      description: '复核采购协议',
      scenes: [{ title: '签署采购协议' }],
    },
  ]);
  expect(apply(session, { ...command, label: '采购订单' })).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'operator.rejected' }],
  });
  expect(session.getDocument().stories[0]?.title).toBe('签署采购协议');
});

it('reports a same-contract inversion as a business rejection after resolving confirmation keys', () => {
  const session = createModelSession({ document: createProcurementModel() });
  expect(
    apply(session, {
      op: 'roleify_and_invert_dependency',
      targetConfirmationRef: 'confirmation.payment',
      providerConfirmationRef: 'confirmation.payment',
      socket: { mode: 'auto' },
    }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [
      {
        code: 'operator.rejected',
        message: expect.stringContaining('不同的合同上下文'),
      },
    ],
  });
});
