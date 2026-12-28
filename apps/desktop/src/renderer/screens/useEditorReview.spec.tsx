import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { canonicalStepRef, type DisputePlayback } from '@evidence/schema';
import type { EditorModeling } from './editor/useEditorModeling';
import type { EditorSurfaces } from './editor/useEditorSurfaces';
import type { EditorSessionState } from '../state/useEditorSession';
import { useEditorReview } from './editor/useEditorReview';

function setup(status: DisputePlayback['status'] = 'pending_review') {
  const dispute = {
    type: 'dispute_playback',
    id: 'dispute-1',
    title: '入库单是否齐全？',
    status,
  } as DisputePlayback;
  const session = {
    revision: () => 3,
    getDocument: () => ({ disputes: [dispute] }),
    requestEdit: vi.fn(async () => undefined),
  };
  const state = {
    session,
    persistenceRevision: 3,
    persistence: { kind: 'persisted' },
    reloadError: null,
  } as unknown as EditorSessionState;
  const runReviewPrompt = vi.fn(async () => false);
  const modeling = {
    modelActionsBlocked: false,
    ai: { aiConfigured: true },
    discardComposerDraft: vi.fn(),
    runReviewPrompt,
  } as unknown as EditorModeling;
  const surfaces = {
    selectedFlowId: 'procurement',
    activeFlowStep: 1,
    stepFocusVersion: 0,
    stageView: { kind: 'story' },
    allowModelAction: () => true,
  } as unknown as EditorSurfaces;
  const hook = renderHook(() => useEditorReview(state, surfaces, modeling));
  return { hook, session, runReviewPrompt };
}

describe('manual review state', () => {
  it('tracks the review subject and exits it explicitly', () => {
    const { hook } = setup();
    const stepRef = canonicalStepRef('story', 'step');
    act(() =>
      hook.result.current.open({
        label: '核对本步',
        target: { kind: 'step', storyId: 'story', stepId: 'step' },
        flowId: 'procurement',
        stepRef,
      }),
    );
    expect(hook.result.current.subject?.label).toBe('核对本步');
    expect(hook.result.current.prompt).toMatchObject({
      selection: { flowId: 'procurement', stepRef },
    });
    act(() => hook.result.current.exit());
    expect(hook.result.current.subject).toBeUndefined();
  });

  it('writes a manual dispute status transition through the session', async () => {
    const { hook, session, runReviewPrompt } = setup('pending_review');
    await act(async () =>
      hook.result.current.actOnDispute('dispute-1', 'gap_reported'),
    );
    expect(session.requestEdit).toHaveBeenCalledWith(
      {
        operator: 'review_dispute',
        input: { id: 'dispute-1', status: 'gap_reported' },
      },
      { expectedRevision: 3 },
    );
    expect(runReviewPrompt).not.toHaveBeenCalled();
  });

  it('routes supplement authorization to the modeling workbench instead of mutating directly', async () => {
    const { hook, session, runReviewPrompt } = setup('gap_reported');
    const selection = {
      flowId: 'procurement',
      stepRef: canonicalStepRef('story', 'step'),
    };
    await act(async () =>
      hook.result.current.actOnDispute('dispute-1', 'supplement', selection),
    );
    expect(session.requestEdit).not.toHaveBeenCalled();
    expect(runReviewPrompt).toHaveBeenCalledWith(
      expect.any(String),
      'W',
      expect.objectContaining({
        selection,
        review: { revision: 3, target: { kind: 'dispute', id: 'dispute-1' } },
      }),
    );
    expect(
      hook.result.current.disputeFeedback.get('dispute-1')?.text,
    ).toContain('AI 对话');
  });
});
