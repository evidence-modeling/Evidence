import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import {
  deriveWorkbenchBusinessQuestions,
  type WorkbenchBusinessQuestion,
} from '@evidence/desktop-feature-delivery';
import { createDomainGraph } from '@evidence/model-core';
import { createDesktopArchitectureFixture } from '@evidence/desktop-testing';
import {
  recommendBusinessQuestion,
  useBusinessDiscussions,
  useReviewReminders,
} from './useBusinessDiscussions';

const question: WorkbenchBusinessQuestion = {
  id: 'dead_end_request:request',
  fingerprint: 'request-v1',
  title: '履约请求未记录异常处置',
  question: '未交付时如何处理？',
  shortQuestion: '未交付时如何处理？',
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

it('EX11 preserves legacy answers across unrelated edits and reopens only the changed request in its own contract', () => {
  const document = createDesktopArchitectureFixture();
  const carrier = document.entities.find(
    ({ key }) => key === 'request.carriage',
  )!;
  carrier.label = '交付请求';
  const questions = () =>
    deriveWorkbenchBusinessQuestions(createDomainGraph(document));
  const items = questions();
  const purchase = items.find(({ entityId }) => entityId !== carrier.id)!;
  const other = items.find(({ entityId }) => entityId === carrier.id)!;
  const text = '采购合同下到期后继续履约';
  localStorage.setItem(
    key,
    JSON.stringify([
      {
        id: purchase.id,
        fingerprint: purchase.legacyFingerprint,
        decision: 'answered',
        text,
      },
    ]),
  );
  const { result, rerender } = renderHook(() =>
    useBusinessDiscussions(questions(), root, model),
  );
  expect(result.current.answered).toEqual([purchase]);
  expect(result.current.pending).toEqual([other]);
  act(() => {
    result.current.postpone(other);
  });
  document.entities.find(({ key }) => key === 'thing.inventory')!.label =
    '库存目录';
  rerender();
  expect(result.current.answered).toEqual([purchase]);
  expect(result.current.later).toEqual([other]);
  document.rules[0]!.expression =
    'confirmation.confirmed_at < request.expired_at';
  rerender();
  expect(result.current.later).toEqual([other]);
  expect(result.current.pending).toMatchObject([{ id: purchase.id }]);
  const changed = result.current.pending[0]!;
  act(() => {
    result.current.start(changed);
  });
  expect(result.current.previous?.text).toBe(text);
  expect(result.current.answerDraft).toBeUndefined();
  act(() => {
    result.current.postpone(changed);
  });
  expect(localStorage.getItem(key)).toContain(text);
});

it('does not replace unreadable history when the user tries to record an answer', () => {
  const truncated = '[{"id":"prior"';
  localStorage.setItem(key, truncated);
  const { result } = renderHook(() =>
    useBusinessDiscussions([question], root, model),
  );
  act(() => {
    expect(result.current.answer(question, '继续履约')).toBe(false);
  });
  expect(localStorage.getItem(key)).toBe(truncated);
  expect(result.current.pending).toEqual([question]);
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
  const other = {
    ...storyQuestion,
    id: 'other',
    steps: [{ ...step, stepRef: 'other#proof' }],
  };
  const focus = {
    flowId: 'journey',
    stepRef: step.stepRef,
    storySteps: new Set([step.stepRef]),
    entityId: question.entityId,
    storyOnly: true,
  };
  expect(
    recommendBusinessQuestion([other, question, storyQuestion], focus),
  ).toBe(storyQuestion);
  expect(recommendBusinessQuestion([other, question], focus)).toBeUndefined();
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
