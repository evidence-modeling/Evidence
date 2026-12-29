import { expect, it } from 'vitest';
import type { Assumption } from '@evidence/schema';
import type { TriageItem } from '@evidence/desktop-feature-story';
import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';
import { chooseStoryQuestion } from './storyQuestionRanking';

const discussion: WorkbenchBusinessQuestion = {
  id: 'delivery',
  fingerprint: 'v1',
  title: '履约依据',
  question: '应以哪张回单为准？',
  shortQuestion: '应以哪张回单为准？',
  answers: [],
  entityId: 'confirmation',
  entityLabel: '交付确认',
  relatedEntityIds: [],
  steps: [],
};

const assumption: Assumption = {
  type: 'assumption',
  id: 'terms',
  status: 'ai_assumed',
  category: 'deadline_and_breach',
  impact: 'high',
  summary: '确认交付时限',
  rationale: '合同尚未明确时限',
  currentChoice: '三天',
  alternatives: [{ id: 'a', label: '一周', businessEffect: '保留备货时间' }],
  targetRefs: [{ storyId: 'purchase' }],
};
const review: TriageItem = {
  flowId: 'purchase',
  flowTitle: '采购',
  sequence: 2,
  stepKey: 'purchase#delivery',
  id: 'terms',
  kind: 'assumption',
  title: assumption.summary,
};

it('prefers a high-impact decision over a discussion, and the active step over another equal-impact decision', () => {
  const active = {
    ...review,
    id: 'receipt',
    sequence: 1,
    stepKey: 'purchase#receipt',
  };
  const next = chooseStoryQuestion({
    reviews: [review, active],
    discussion,
    activeStep: 1,
    decisionFor: ({ id }) => ({ ...assumption, id }),
    canReview: () => true,
  });
  expect(next).toMatchObject({ kind: 'review', item: active });
});

it('does not replace a real optional discussion with processed, unavailable, or low-impact work', () => {
  const completed = { ...review, id: 'processed', processed: true };
  const inaccessible = { ...review, id: 'inaccessible' };
  const decisionFor = ({ id }: TriageItem): Assumption => ({
    ...assumption,
    id,
    impact: id === review.id ? 'low' : 'high',
  });
  const canReview = ({ id }: TriageItem) => id !== inaccessible.id;
  const inputs = {
    reviews: [completed, inaccessible, review],
    activeStep: 2,
    decisionFor,
    canReview,
  };
  expect(chooseStoryQuestion({ ...inputs, discussion })).toEqual({
    kind: 'discussion',
    item: discussion,
  });
  expect(
    chooseStoryQuestion({ ...inputs, discussion: undefined }),
  ).toMatchObject({ kind: 'review', item: review });
  expect(
    chooseStoryQuestion({
      ...inputs,
      reviews: [completed, inaccessible],
      discussion: undefined,
    }),
  ).toBeUndefined();
});
