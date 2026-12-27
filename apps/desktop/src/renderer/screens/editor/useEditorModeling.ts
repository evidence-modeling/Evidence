import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTurnCheckpoints } from '@evidence/desktop-feature-agent';
import type {
  StageStoryComments,
  StoryCommentStageResult,
  StoryReviewComments,
} from '@evidence/desktop-feature-story';
import type { AgentTurnFocus } from '@evidence/desktop-contracts/agentIpc';
import type { CanvasAiIntent } from '@evidence/desktop-contracts/canvas';
import { matchesCanvasFocus } from '@evidence/model-session/view';
import { useAiConfiguration } from '../../state/AiConfiguration';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';

export interface ComposerDraft {
  workspace: string;
  text: string;
  focus?: AgentTurnFocus;
  scope?: string;
  revision?: number;
  mode?: ModelingTaskMode;
}

export type ModelingTaskMode = 'R' | 'W';

export const useEditorModeling = (
  state: EditorSessionState,
  surfaces: EditorSurfaces,
  reviewComments: StoryReviewComments,
  requestModelingPrompt: (text: string, mode: ModelingTaskMode) => boolean,
) => {
  const { session, persistenceId, persistence } = state;
  const {
    closeDelivery,
    closeGlossary,
    suspendChainDebug,
    commandBarRef,
    returnToCanvas,
    allowModelAction,
  } = surfaces;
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
    openCanvasAi();
    setComposerFocusToken((token) => token + 1);
  }, [openCanvasAi]);

  useEffect(() => {
    if (composerFocusToken)
      commandBarRef.current
        ?.querySelector<HTMLElement>('[data-canvas-composer]')
        ?.focus({ preventScroll: true });
  }, [commandBarRef, composerFocusToken]);

  const [stagedDraft, setComposerDraft] = useState<ComposerDraft>();
  const { dismiss: dismissStoryComments } = reviewComments;
  const composerDraft =
    stagedDraft?.workspace === persistenceId ? stagedDraft : undefined;

  const stageComposerDraft = useCallback(
    (intent: CanvasAiIntent, bindRevision = false): StoryCommentStageResult => {
      const text = intent.prompt?.trim();
      if (!text) return { accepted: false, reason: '草稿内容为空。' };
      if (modelActionsBlocked || !allowModelAction())
        return {
          accepted: false,
          reason: '当前模型正在更新，请等待本轮结束。',
        };
      const graph = session.getGraph();
      if (intent.focus.kind === 'entities') {
        if (
          !intent.focus.nodeIds.length ||
          intent.focus.nodeIds.some((id) => !graph.getEntity(id))
        )
          return { accepted: false, reason: '草稿目标已变化，请重新选择。' };
        if (!matchesCanvasFocus(intent.focus, session.getSelection()))
          session.selectNodes(intent.focus.nodeIds);
      }
      if (intent.focus.kind === 'relationship') {
        if (!graph.getRelationship(intent.focus.edgeId))
          return { accepted: false, reason: '草稿目标已变化，请重新选择。' };
        if (!matchesCanvasFocus(intent.focus, session.getSelection()))
          session.selectEdge(intent.focus.edgeId);
      }
      dismissStoryComments();
      setComposerDraft({
        workspace: persistenceId,
        text,
        focus: intent.focus,
        mode:
          intent.readOnly ||
          (intent.focus.kind === 'entities' && intent.focus.readOnly)
            ? 'R'
            : 'W',
        ...(bindRevision && { revision: session.revision() }),
      });
      focusComposer();
      return { accepted: true };
    },
    [
      allowModelAction,
      dismissStoryComments,
      focusComposer,
      modelActionsBlocked,
      persistenceId,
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
      const prompt = [
        '请按以下原话修订当前故事的修改意见。',
        ...focus.comments.map(
          ({ stepSequence, fieldName, comment }) =>
            `第 ${stepSequence} 步${fieldName ? ` · ${fieldName}` : ''}：\n${comment}`,
        ),
      ].join('\n\n');
      const result = stageComposerDraft({
        focus: { kind: 'canvas', storyReviewFocus: focus },
        prompt,
        sketch: false,
      });
      if (!result.accepted) return result;
      return { accepted: true, onListExited: focusComposer };
    },
    [allowModelAction, focusComposer, modelActionsBlocked, stageComposerDraft],
  );

  const completeComposerDraft = useCallback((expected?: ComposerDraft) => {
    setComposerDraft((current) =>
      expected === undefined || current === expected ? undefined : current,
    );
  }, []);

  const dispatchIntent = useCallback(
    async (intent: CanvasAiIntent, promptPrefix = ''): Promise<boolean> => {
      if (modelActionsBlocked || !allowModelAction()) return false;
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
        intent.readOnly ||
        (intent.focus.kind === 'canvas' && intent.focus.readOnly)
          ? 'R'
          : 'W';
      if (requestModelingPrompt(text, mode)) {
        completeComposerDraft();
        return true;
      }
      return stageComposerDraft(intent).accepted;
    },
    [
      allowModelAction,
      completeComposerDraft,
      modelActionsBlocked,
      openCanvasAi,
      requestModelingPrompt,
      session,
      stageComposerDraft,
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
    stageComposerDraft,
    stageStoryComments,
    completeComposerDraft,
    openCanvasAi,
    expandConversation,
    closeCanvasAi,
  };
};

export type EditorModeling = ReturnType<typeof useEditorModeling>;
