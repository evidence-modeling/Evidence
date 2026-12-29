import { fireEvent, render, screen, within } from '@testing-library/react';
import { storyFlow } from '@evidence/desktop-testing/story';
import { expect, it, vi } from 'vitest';
import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';
import { EditorNextQuestion } from './EditorNextQuestion';

it('shows one concise question, opens the full discussion, and removes the preview after deferral', () => {
  const flow = storyFlow();
  const question: WorkbenchBusinessQuestion = {
    id: 'unsigned_channel_offer:trial',
    fingerprint: 'v1',
    title: '报价与签约渠道',
    entityId: 'trial',
    entityLabel: '《试读文章》',
    relatedEntityIds: [],
    steps: [],
    answers: [],
    shortQuestion: '「《试读文章》」之后，双方怎么决定是否继续？',
    question:
      '「《试读文章》」这一轮报价后来通过哪个渠道签约，采用了哪份合同条款？如果没有成交，这轮协商如何结束？',
  };
  const inquiries = {
    discussionBlocked: false,
    nextStoryDiscussion: question,
    openBusinessQuestion: vi.fn(() => true),
    deferBusinessQuestion: vi.fn(() => true),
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
