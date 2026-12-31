import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { localDiscussions } from '../../../main/localDiscussions';
import { installDesktopApi } from '@evidence/desktop-testing/desktopApi';
import {
  deriveWorkbenchBusinessQuestions,
  type WorkbenchBusinessQuestion,
} from '@evidence/desktop-feature-delivery';
import { createDomainGraph, resolveStoryTraces } from '@evidence/model-core';
import {
  createRehearsablePaymentModel,
  issueScene,
} from '@evidence/model-core/testing';
import { discoveryClueFingerprint } from './discoveryClue';
import { createDesktopArchitectureFixture } from '@evidence/desktop-testing';
import {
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

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'evidence-discussions-'));
  const store = localDiscussions(directory);
  const api = installDesktopApi();
  vi.spyOn(api.projects, 'discussion').mockImplementation(
    async (root, command) => store.process(root, model, command),
  );
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  localStorage.removeItem(key);
  localStorage.removeItem(reminderKey);
});

it('Q06 reopens a retained clue for new evidence, not a renamed story, and keeps its history', async () => {
  const document = createRehearsablePaymentModel();
  const story = document.stories[0]!;
  const sign = issueScene(story).steps[0]!;
  const target = {
    kind: 'call',
    storyId: story.id,
    stepRef: `${story.id}#${sign.id}`,
    entityId: sign.objectRef,
    fieldKey: 'quantity',
  } as const;
  const fingerprint = () =>
    discoveryClueFingerprint(
      target,
      createDomainGraph(document),
      resolveStoryTraces(document),
    );
  const initial = fingerprint()!;
  const { result, rerender } = renderHook(
    ({ basis }) =>
      useBusinessDiscussions(
        [],
        root,
        model,
        () => true,
        () => basis,
      ),
    {
      initialProps: { basis: fingerprint() },
    },
  );
  await waitFor(() => expect(result.current.ready).toBe(true));
  await act(async () => {
    await result.current.retain({
      origin: 'statement',
      question: '这一笔订了多少？',
      quote: '这一笔订了多少？',
      impact: '核对数量',
      target,
      fingerprint: initial,
    });
  });
  const first = result.current.pending[0]!;
  await act(async () => {
    await result.current.answer(first, '合同上写了两件');
  });
  story.title += '（更名）';
  rerender({ basis: fingerprint() });
  expect(result.current.answered).toMatchObject([
    { id: first.id, fingerprint: initial },
  ]);
  story.provenance = 'simulation';
  rerender({ basis: fingerprint() });
  expect(result.current.pending).toMatchObject([
    { id: first.id, fingerprint: expect.not.stringMatching(initial) },
  ]);
  delete story.provenance;
  sign.values.quantity = 7;
  rerender({ basis: fingerprint() });
  expect(result.current.answered).toEqual([]);
  expect(result.current.pending).toMatchObject([
    { id: first.id, fingerprint: expect.not.stringMatching(initial) },
  ]);
  act(() => {
    result.current.start(result.current.pending[0]!);
  });
  expect(result.current.previous?.text).toBe('合同上写了两件');
  document.stories = [];
  rerender({ basis: fingerprint() });
  expect(result.current.pending).toMatchObject([
    { id: first.id, unavailable: true },
  ]);
});

