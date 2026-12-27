import { useCallback, useMemo, useState } from 'react';
import { canonicalStepRef } from '@evidence/schema';
import { matchesCanvasFocus } from '@evidence/model-session/view';
import type {
  AgentTurnFocus,
  WhatIfFocus,
} from '@evidence/desktop-contracts/agentIpc';
import type { CanvasAiIntent } from '@evidence/desktop-contracts/canvas';
import type { BusinessQuestion } from '@evidence/model-core';
import {
  canvasActionsFor,
  canvasFocusLabel,
  focusOfSelection,
} from '@evidence/desktop-feature-canvas';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorModeling } from './useEditorModeling';
import type { EditorPlayback } from './useEditorPlayback';
import type { EditorReview } from './useEditorReview';
import type { GlossaryQuestions } from './useGlossaryQuestion';

export const canvasFocus = { kind: 'canvas' } as const;

export interface ComposerModelingAction
  extends Omit<CanvasAiIntent, 'focus' | 'prompt'> {
  title: string;
  prompt: string;
  focus?: AgentTurnFocus;
}

export interface EditorComposerDraftFocus {
  activeFocus: AgentTurnFocus;
  discussionFocus?: Extract<AgentTurnFocus, { kind: 'entities' }>;
  composerDraft?: EditorModeling['composerDraft'];
  canvasDraftScope?: string;
  variationDraft?: Extract<AgentTurnFocus, { kind: 'canvas' }>;
  whatIfDraft?: EditorModeling['composerDraft'];
  whatIfFocus: WhatIfFocus | null;
  storyCommentDraft?: EditorModeling['composerDraft'];
  receiptId?: string;
}

interface EditorComposerFocus extends EditorComposerDraftFocus {
  explicitFocus?: AgentTurnFocus | null;
  selection: EditorSessionState['selection'];
  label: string;
  trackDraft: (editing: boolean) => void;
  referenceLabel?: string;
  actions: readonly ComposerModelingAction[];
  clearPin: () => void;
}

type ComposerFocusOptions = {
  state: Pick<EditorSessionState, 'selection' | 'flows' | 'graph'>;
  surfaces: Pick<
    EditorSurfaces,
    'selectedFlowId' | 'activeFlowStep' | 'canvasLens'
  >;
  modeling: Pick<EditorModeling, 'composerDraft' | 'dismissedWhatIfFocus'>;
  story: Pick<
    EditorPlayback['story'],
    'activeWhatIfFocus' | 'projection' | 'scene'
  >;
  localFlows: EditorPlayback['localFlows'];
  glossary: GlossaryQuestions['active'];
  reviewSubject: EditorReview['subject'];
  discussionItem?: BusinessQuestion;
};

