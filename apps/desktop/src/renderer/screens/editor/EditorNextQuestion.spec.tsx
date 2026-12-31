import { fireEvent, render, screen, within } from '@testing-library/react';
import { storyFlow } from '@evidence/desktop-testing/story';
import { expect, it, vi } from 'vitest';
import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';
import { EditorNextQuestion } from './EditorNextQuestion';

it('shows one concise question, opens the full discussion, and removes the preview after deferral', () => {
  const flow = storyFlow();
  const question: WorkbenchBusinessQuestion = {
    id: 'dead_end_request:delivery',
    fingerprint: 'v1',
    title: '履约请求未记录异常处置',
    entityId: 'delivery',
    entityLabel: '交付请求',
    relatedEntityIds: [],
    steps: [],
    answers: [],
    shortQuestion: '交付逾期如何处理？',
    question: '「交付请求」超过约定期限仍未履行时，双方如何处理？',
  };
  const inquiries = {
    discussionBlocked: false,
    nextStoryDiscussion: question,
    openBusinessQuestion: vi.fn(() => true),
    deferBusinessQuestion: vi.fn(async () => true),
  };
  const props = {
    surfaces: {
      canvasLens: 'business' as const,
      stageView: { kind: 'story' as const, flowId: flow.flowId },
      activeFlowStep: 1,
    },
    stage: { activeStory: flow },
    triage: {
      storyTriage: undefined,
      decisionFor: vi.fn(),
      canReview: vi.fn(),
      deferReviewReminder: vi.fn(),
      openTriageInbox: vi.fn(),
    },
    reviews: { openTriageItem: vi.fn() },
    inquiries,
  };
  const { rerender } = render(<EditorNextQuestion {...props} />);
  const preview = within(
    screen.getByRole('region', { name: '接下来可以核对' }),
  );
  expect(preview.getByText(question.shortQuestion)).toBeVisible();
  expect(preview.queryByText(question.question)).toBeNull();
  fireEvent.click(preview.getByRole('button', { name: '继续讨论' }));
  expect(inquiries.openBusinessQuestion).toHaveBeenCalledWith(question);
  fireEvent.click(preview.getByRole('button', { name: '稍后讨论' }));
  expect(inquiries.deferBusinessQuestion).toHaveBeenCalledWith(question);
  rerender(
    <EditorNextQuestion
      {...props}
      inquiries={{ ...inquiries, nextStoryDiscussion: undefined }}
    />,
  );
  expect(screen.queryByRole('region', { name: '接下来可以核对' })).toBeNull();
});
