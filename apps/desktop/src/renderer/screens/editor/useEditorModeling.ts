import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTurnCheckpoints } from '@evidence/desktop-feature-agent';
import type {
  StageStoryComments,
  StoryCommentBatch,
  StoryCommentStageResult,
  StoryReviewComments,
} from '@evidence/desktop-feature-story';
import type { AgentTurnFocus } from '@evidence/desktop-contracts/agentIpc';
import type {
  CanvasAiIntent,
  FieldRevisionDraftIntent,
} from '@evidence/desktop-contracts/canvas';
import { matchesCanvasFocus } from '@evidence/model-session/view';
import {
  commentReviewScope,
  flowSelection,
  graphReviewTarget,
  sameReviewSelection,
  type GraphReviewTarget,
  type ReviewPromptRequest,
  type ReviewPromptScope,
} from './reviewRouting';
import { useAiConfiguration } from '../../state/AiConfiguration';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';

export interface ComposerDraft {
  workspace: string;
  text: string;
  focus?: AgentTurnFocus;
  context?: ReviewPromptScope;
  selection?: ReviewPromptScope['selection'];
  sourceField?: string;
  revision: number;
  mode: ModelingTaskMode;
}

export type ModelingTaskMode = 'R' | 'W';
export type RequestModelingPrompt = (
  text: string,
  mode: ModelingTaskMode,
  context?: ReviewPromptRequest,
) => boolean;