export function useEditorComposerFocus({
  state,
  surfaces,
  modeling,
  story,
  localFlows,
  glossary,
  reviewSubject,
  discussionItem,
}: ComposerFocusOptions): EditorComposerFocus {
  const { activeWhatIfFocus } = story;
  const { dismissedWhatIfFocus } = modeling;
  const { canvasLens } = surfaces;
  const draftFocus = modeling.composerDraft?.focus;
  const storyCommentDraft =
    !reviewSubject &&
    modeling.composerDraft?.storyCommentBatchId &&
    draftFocus?.kind === 'canvas' &&
    draftFocus.storyReviewFocus?.flowId === surfaces.selectedFlowId
      ? modeling.composerDraft
      : undefined;
  const variationDraft =
    draftFocus?.kind === 'canvas' &&
    draftFocus.reviewRequest?.kind === 'variation' &&
    state.selection.kind === 'none'
      ? draftFocus
      : undefined;
  const whatIfDraft =
    draftFocus?.kind === 'what_if' &&
    activeWhatIfFocus &&
    draftFocus.flowId === activeWhatIfFocus.flowId &&
    draftFocus.storyId === activeWhatIfFocus.storyId &&
    draftFocus.stepId === activeWhatIfFocus.stepId &&
    draftFocus.stepRef === activeWhatIfFocus.stepRef &&
    draftFocus.triggerKind === activeWhatIfFocus.triggerKind &&
    draftFocus.targetedRuleId === activeWhatIfFocus.targetedRuleId
      ? modeling.composerDraft
      : undefined;
  const composerDraft = modeling.composerDraft?.storyCommentBatchId
    ? storyCommentDraft
    : draftFocus?.kind === 'what_if'
      ? whatIfDraft
      : draftFocus && matchesCanvasFocus(draftFocus, state.selection)
        ? modeling.composerDraft
        : undefined;
  const whatIfFocus =
    !storyCommentDraft &&
    state.selection.kind === 'none' &&
    activeWhatIfFocus !== dismissedWhatIfFocus
      ? activeWhatIfFocus
      : null;
  const flow = state.flows.find(
    ({ flowId }) => flowId === surfaces.selectedFlowId,
  );
  const step =
    flow?.source === 'authored'
      ? flow.steps.find(({ sequence }) => sequence === surfaces.activeFlowStep)
      : undefined;
  const receiptId = step?.entityId;
  const discussionFocus = useMemo(() => {
    if (!discussionItem) return;
    const activeStoryStep = localFlows
      .find(({ flowId }) => flowId === surfaces.selectedFlowId)
      ?.steps.find(({ sequence }) => sequence === surfaces.activeFlowStep);
    const activeAuthorRef =
      activeStoryStep &&
      canonicalStepRef(activeStoryStep.storyId, activeStoryStep.stepId);
    const stepRef =
      discussionItem.steps.find(
        (location) => location.stepRef === activeAuthorRef,
      )?.stepRef ?? discussionItem.steps[0]?.stepRef;
    return {
      kind: 'entities' as const,
      guidedModeling: 'write' as const,
      nodeIds: [discussionItem.entityId, ...discussionItem.relatedEntityIds],
      businessQuestion: {
        id: discussionItem.id,
        fingerprint: discussionItem.fingerprint,
        stepRef,
      },
    };
  }, [
    discussionItem,
    localFlows,
    surfaces.selectedFlowId,
    surfaces.activeFlowStep,
  ]);
  // Merely inspecting another graph node must not retarget an unfinished message.
  const [pin, setPin] = useState<{
    selection: EditorSessionState['selection'];
    flowId: typeof surfaces.selectedFlowId;
    step: typeof surfaces.activeFlowStep;
  }>();
  const canPin =
    !glossary &&
    !reviewSubject &&
    !discussionItem &&
    !composerDraft &&
    !whatIfFocus &&
    !variationDraft;
  const pinned =
    canPin &&
    pin?.flowId === surfaces.selectedFlowId &&
    pin?.step === surfaces.activeFlowStep
      ? pin
      : undefined;
  const selection = pinned?.selection ?? state.selection;
  const trackDraft = useCallback(
    (editing: boolean) => {
      if (!editing || !canPin) {
        setPin(undefined);
        return;
      }
      if (!pinned)
        setPin({
          selection,
          flowId: surfaces.selectedFlowId,
          step: surfaces.activeFlowStep,
        });
    },
    [
      canPin,
      pinned,
      selection,
      surfaces.selectedFlowId,
      surfaces.activeFlowStep,
    ],
  );
  const selected = focusOfSelection(state.selection);
  const referenceLabel =
    pinned && selected && !matchesCanvasFocus(selected, selection)
      ? canvasFocusLabel(state.graph, selected)
      : undefined;
  const explicitFocus = useMemo(
    () =>
      glossary?.focus ??
      discussionFocus ??
      whatIfFocus ??
      variationDraft ??
      (composerDraft?.intent
        ? composerDraft.focus
        : focusOfSelection(selection)),
    [
      selection,
      glossary,
      discussionFocus,
      variationDraft,
      whatIfFocus,
      composerDraft,
    ],
  );
  const activeFocus = useMemo(
    () =>
      explicitFocus ??
      (receiptId
        ? { kind: 'entities' as const, nodeIds: [receiptId] }
        : canvasFocus),
    [explicitFocus, receiptId],
  );
  const actions = useMemo(
    () =>
      glossary
        ? []
        : canvasActionsFor(
            state.graph,
            explicitFocus ?? canvasFocus,
            canvasLens === 'engineering',
            story.projection,
            story.scene,
          ).map((suggestion) =>
            explicitFocus || !receiptId || suggestion.focus
              ? suggestion
              : { ...suggestion, focus: canvasFocus },
          ),
    [
      glossary,
      state.graph,
      explicitFocus,
      receiptId,
      canvasLens,
      story.projection,
      story.scene,
    ],
  );
  const label = reviewSubject
    ? `${reviewSubject.label}${reviewSubject.sequence ? ` · 第 ${reviewSubject.sequence} 步` : ''}`
    : glossary
      ? glossary.sources.map(({ label }) => label).join(' / ')
      : discussionItem
        ? discussionItem.title
        : storyCommentDraft
          ? '故事修改意见草稿'
          : variationDraft && activeFocus === variationDraft
            ? '双例对照草稿'
            : canvasFocusLabel(state.graph, activeFocus);
  const canvasDraftScope = useMemo(() => {
    if (selection.kind === 'entities')
      return JSON.stringify([
        'canvas',
        'entities',
        selection.nodeIds.toSorted(),
      ]);
    if (selection.kind === 'relationship')
      return JSON.stringify(['canvas', 'relationship', selection.edgeId]);
    return undefined;
  }, [selection]);
  return {
    activeFocus,
    explicitFocus,
    discussionFocus,
    selection,
    label,
    storyCommentDraft,
    variationDraft,
    whatIfDraft,
    composerDraft,
    whatIfFocus,
    receiptId,
    trackDraft,
    referenceLabel,
    actions,
    canvasDraftScope,
    clearPin: () => setPin(undefined),
  };
}
