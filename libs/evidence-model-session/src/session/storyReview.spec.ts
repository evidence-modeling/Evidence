import {
  applyStoryCatalog,
  authoredStories,
  indexStoryReview,
  projectDisputeEvidenceChain,
  strictValidateDomainModel,
} from '@evidence/model-core';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import type { DisputePlayback, Story } from '@evidence/schema';
import { expect, it } from 'vitest';
import { applyHostPlan } from '../testing/applyHostPlan.js';
import { createModelSession } from './createModelSession.js';

function splitPayments() {
  const model = createRehearsablePaymentModel();
  const [payment] = authoredStories(model);
  const inner: Story = {
    type: 'story',
    id: 'installment',
    title: '支付一期款项',
    inputs: {},
    scenes: [
      {
        id: 'pay',
        title: '付款',
        steps: [
          {
            kind: 'reference',
            id: 'inner',
            storyRef: payment!.id,
            bindings: {},
          },
        ],
      },
    ],
  };
  const split: Story = {
    type: 'story',
    id: 'split',
    title: '分期付款',
    inputs: {},
    provenance: 'simulation',
    scenes: [
      {
        id: 'payments',
        title: '首付款与尾款',
        steps: ['deposit', 'balance'].map((id) => ({
          id,
          kind: 'reference',
          storyRef: inner.id,
          bindings: {},
        })),
      },
    ],
  };
  applyStoryCatalog(model, [payment!, inner, split]);
  const link = (id: string) => ({
    storyId: split.id,
    stepId: `${id}.inner#confirm`,
  });
  model.assumptions = [
    {
      type: 'assumption',
      id: 'balance-policy',
      category: 'variation_point',
      impact: 'medium',
      summary: '尾款支付方式',
      rationale: '合同尚未约定',
      currentChoice: '转账',
      status: 'ai_assumed',
      alternatives: [{ id: 'cash', label: '现金', businessEffect: '当面支付' }],
      targetRefs: [link('balance')],
    },
  ];
  model.disputes = ['deposit', 'balance'].map(
    (id): DisputePlayback => ({
      type: 'dispute_playback',
      id: `amount-${id}`,
      title: '到账金额',
      challengerRole: '卖方',
      claim: '到账金额为 200。',
      fieldTarget: { targetStepRef: link(id), fieldName: 'paid_minor_units' },
      evidenceChain: [
        {
          stepRef: link(id),
          evidenceLabel: '到账确认',
          proofField: 'paid_minor_units',
          proofValue: 200,
          explanation: '核对到账金额。',
        },
      ],
      verdict: '已核对到账金额。',
      status: 'accepted',
    }),
  );
  return { model, split };
}

it('edits a nested activity through its exact source and rejects an ambiguous shortcut', () => {
  const { model, split } = splitPayments();
  const session = createModelSession({ document: model });
  const step = model.stories[0]!.scenes[0]!.steps[2]!;
  if (step.kind !== 'operation') throw Error('Expected confirmation operation');
  const activity = (stepId: string) => ({
    op: 'rename_ubiquitous_term' as const,
    target: { kind: 'activity' as const, storyId: split.id, stepId },
    previousLabel: step.activity,
    label: '登记付款确认',
  });
  expect(applyHostPlan(session, activity('confirm')).status).toBe('invalid');
  expect(applyHostPlan(session, activity('balance.inner#confirm')).status).toBe(
    'applied',
  );
  const saved = session.getDocument();
  expect(saved.stories[0]!.scenes[0]!.steps[2]).toMatchObject({
    id: 'confirm',
    activity: '登记付款确认',
  });
  expect(saved.stories).toContainEqual(split);
});

it('reopens only the accepted proof whose nested occurrence changed', () => {
  const { model, split } = splitPayments();
  const session = createModelSession({ document: model });
  const balance = split.scenes[0]!.steps[1]!;
  if (balance.kind !== 'reference') throw Error('Expected balance call');
  balance.overrides = {
    steps: { confirm: { values: { paid_minor_units: 350 } } },
  };
  expect(
    applyHostPlan(session, { op: 'edit_story_sources', upsert: [split] }),
  ).toMatchObject({ status: 'applied' });
  const edited = session.getDocument();
  expect(edited.disputes).toMatchObject([
    { id: 'amount-deposit', status: 'accepted' },
    { id: 'amount-balance', status: 'pending_review' },
  ]);
  const review = indexStoryReview(edited);
  expect(review.ownAssumptions(split.id, 'deposit.inner#confirm')).toEqual([]);
  expect(review.ownAssumptions(split.id, 'balance.inner#confirm')).toEqual(
    edited.assumptions,
  );
  expect(review.ownAssumptions(split.id, 'confirm')).toEqual([]);
  expect(
    projectDisputeEvidenceChain(review, edited.disputes![1]!),
  ).toMatchObject([
    { status: 'different', value: 350, provenance: 'simulation' },
  ]);
  expect(review.sampleValue('payment', 'confirm', 'paid_minor_units')).toBe(
    200,
  );
});

it.each(['confirm', 'wrong.inner#confirm', 'balance#confirm'])(
  'rejects ambiguous and nonexistent review targets: %s',
  (stepId) => {
    const { model } = splitPayments();
    model.assumptions![0]!.targetRefs[0]!.stepId = stepId;
    model.disputes![0]!.fieldTarget!.targetStepRef.stepId = stepId;
    model.disputes![1]!.evidenceChain[0]!.stepRef.stepId = stepId;
    const { issues } = strictValidateDomainModel(model);
    expect(
      issues
        .filter(({ code }) => code === 'story.reviewReference')
        .map(({ path }) => path),
    ).toEqual([
      'assumptions[0].targetRefs[0].stepId',
      'disputes[0].fieldTarget.targetStepRef.stepId',
      'disputes[1].evidenceChain[0].stepRef.stepId',
    ]);
  },
);

it('allows a whole story target and a unique unqualified operation', () => {
  const { model } = splitPayments();
  model.assumptions![0]!.targetRefs = [
    { storyId: 'split' },
    { storyId: 'installment', stepId: 'confirm' },
  ];
  expect(strictValidateDomainModel(model).issues).toEqual([]);
  const review = indexStoryReview(model);
  expect(review.ownAssumptions('split', 'deposit.inner#request')).toEqual(
    model.assumptions,
  );
  expect(review.ownAssumptions('installment', 'inner#confirm')).toEqual(
    model.assumptions,
  );
  expect(review.ownAssumptions('installment', 'inner#request')).toEqual([]);
});