export const useEditorModeling = (
  state: EditorSessionState,
  surfaces: EditorSurfaces,
  reviewComments: StoryReviewComments,
  requestModelingPrompt: RequestModelingPrompt,
  sourceSelection?: ReviewPromptScope['selection'] | null,
  sourceField?: string,
) => {
  const { session, persistenceId, persistence } = state;
  const {
    closeDelivery,
    closeGlossary,
    suspendChainDebug,
    commandBarRef,
    returnToCanvas,
    allowModelAction,
    layout,
  } = surfaces;
  const { companionExpanded, closeOverlay } = layout;
  const ai = useAiConfiguration();
  const checkpoints = useTurnCheckpoints(session);
  const liveModel = {
    revision: state.persistenceRevision,
    error: state.reloadError,
  };
  const [threadOpen, setThreadOpen] = useState(false);
  const focusNextDock = useRef(false);
  const restoreFocusOnClose = useRef(false);
  const [composerFocusToken, setComposerFocusToken] = useState(0);
  const modelActionsBlocked =
    session.isDocumentLocked() || persistence.kind === 'conflict';

  useLayoutEffect(() => {
    if (!threadOpen || !focusNextDock.current) return;
    focusNextDock.current = false;
    commandBarRef.current
      ?.querySelector<HTMLElement>('[data-canvas-ai="dock"]')
      ?.focus({ preventScroll: true });
  }, [commandBarRef, threadOpen]);

  const prepareCanvas = useCallback(() => {
    closeDelivery();
    closeGlossary();
    suspendChainDebug();
  }, [closeDelivery, closeGlossary, suspendChainDebug]);

  const openCanvasAi = useCallback(() => {
    prepareCanvas();
    setThreadOpen(true);
  }, [prepareCanvas]);

  const expandConversation = useCallback(() => {
    focusNextDock.current = true;
    openCanvasAi();
  }, [openCanvasAi]);

  const closeCanvasAi = useCallback(
    (restoreFocus = true) => {
      focusNextDock.current = false;
      restoreFocusOnClose.current =
        restoreFocus &&
        (commandBarRef.current?.contains(document.activeElement) ?? false);
      setThreadOpen(false);
    },
    [commandBarRef],
  );

  useLayoutEffect(() => {
    if (threadOpen || !restoreFocusOnClose.current) return;
    restoreFocusOnClose.current = false;
    const toggle = commandBarRef.current?.querySelector<HTMLButtonElement>(
      '[data-canvas-thread-toggle]:not([hidden] *)',
    );
    if (toggle) toggle.focus({ preventScroll: true });
    else returnToCanvas();
  }, [commandBarRef, returnToCanvas, threadOpen]);

  const focusComposer = useCallback(() => {
    if (companionExpanded) closeOverlay();
    openCanvasAi();
    setComposerFocusToken((token) => token + 1);
  }, [closeOverlay, companionExpanded, openCanvasAi]);

  useEffect(() => {
    if (composerFocusToken)
      commandBarRef.current
        ?.querySelector<HTMLElement>('[data-canvas-composer]')
        ?.focus({ preventScroll: true });
  }, [commandBarRef, composerFocusToken]);

  const [stagedDraft, setComposerDraft] = useState<ComposerDraft>();
  const [offer, setOffer] = useState<{
    draft: ComposerDraft;
    origin?: EditorSessionState['selection'];
    batch?: StoryCommentBatch;
  }>();
  const [graphFocus, setGraphFocus] = useState<GraphReviewTarget>();
  const liveGraphFocus = graphReviewTarget(state.selection);
  const graphReview =
    graphFocus?.kind === liveGraphFocus?.kind &&
    graphFocus?.id === liveGraphFocus?.id
      ? graphFocus
      : undefined;
  const { dismiss: dismissStoryComments, stage: prepareStoryComments } =
    reviewComments;
  const { selectedFlowId, activeFlowStep } = surfaces;
  const selection = useMemo(
    () =>
      sourceSelection === null
        ? undefined
        : (sourceSelection ??
          flowSelection(state.flows, selectedFlowId, activeFlowStep)),
    [sourceSelection, state.flows, selectedFlowId, activeFlowStep],
  );
  const isCurrent = (draft: ComposerDraft) =>
    draft.workspace === persistenceId &&
    draft.revision === state.persistenceRevision &&
    draft.sourceField === sourceField &&
    sameReviewSelection(draft.selection, selection);
  const draftOffer =
    offer &&
    isCurrent(offer.draft) &&
    (!offer.origin ||
      matchesCanvasFocus(
        offer.origin.kind === 'none' ? { kind: 'canvas' } : offer.origin,
        state.selection,
      ))
      ? offer.draft
      : undefined;
  const composerDraft =
    stagedDraft &&
    isCurrent(stagedDraft) &&
    (!stagedDraft.focus ||
      !graphReviewTarget(stagedDraft.focus) ||
      matchesCanvasFocus(stagedDraft.focus, state.selection))
      ? stagedDraft
      : undefined;
  useLayoutEffect(() => {
    if (offer && !draftOffer) setOffer(undefined);
    if (stagedDraft && !composerDraft) {
      setComposerDraft(undefined);
      if (stagedDraft.context?.batchId)
        dismissStoryComments(stagedDraft.context.batchId);
    }
  }, [composerDraft, dismissStoryComments, draftOffer, offer, stagedDraft]);

  function acceptDraftOffer() {
    if (!draftOffer || session.revision() !== draftOffer.revision) return false;
    if (offer?.batch) {
      if (
        !prepareStoryComments(offer.batch, draftOffer.revision, draftOffer.text)
      )
        return false;
    } else dismissStoryComments();
    const focus = draftOffer.focus;
    if (focus && !matchesCanvasFocus(focus, session.getSelection())) {
      if (focus.kind === 'entities') session.selectNodes(focus.nodeIds);
      else if (focus.kind === 'relationship') session.selectEdge(focus.edgeId);
    }
    setComposerDraft(draftOffer);
    setOffer(undefined);
    return true;
  }

  const scopeForIntent = useCallback(
    (
      intent: CanvasAiIntent | FieldRevisionDraftIntent,
    ): ReviewPromptScope | undefined => {
      const revision = state.persistenceRevision;
      const target = graphReviewTarget(intent.focus);
      const current = selection;
      if ('target' in intent) {
        const { target } = intent;
        if (
          !current ||
          (target.revision !== undefined && target.revision !== revision) ||
          !state.flows
            .find(({ flowId }) => flowId === current.flowId)
            ?.steps.some(
              ({ ref, objectRef: entityId }) =>
                ref === target.stepRef && entityId === target.entityRef,
            )
        )
          return;
        return {
          label: `修订字段 · ${target.fieldName}`,
          selection: { flowId: current.flowId, stepRef: target.stepRef },
          review: {
            revision,
            target: {
              kind: 'field',
              entityId: target.entityRef,
              fieldName: target.fieldName,
              engineering: intent.operation,
            },
          },
        };
      }
      if (intent.focus.kind === 'canvas' && intent.focus.storyReviewFocus) {
        const focus = intent.focus.storyReviewFocus;
        if (focus.flowId !== current?.flowId) return;
        return commentReviewScope(state.flows, revision, focus);
      }
      if (!target) return;
      const graph = session.getGraph();
      const label =
        target.kind === 'entity'
          ? graph.getEntity(target.id)?.label
          : graph.getRelationship(target.id)?.label;
      return {
        label: label ?? target.id,
        selection: current,
        review: { revision, target },
      };
    },
    [selection, session, state.flows, state.persistenceRevision],
  );

  const stageComposerDraft = useCallback(
    (
      intent: CanvasAiIntent | FieldRevisionDraftIntent,
      context = scopeForIntent(intent),
      viewSelection = selection,
    ): StoryCommentStageResult => {
      const text = intent.prompt?.trim();
      if (!text) return { accepted: false, reason: '草稿内容为空。' };
      if (modelActionsBlocked || !allowModelAction())
        return {
          accepted: false,
          reason: '当前模型正在更新，请等待本轮结束。',
        };
      if (
        (!context &&
          ('target' in intent ||
            (intent.focus.kind === 'canvas' &&
              intent.focus.storyReviewFocus))) ||
        (context?.review && context.review.revision !== session.revision())
      )
        return { accepted: false, reason: '草稿目标已变化，请重新选择。' };
      const graph = session.getGraph();
      if (intent.focus.kind === 'entities') {
        if (
          !intent.focus.nodeIds.length ||
          intent.focus.nodeIds.some((id) => !graph.getEntity(id))
        )
          return { accepted: false, reason: '草稿目标已变化，请重新选择。' };
      }
      if (
        intent.focus.kind === 'relationship' &&
        !graph.getRelationship(intent.focus.edgeId)
      )
        return { accepted: false, reason: '草稿目标已变化，请重新选择。' };
      setOffer({
        origin: session.getSelection(),
        draft: {
          workspace: persistenceId,
          text,
          focus: intent.focus,
          mode:
            intent.readOnly ||
            ('readOnly' in intent.focus && intent.focus.readOnly)
              ? 'R'
              : 'W',
          context,
          selection: viewSelection,
          sourceField,
          revision: session.revision(),
        },
      });
      focusComposer();
      return { accepted: true };
    },
    [
      allowModelAction,
      focusComposer,
      modelActionsBlocked,
      persistenceId,
      scopeForIntent,
      selection,
      sourceField,
      session,
    ],
  );

  const stageStoryComments = useCallback<StageStoryComments>(
    (batch) => {
      if (modelActionsBlocked || !allowModelAction())
        return {
          accepted: false,
          reason: '当前模型正在更新，请等待本轮结束。',
        };
      const { focus } = batch;
      const prompt = `请按审阅范围中保留的 ${focus.comments.length} 条原始意见修订所选故事。`;
      const revision = state.persistenceRevision;
      const context = commentReviewScope(
        state.flows,
        revision,
        focus,
        batch.items,
      );
      if (
        !context ||
        session.revision() !== revision ||
        focus.flowId !== selection?.flowId
      )
        return { accepted: false, reason: '意见目标已变化，请重新核对。' };
      setOffer({
        batch,
        draft: {
          workspace: persistenceId,
          revision,
          context: { ...context, batchId: batch.id },
          selection,
          sourceField,
          text: prompt,
          mode: 'W',
        },
      });
      return { accepted: true, onListExited: focusComposer };
    },
    [
      allowModelAction,
      focusComposer,
      modelActionsBlocked,
      persistenceId,
      selection,
      sourceField,
      session,
      state.flows,
      state.persistenceRevision,
    ],
  );

  const completeComposerDraft = useCallback((expected?: ComposerDraft) => {
    setComposerDraft((current) =>
      expected === undefined || current === expected ? undefined : current,
    );
  }, []);

  const discardComposerDraft = () => {
    setOffer(undefined);
    if (stagedDraft?.context?.batchId)
      dismissStoryComments(stagedDraft.context.batchId);
    completeComposerDraft(stagedDraft);
  };

  const startReviewPrompt = useCallback(
    (text: string, mode: ModelingTaskMode, context: ReviewPromptRequest) =>
      !modelActionsBlocked &&
      allowModelAction() &&
      (!context.review || context.review.revision === session.revision()) &&
      requestModelingPrompt(text, mode, context),
    [allowModelAction, modelActionsBlocked, requestModelingPrompt, session],
  );
  const runReviewPrompt = useCallback(
    (text: string, mode: ModelingTaskMode, context: ReviewPromptScope) => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      if (!startReviewPrompt(text, mode, { ...context, onResult: resolve }))
        resolve(false);
      return promise;
    },
    [startReviewPrompt],
  );

  const dispatchIntent = useCallback(
    async (
      intent: CanvasAiIntent,
      promptPrefix = '',
      context = scopeForIntent(intent),
    ): Promise<boolean> => {
      if (
        modelActionsBlocked ||
        !allowModelAction() ||
        (intent.focus.kind === 'canvas' &&
          intent.focus.storyReviewFocus &&
          !context)
      )
        return false;
      const graph = session.getGraph();
      if (intent.focus.kind === 'entities') {
        if (
          !intent.focus.nodeIds.length ||
          intent.focus.nodeIds.some((id) => !graph.getEntity(id))
        )
          return false;
        if (!matchesCanvasFocus(intent.focus, session.getSelection()))
          session.selectNodes(intent.focus.nodeIds);
      } else if (intent.focus.kind === 'what_if') {
        if (!graph.getEntity(intent.focus.entityId)) return false;
      } else if (intent.focus.kind === 'relationship') {
        if (!graph.getRelationship(intent.focus.edgeId)) return false;
        if (!matchesCanvasFocus(intent.focus, session.getSelection()))
          session.selectEdge(intent.focus.edgeId);
      } else {
        session.clearSelection();
      }
      const text = `${promptPrefix}${intent.prompt?.trim() ?? ''}`.trim();
      if (!text) {
        openCanvasAi();
        return true;
      }
      const mode: ModelingTaskMode =
        intent.readOnly || ('readOnly' in intent.focus && intent.focus.readOnly)
          ? 'R'
          : 'W';
      if (context?.review && context.review.revision !== session.revision())
        return false;
      if (context?.review?.target.kind === 'comments')
        return runReviewPrompt(text, mode, context);
      if (!requestModelingPrompt(text, mode, context)) return false;
      completeComposerDraft();
      return true;
    },
    [
      allowModelAction,
      completeComposerDraft,
      modelActionsBlocked,
      openCanvasAi,
      requestModelingPrompt,
      runReviewPrompt,
      scopeForIntent,
      session,
    ],
  );

  return {
    ai,
    liveModel,
    checkpoints,
    modelActionsBlocked,
    threadOpen,
    focusComposer,
    dispatchIntent,
    composerDraft,
    draftOffer,
    acceptDraftOffer,
    discardDraftOffer: () => setOffer(undefined),
    stageComposerDraft,
    stageStoryComments,
    startReviewPrompt,
    runReviewPrompt,
    submitStoryComments: reviewComments.submit,
    completeComposerDraft,
    discardComposerDraft,
    graphReview,
    markGraphReview: (focus?: GraphReviewTarget) => {
      discardComposerDraft();
      setGraphFocus(focus);
    },
    openCanvasAi,
    expandConversation,
    closeCanvasAi,
  };
};

export type EditorModeling = ReturnType<typeof useEditorModeling>;
