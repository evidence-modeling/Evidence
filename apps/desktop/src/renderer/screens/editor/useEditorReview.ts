import type { ReviewDiscussion } from '@evidence/desktop-contracts/agentIpc';
import {
  equalJsonData,
  type Assumption,
  type DisputePlayback,
} from '@evidence/schema';
import type { ReviewPromptScope, ReviewTarget } from './reviewRouting';
import { useLayoutEffect, useRef, useState } from 'react';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { EditorSurfaces } from './useEditorSurfaces';

export type ReviewSubject = {
  label: string;
  target: ReviewDiscussion['target'];
  flowId?: string;
  stepRef?: string;
  reviewTarget?: ReviewTarget;
};

export function useEditorReview(
  state: EditorSessionState,
  surfaces: EditorSurfaces,
  modeling: EditorModeling,
) {
  const { session, persistenceRevision } = state;
  const [opened, setSubject] = useState<{
    value: ReviewSubject;
    revision: number;
  }>();
  const subject =
    opened?.revision === persistenceRevision ? opened.value : undefined;
  const [disputeFacts, setDisputeFacts] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [disputeFeedback, setDisputeFeedback] = useState<
    ReadonlyMap<string, { busy: boolean; text: string; error?: boolean }>
  >(() => new Map());
  const [applyingAssumption, setApplyingAssumption] = useState<string>();
  const pendingAssumption = useRef<string | undefined>(undefined);
  const origin = useRef<HTMLElement | null>(null);
  const disputeAction = useRef<string>(undefined);
  const aiAvailable = modeling.ai?.aiConfigured !== false;
  const { selectedFlowId, activeFlowStep, stepFocusVersion } = surfaces;

  useLayoutEffect(() => {
    setSubject(undefined);
  }, [
    activeFlowStep,
    selectedFlowId,
    stepFocusVersion,
    surfaces.stageView.kind,
    modeling.graphReview?.kind,
    modeling.graphReview?.id,
  ]);

  const allowed = () =>
    !modeling.modelActionsBlocked &&
    state.persistence.kind !== 'conflict' &&
    !state.reloadError &&
    surfaces.allowModelAction();

  const open = (next: ReviewSubject) => {
    modeling.discardComposerDraft();
    setSubject({ value: next, revision: persistenceRevision });
    origin.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  };
  const exit = (restoreFocus = false) => {
    setSubject(undefined);
    if (restoreFocus && origin.current?.isConnected)
      origin.current.focus({ preventScroll: true });
  };
  const promptScope = (value: ReviewSubject): ReviewPromptScope => {
    const target =
      value.reviewTarget ??
      (value.target.kind !== 'step'
        ? { kind: value.target.kind, id: value.target.id }
        : undefined);
    return {
      label: value.label,
      selection: value.flowId
        ? { flowId: value.flowId, stepRef: value.stepRef }
        : undefined,
      review: target ? { revision: persistenceRevision, target } : undefined,
    };
  };
  const applyAssumption = (
    value: ReviewSubject,
    rendered: Assumption,
    choice: string,
  ) => {
    choice = choice.trim();
    if (
      !allowed() ||
      !aiAvailable ||
      pendingAssumption.current ||
      value.target.kind !== 'assumption' ||
      value.target.id !== rendered.id ||
      rendered.status !== 'ai_assumed' ||
      !choice ||
      choice === rendered.currentChoice ||
      persistenceRevision !== session.revision() ||
      !equalJsonData(
        rendered,
        session.getDocument().assumptions?.find(({ id }) => id === rendered.id),
      )
    )
      return Promise.resolve(false);
    const scope = promptScope(value);
    pendingAssumption.current = rendered.id;
    setApplyingAssumption(rendered.id);
    return modeling
      .runReviewPrompt(
        `请按我明确选定的新业务口径修订这项假设对应的模型：\n${choice}`,
        'W',
        {
          ...scope,
          review: {
            revision: persistenceRevision,
            target: { kind: 'assumption', id: rendered.id, choice },
          },
        },
      )
      .finally(() => {
        pendingAssumption.current = undefined;
        setApplyingAssumption(undefined);
      });
  };
  const currentTarget = subject?.target;
  const selectedAssumption =
    currentTarget?.kind === 'assumption'
      ? state.document.assumptions?.find(
          ({ id, status }) =>
            id === currentTarget.id && status === 'ai_assumed',
        )
      : undefined;
  const actOnDispute = async (
    id: string,
    action: DisputePlayback['status'] | 'supplement',
    source?: ReviewPromptScope['selection'],
    facts?: string,
  ): Promise<boolean> => {
    const report = (text: string, busy = false, error = false) =>
      setDisputeFeedback((previous) =>
        new Map(previous).set(id, { text, busy, error }),
      );
    if (disputeAction.current) {
      if (disputeAction.current !== id)
        report('另一项争议正在处理，请稍后重试。', false, true);
      return false;
    }
    if (!allowed()) {
      report('当前不能处理争议，请核对模型状态后重试。', false, true);
      return false;
    }
    const revision = session.revision();
    const dispute = session
      .getDocument()
      .disputes?.find((item) => item.id === id);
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
      (action === 'supplement' &&
        (dispute.status !== 'gap_reported' || !source?.stepRef || !aiAvailable))
    ) {
      report('争议或来源已变化，请重新核对。', false, true);
      return false;
    }
    disputeAction.current = id;
    report(action === 'supplement' ? '正在提交补证任务…' : '正在保存…', true);
    try {
      if (action === 'supplement') {
        const text = facts?.trim();
        const saved = await modeling.runReviewPrompt(
          [
            '请补充指定争议的举证链。只用可追溯的现有凭证或用户明确提供的事实；不能把模拟样例当作真实证明。仍缺失的凭证请明确指出，不要代我确认。',
            text && `用户补充的事实或凭证来源：\n${text}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
          'W',
          {
            label: `补充凭证 · ${dispute.title}`,
            selection: source,
            review: {
              revision,
              target: { kind: 'dispute', id, supplement: true },
            },
          },
        );
        if (!saved)
          throw Error('本轮未能确认保存，已保留补充内容。请查看 AI 对话。');
        setDisputeFacts((previous) => {
          if (!previous.has(id) || previous.get(id) !== facts) return previous;
          const next = new Map(previous);
          next.delete(id);
          return next;
        });
        report('已保存补证修改，请重新审阅举证链。');
      } else {
        const saved = await session.requestEdit(
          {
            operator: 'review_dispute',
            input: { id, status: action },
          },
          { expectedRevision: revision },
        );
        if (!saved) throw Error('未能保存争议状态，请重新核对。');
        report(
          action === 'gap_reported'
            ? '缺口已报告，可单独授权 AI 补证。'
            : action === 'accepted'
              ? '举证已确认。'
              : '已重新进入待审。',
        );
      }
      return true;
    } catch (error) {
      report(
        error instanceof Error ? error.message : '争议核对未完成。',
        false,
        true,
      );
      return false;
    } finally {
      disputeAction.current = undefined;
    }
  };

  return {
    subject,
    aiAvailable,
    prompt: subject && promptScope(subject),
    selectedAssumption,
    applyAssumption,
    open,
    exit,
    applyingAssumption,
    blockedAssumptions: new Set(applyingAssumption ? [applyingAssumption] : []),
    disputeFeedback,
    disputeDrafts: {
      values: disputeFacts,
      onChange: (id: string, value: string) =>
        setDisputeFacts((previous) => new Map(previous).set(id, value)),
    },
    actOnDispute,
  };
}

export type EditorReview = ReturnType<typeof useEditorReview>;
