import { useCallback, useLayoutEffect, useMemo } from 'react';
import { toast } from '@evidence/desktop-ui-kit';
import { canvasFocusLabel } from '@evidence/desktop-feature-canvas';
import type {
  AgentTurnFocus,
  InquiryFocus,
} from '@evidence/desktop-contracts/agentIpc';
import type { TriageItem } from '@evidence/desktop-feature-story';
import type { ComponentProps } from 'react';
import type { AgentComposer } from '@evidence/desktop-feature-agent';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { CanvasNavigation } from './useCanvasNavigation';
import type { EditorModeling } from './useEditorModeling';
import type { EditorPlayback } from './useEditorPlayback';

type ReceiptProps = ComponentProps<typeof AgentComposer>['receipt'];
type ModelingContext = ComponentProps<typeof AgentComposer>['modelingContext'];
export type GlossaryTurn = EditorModeling['agent']['messages'][number];
export type ComposerPreviewHandlers = NonNullable<
  ComponentProps<typeof AgentComposer>['previewHandlers']
>;

export function useEditorComposerNavigation({
  state,
  modeling,
  playback,
  navigation,
  inbox,
  receiptStatus,
  onOpenReview,
  setFocused,
  current,
  glossaryActive,
}: {
  state: Pick<
    EditorSessionState,
    'flows' | 'graph' | 'document' | 'persistenceRevision'
  >;
  modeling: Pick<
    EditorModeling,
    | 'agent'
    | 'changedTargetsByMessageId'
    | 'checkpoints'
    | 'threadOpen'
    | 'closeCanvasAi'
  >;
  playback: Pick<EditorPlayback, 'localFlows' | 'locate'>;
  navigation: Pick<CanvasNavigation, 'previewInquiry' | 'focusInquiry'>;
  inbox: readonly TriageItem[];
  receiptStatus: { save: string; check: string };
  onOpenReview: (item: TriageItem) => boolean;
  setFocused: (focused: boolean) => void;
  current: () => boolean;
  glossaryActive: boolean;
}) {
  const {
    agent,
    changedTargetsByMessageId,
    checkpoints,
    closeCanvasAi,
    threadOpen,
  } = modeling;
  const { focusInquiry, previewInquiry } = navigation;
  const revision = state.persistenceRevision;
  const latest = checkpoints.canRevert ? checkpoints.latest : undefined;
  const receiptSource = useMemo(() => {
    if (!latest) return;
    const ids = new Set(latest.changes.affectedIds);
    const stories = new Set([
      ...latest.changes.addedStoryIds,
      ...latest.changes.modifiedStoryIds,
    ]);
    let fallback;
    for (const flow of state.flows) {
      for (const step of flow.steps) {
        if (!step.entityId) continue;
        if (ids.has(step.entityId))
          return { flowId: flow.flowId, stepKey: step.ref };
        if (!fallback && stories.has(step.storyId))
          fallback = { flowId: flow.flowId, stepKey: step.ref };
      }
    }
    return fallback;
  }, [latest, state.flows]);
  const reviewItem =
    latest &&
    (inbox.find((item) =>
      item.kind === 'assumption'
        ? latest.changes.assumptionDelta.some(({ id }) => id === item.id)
        : !latest.beforeDocument.disputes?.some(({ id }) => id === item.id),
    ) ??
      inbox.find((item) => item.flowId === receiptSource?.flowId) ??
      inbox[0]);
  const glossaryTurns = useMemo(() => {
    return new Map(
      agent.messages.flatMap((message) =>
        message.role === 'assistant' &&
        message.id &&
        typeof message.metadata?.custom?.readOnlyContextId === 'string'
          ? [[message.id, message] as const]
          : [],
      ),
    );
  }, [agent.messages]);
  const focusForMessage = useCallback(
    (messageId: string): InquiryFocus | undefined => {
      if (glossaryTurns.has(messageId)) return;
      const targets = changedTargetsByMessageId.get(messageId);
      if (!targets) return;
      const nodeIds = targets.nodeIds.filter((id) => state.graph.getEntity(id));
      if (nodeIds.length > 0) return { kind: 'entities', nodeIds };
      const edgeId = targets.edgeIds.find((id) =>
        state.graph.getRelationship(id),
      );
      return edgeId ? { kind: 'relationship', edgeId } : undefined;
    },
    [changedTargetsByMessageId, glossaryTurns, state.graph],
  );
  const canLocate = useCallback(
    (id: string) => focusForMessage(id) !== undefined,
    [focusForMessage],
  );

  const locate = useCallback(
    (id: string) => {
      const focus = focusForMessage(id);
      if (focus) focusInquiry(focus);
    },
    [focusForMessage, focusInquiry],
  );
  const resolveLabel = useCallback(
    (focus: AgentTurnFocus) => {
      if (focus.kind === 'canvas' && focus.storyQuestion) {
        const { flowId, origin } = focus.storyQuestion;
        const flow = playback.localFlows.find(
          (entry) => entry.flowId === flowId,
        );
        const step = flow?.steps.find(
          ({ sequence, storyId, stepId }) =>
            sequence === origin.sequence &&
            storyId === origin.storyId &&
            stepId === origin.stepId,
        );
        return [
          flow?.flowTitle,
          '第 ' + origin.sequence + ' 步',
          step?.entityLabel,
        ]
          .filter(Boolean)
          .join(' · ');
      }
      const discussion = focus.kind === 'canvas' && focus.reviewDiscussion;
      if (!discussion) return canvasFocusLabel(state.graph, focus);
      const { target, sequence } = discussion;
      const label =
        target.kind === 'assumption'
          ? state.document.assumptions?.find(({ id }) => id === target.id)
              ?.summary
          : target.kind === 'dispute'
            ? state.document.disputes?.find(({ id }) => id === target.id)?.title
            : '业务步骤';
      return `${label ?? '业务审阅'}${sequence ? ` · 第 ${sequence} 步` : ''}`;
    },
    [state.document, state.graph, playback.localFlows],
  );
  const resolveModelingLabel = useCallback(
    (kind: 'story' | 'object', ref: string) =>
      kind === 'story'
        ? state.flows.find((flow) => flow.flowId === ref)?.flowTitle
        : state.graph.getEntity(ref)?.label,
    [state.flows, state.graph],
  );
  useLayoutEffect(() => {
    if (!threadOpen) return;
    return () => previewInquiry(null);
  }, [threadOpen, previewInquiry, revision]);
  const previewHandlers = useCallback<ComposerPreviewHandlers>(
    (focus: InquiryFocus) => {
      const show = () => previewInquiry(focus);
      const hide = () => previewInquiry(null);
      return {
        onMouseEnter: show,
        onMouseLeave: hide,
        onFocus: show,
        onBlur: hide,
      };
    },
    [previewInquiry],
  );
  const selectFocus = useCallback(
    (focus: AgentTurnFocus) => {
      if (focus.kind === 'what_if')
        focusInquiry({ kind: 'entities', nodeIds: [focus.entityId] });
      else if (focus.kind !== 'canvas') focusInquiry(focus);
    },
    [focusInquiry],
  );
  const receipt: ReceiptProps = latest && {
    ...receiptStatus,
    pending: inbox.length,
    review: reviewItem && {
      label: reviewItem.title,
      open: () => {
        if (current() && onOpenReview(reviewItem)) closeCanvasAi(false);
      },
    },
    locate:
      receiptSource &&
      (() => {
        if (playback.locate({ ...receiptSource, source: 'receipt' }, false))
          setFocused(false);
        else toast.info('凭证已变化，请从故事导航重新选择。');
      }),
  };
  const modelingContext: ModelingContext = glossaryActive
    ? undefined
    : {
        revision: state.persistenceRevision,
        resolveLabel: resolveModelingLabel,
        onLocate: ({ flowId, stepKey }) => {
          if (
            !playback.locate(
              { flowId, stepKey, source: 'receipt' },
              stepKey === undefined,
            )
          ) {
            toast.info('故事或步骤已变化，请从故事导航重新选择。');
            return;
          }
          setFocused(false);
        },
        onReview: ({ kind, id }) => {
          const item = inbox.find(
            (entry) => entry.kind === kind && entry.id === id,
          );
          if (!item || !onOpenReview(item)) {
            toast.info('未找到可审阅的步骤，请核对当前模型的待确认收件箱。');
            return;
          }
          closeCanvasAi(false);
        },
      };
  return {
    glossaryTurns,
    canLocate,
    locate,
    resolveLabel,
    previewHandlers,
    selectFocus,
    receipt,
    modelingContext,
  };
}