it('reopens a material change without carrying forward a prior answer or deferral', async () => {
  const open = (item: WorkbenchBusinessQuestion) =>
    renderHook(({ item }) => useBusinessDiscussions([item], root, model), {
      initialProps: { item },
    });
  const first = open(question);
  await waitFor(() => expect(first.result.current.ready).toBe(true));
  await act(async () => {
    await first.result.current.postpone(question);
  });
  expect(first.result.current.pending).toMatchObject([]);
  expect(first.result.current.later).toMatchObject([question]);
  first.unmount();

  const reopened = open(question);
  await waitFor(() => expect(reopened.result.current.ready).toBe(true));
  act(() => {
    reopened.result.current.start(question, 'receipt');
  });
  expect(reopened.result.current.answerDraft).toBe('以交付回单为准');
  expect(reopened.result.current.later).toMatchObject([question]);
  await act(async () => {
    await reopened.result.current.answer(
      question,
      '  先查两方签署的交付回单  ',
    );
  });
  expect(reopened.result.current.pending).toMatchObject([]);
  expect(reopened.result.current.answered).toMatchObject([question]);
  act(() => {
    reopened.result.current.start(question);
  });
  expect(reopened.result.current.answerDraft).toBe(
    '  先查两方签署的交付回单  ',
  );

  const changed = { ...question, fingerprint: 'request-v2' };
  reopened.rerender({ item: changed });
  expect(reopened.result.current.pending).toMatchObject([changed]);
  expect(reopened.result.current.answered).toMatchObject([]);
  expect(reopened.result.current.active).toBeUndefined();
  await act(async () => {
    await reopened.result.current.answer(question, '过时的回答');
  });
  expect(reopened.result.current.pending).toMatchObject([changed]);
});

it('EX11 preserves legacy answers across unrelated edits and reopens only the changed request in its own contract', async () => {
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
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.answered).toMatchObject([purchase]);
  expect(result.current.pending).toMatchObject([other]);
  await act(async () => {
    await result.current.postpone(other);
  });
  document.entities.find(({ key }) => key === 'thing.inventory')!.label =
    '库存目录';
  rerender();
  expect(result.current.answered).toMatchObject([purchase]);
  expect(result.current.later).toMatchObject([other]);
  document.rules[0]!.expression =
    'confirmation.confirmed_at < request.expired_at';
  rerender();
  expect(result.current.later).toMatchObject([other]);
  expect(result.current.pending).toMatchObject([{ id: purchase.id }]);
  const changed = result.current.pending[0]!;
  act(() => {
    result.current.start(changed);
  });
  expect(result.current.previous?.text).toBe(text);
  expect(result.current.answerDraft).toBeUndefined();
  await act(async () => {
    await result.current.postpone(changed);
  });
  expect(localStorage.getItem(key)).toBeNull();
  expect(
    (
      await window.evidenceAPI.projects.discussion(root, { kind: 'read' })
    ).snapshot.decisions.some((entry) => entry.text === text),
  ).toBe(true);
});

it('does not replace unreadable history when the user tries to record an answer', async () => {
  const truncated = '[{"id":"prior"';
  localStorage.setItem(key, truncated);
  const { result } = renderHook(() =>
    useBusinessDiscussions([question], root, model),
  );
  await waitFor(() => expect(result.current.error).toContain('无法读取'));
  await act(async () => {
    expect(await result.current.answer(question, '继续履约')).toBe(false);
  });
  expect(localStorage.getItem(key)).toBe(truncated);
  expect(result.current.pending).toMatchObject([question]);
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
  expect(discussion.result.current.pending).toMatchObject([
    { ...question, ...item },
  ]);
});

it('keeps the newer answer when a stale window saves', async () => {
  const writer = renderHook(() =>
    useBusinessDiscussions([question], root, model),
  );
  await waitFor(() => expect(writer.result.current.ready).toBe(true));
  await act(async () => {
    await writer.result.current.answer(question, '原回答');
  });
  const reader = renderHook(() =>
    useBusinessDiscussions([question], root, model),
  );
  await waitFor(() => expect(reader.result.current.ready).toBe(true));
  act(() => {
    reader.result.current.start(question);
  });
  await act(async () => {
    await writer.result.current.answer(question, '另一窗口的新回答');
  });
  expect(reader.result.current.answerDraft).toBe('原回答');
  await act(async () => {
    expect(await reader.result.current.answer(question, '旧窗口中的草稿')).toBe(
      false,
    );
  });
  expect(reader.result.current.activeConflict).toBe(true);
  act(() => {
    reader.result.current.start(question);
  });
  expect(reader.result.current.answerDraft).toBe('另一窗口的新回答');
});
