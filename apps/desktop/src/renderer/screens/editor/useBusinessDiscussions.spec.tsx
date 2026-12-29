import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';
import {
  recommendBusinessQuestion,
  useBusinessDiscussions,
  useReviewReminders,
} from './useBusinessDiscussions';

const question: WorkbenchBusinessQuestion = {
  id: 'missing_fulfillment_confirmation:request',
  fingerprint: 'request-v1',
  title: '履约完成依据',
  question: '如何确认已履行？',
  shortQuestion: '如何确认已履行？',
  answers: [{ id: 'receipt', label: '以交付回单为准' }],
  entityId: 'request',
  entityLabel: '交付请求',
  relatedEntityIds: [],
  steps: [],
};
const root = '/test/business-questions';
const model = 'test-model';
const key = `evidence.businessDiscussions.v1:${JSON.stringify([root, model])}`;
const reminderKey = `evidence.reviewReminders.v1:${JSON.stringify([root, model])}`;

afterEach(() => {
  localStorage.removeItem(key);
  localStorage.removeItem(reminderKey);
});

it('reopens a material change without carrying forward a prior answer or deferral', () => {
  const open = (item: WorkbenchBusinessQuestion) =>
    renderHook(({ item }) => useBusinessDiscussions([item], root, model), {
      initialProps: { item },
    });
  const first = open(question);
  act(() => {
    first.result.current.postpone(question);
  });
  expect(first.result.current.pending).toEqual([]);
  expect(first.result.current.later).toEqual([question]);
  first.unmount();

  const reopened = open(question);
  act(() => {
    reopened.result.current.start(question, 'receipt');
  });
  expect(reopened.result.current.answerDraft).toBe('以交付回单为准');
  expect(reopened.result.current.later).toEqual([question]);
  act(() => {
    reopened.result.current.answer(question, '  先查两方签署的交付回单  ');
  });
  expect(reopened.result.current.pending).toEqual([]);
  expect(reopened.result.current.answered).toEqual([question]);
  act(() => {
    reopened.result.current.start(question);
  });
  expect(reopened.result.current.answerDraft).toBe('先查两方签署的交付回单');

  const changed = { ...question, fingerprint: 'request-v2' };
  reopened.rerender({ item: changed });
  expect(reopened.result.current.pending).toEqual([changed]);
  expect(reopened.result.current.answered).toEqual([]);
  expect(reopened.result.current.active).toBeUndefined();
  act(() => {
    reopened.result.current.answer(question, '过时的回答');
  });
  expect(reopened.result.current.pending).toEqual([changed]);
});

it('recommends only questions grounded in the selected story and its exact step occurrence', () => {
  const step = {
    storyId: 'purchase',
    storyTitle: '采购',
    entityId: 'request',
    stepId: 'proof',
    stepRef: 'purchase#proof',
    sequence: 1,
  };
  const storyQuestion = { ...question, id: 'authored-step', steps: [step] };
  const wrongJourney = {
    ...question,
    id: 'wrong-gap',
    gap: { id: 'gap', flowId: 'other-journey', stepRef: 'repeat#proof' },
    steps: [step],
  };
  const matchingJourney = {
    ...wrongJourney,
    id: 'matching-gap',
    gap: { ...wrongJourney.gap, flowId: 'journey' },
  };
  const focus = {
    flowId: 'journey',
    occurrence: 'repeat#proof',
    stepRef: step.stepRef,
    storySteps: new Set([step.stepRef]),
    entityId: question.entityId,
    storyOnly: true,
  };
  expect(
    recommendBusinessQuestion(
      [wrongJourney, question, storyQuestion, matchingJourney],
      focus,
    ),
  ).toBe(matchingJourney);
  expect(
    recommendBusinessQuestion([wrongJourney, question, storyQuestion], focus),
  ).toBe(storyQuestion);
  expect(
    recommendBusinessQuestion([wrongJourney, question], focus),
  ).toBeUndefined();
});

it('preserves a paused review reminder across reopening without recording an answer or covering changed evidence', () => {
  const item = { id: 'assumption', fingerprint: 'v1' };
  const first = renderHook(() => useReviewReminders(root, model));
  act(() => expect(first.result.current.postpone(item)).toBe(true));
  first.unmount();
  const reopened = renderHook(() => useReviewReminders(root, model));
  expect(
    reopened.result.current.postponed(item.id, () => item.fingerprint),
  ).toBe(true);
  expect(reopened.result.current.postponed(item.id, () => 'v2')).toBe(false);
  const discussion = renderHook(() =>
    useBusinessDiscussions([{ ...question, ...item }], root, model),
  );
  expect(discussion.result.current.pending).toEqual([{ ...question, ...item }]);
});

it.each([true, false])(
  'keeps the newer answer when a stale dialog saves (storage event delivered: %s)',
  (delivered) => {
    const writer = renderHook(() =>
      useBusinessDiscussions([question], root, model),
    );
    act(() => {
      writer.result.current.start(question);
    });
    act(() => {
      writer.result.current.answer(question, '原回答');
    });

    const reader = renderHook(() =>
      useBusinessDiscussions([question], root, model),
    );
    act(() => {
      reader.result.current.start(question);
    });
    expect(reader.result.current.answerDraft).toBe('原回答');

    act(() => {
      writer.result.current.start(question);
    });
    act(() => {
      writer.result.current.answer(question, '另一窗口的新回答');
    });
    if (delivered) {
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', { key }));
      });
      expect(reader.result.current.activeConflict).toBe(true);
    }
    expect(reader.result.current.answerDraft).toBe('原回答');
    act(() => {
      expect(reader.result.current.answer(question, '旧窗口中的草稿')).toBe(
        false,
      );
    });
    expect(reader.result.current.activeConflict).toBe(true);
    act(() => {
      reader.result.current.dismiss();
    });
    act(() => {
      reader.result.current.start(question);
    });
    expect(reader.result.current.activeConflict).toBe(false);
    expect(reader.result.current.answerDraft).toBe('另一窗口的新回答');
  },
);
