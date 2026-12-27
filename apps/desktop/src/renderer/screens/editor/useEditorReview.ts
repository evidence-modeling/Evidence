import type { LocalReviewQuestion } from '@evidence/desktop-feature-story';
import type { ReviewDiscussion } from '@evidence/desktop-contracts/agentIpc';
import type { DisputePlayback } from '@evidence/schema';
import { useLayoutEffect, useRef, useState } from 'react';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { EditorSurfaces } from './useEditorSurfaces';

export type ReviewSubject = {
  label: string;
  target: ReviewDiscussion['target'];
  flowId?: string;
  step?: { storyId: string; stepId: string };
  sequence?: number;
};

export const reviewScopeOf = ({
  target,
  flowId,
  step,
  sequence,
}: Omit<ReviewSubject, 'label'>) =>
  JSON.stringify([target, flowId, step?.storyId, step?.stepId, sequence]);

export function useEditorReview(
  state: EditorSessionState,
  surfaces: EditorSurfaces,
  modeling: EditorModeling,
) {
  const { session, persistenceRevision } = state;
  const [subject, setSubject] = useState<ReviewSubject>();
  const [questions, setQuestions] = useState<LocalReviewQuestion[]>([]);
  const [disputeFeedback, setDisputeFeedback] = useState<
    ReadonlyMap<string, { busy: boolean; text: string; error?: boolean }>
  >(() => new Map());
  const afterNavigation = useRef<ReviewSubject | undefined>(undefined);
  const origin = useRef<HTMLElement | null>(null);
  const disputeAction = useRef<object>(null);
  const aiAvailable = modeling.ai?.aiConfigured !== false;
  const { selectedFlowId, activeFlowStep, stepFocusVersion } = surfaces;

  useLayoutEffect(() => {
    const next = afterNavigation.current;
    afterNavigation.current = undefined;
    if (!next) {
      setSubject(undefined);
      return;
    }
    if (next.flowId === selectedFlowId && next.sequence === activeFlowStep) {
      setSubject(next);
      origin.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    }
  }, [
    activeFlowStep,
    selectedFlowId,
    stepFocusVersion,
    surfaces.stageView.kind,
  ]);

  const allowed = () =>
    !modeling.modelActionsBlocked &&
    state.persistence.kind !== 'conflict' &&
    !state.reloadError &&
    surfaces.allowModelAction();

  const open = (next: ReviewSubject) => {
    setSubject(next);
    origin.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  };
  const exit = (restoreFocus = false) => {
    afterNavigation.current = undefined;
    setSubject(undefined);
    if (restoreFocus && origin.current?.isConnected)
      origin.current.focus({ preventScroll: true });
  };
  const openAfterNavigation = (next: ReviewSubject) => {
    exit();
    afterNavigation.current = next;
  };

  const actOnDispute = async (
    id: string,
    action: DisputePlayback['status'] | 'supplement',
  ) => {
    const operation = {};
    if (disputeAction.current || !allowed()) return;
    const revision = session.revision();
    const dispute = session
      .getDocument()
      .disputes?.find((item) => item.id === id);
    const report = (text: string, busy = false, error = false) =>
      setDisputeFeedback((previous) =>
        new Map(previous).set(id, { text, busy, error }),
      );
    const expectedStatus =
      action === 'pending_review'
        ? 'accepted'
        : action === 'gap_reported'
          ? 'pending_review'
          : undefined;
    if (
      !dispute ||
      persistenceRevision !== revision ||
      (expectedStatus && dispute.status !== expectedStatus) ||
      (action === 'accepted' && dispute.status === 'accepted') ||
      (action === 'supplement' && dispute.status !== 'gap_reported')
    ) {
      report('争议状态已变化，请重新核对。', false, true);
      return;
    }
    disputeAction.current = operation;
    report(action === 'supplement' ? '正在提交补证任务…' : '正在保存…', true);
    try {
      if (action === 'supplement') {
        const sent = await modeling.dispatchIntent({
          focus: { kind: 'canvas' },
          prompt: '请核对这条争议的缺失凭证，有可靠依据时补齐并更新举证链。',
        });
        if (!sent) throw Error('当前无法发起补证任务。');
        report('已提交补证任务，请在建模任务中核对实际结果。');
      } else {
        await session.requestEdit(
          {
            operator: 'review_dispute',
            input: { id, status: action },
          },
          { expectedRevision: revision },
        );
        report(
          action === 'gap_reported'
            ? '缺口已报告，可单独授权 AI 补证。'
            : action === 'accepted'
              ? '举证已确认。'
              : '已重新进入待审。',
        );
      }
    } catch (error) {
      report(
        error instanceof Error ? error.message : '争议核对未完成。',
        false,
        true,
      );
    } finally {
      if (disputeAction.current === operation) disputeAction.current = null;
    }
  };

  return {
    subject,
    questions,
    aiAvailable,
    scope: subject && reviewScopeOf(subject),
    open,
    openAfterNavigation,
    exit,
    blockedAssumptions: new Set<string>(),
    disputeFeedback,
    actOnDispute,
    verifyQuestion: (id: number) =>
      setQuestions((previous) =>
        previous.map((item) =>
          item.id === id ? { ...item, verified: true } : item,
        ),
      ),
  };
}

export type EditorReview = ReturnType<typeof useEditorReview>;
