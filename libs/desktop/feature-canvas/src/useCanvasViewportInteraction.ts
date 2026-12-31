import { useMemo } from 'react';
import type { CollapsedContextProjection } from '@evidence/canvas-interaction';

import type { CanvasInteraction } from './CanvasInteractionContext';
import type { FlowPlaybackControls } from './FlowActiveBanner';

interface CanvasViewportInteractionOptions
  extends Pick<
    CanvasInteraction,
    | 'graph'
    | 'viewMode'
    | 'routeLabels'
    | 'flowActive'
    | 'activeFlowId'
    | 'selectStoryOnActivate'
    | 'activeFlowStep'
    | 'onSelectFlowStep'
    | 'onPreviewFlowStep'
    | 'onOpenDomain'
    | 'onViewConcept'
    | 'onFoldContext'
    | 'onRevealCollapsedNode'
    | 'onQuickMutate'
    | 'onDispatchIntent'
    | 'onSelectNode'
    | 'onSelectEdge'
    | 'onHoverEdge'
  > {
  companionFlowControls: boolean;
  playback?: Pick<
    FlowPlaybackControls,
    'onSelectFork' | 'entityToStories' | 'providersBySlot' | 'onNavigateStory'
  >;
  projection?: CollapsedContextProjection;
}

export function useCanvasViewportInteraction({
  graph,
  viewMode,
  routeLabels,
  flowActive,
  activeFlowId,
  companionFlowControls,
  selectStoryOnActivate,
  playback,
  activeFlowStep,
  onSelectFlowStep,
  onPreviewFlowStep,
  onHoverEdge,
  projection,
  onOpenDomain,
  onViewConcept,
  onFoldContext,
  onRevealCollapsedNode,
  onQuickMutate,
  onDispatchIntent,
  onSelectNode,
  onSelectEdge,
}: CanvasViewportInteractionOptions) {
  return useMemo<CanvasInteraction>(
    () => ({
      viewMode,
      routeLabels,
      flowActive,
      explicitStoryNavigation: companionFlowControls,
      selectStoryOnActivate,
      onSelectFork: playback?.onSelectFork,
      activeFlowId,
      entityToStories: playback?.entityToStories,
      providersBySlot: playback?.providersBySlot,
      onNavigateStory: playback?.onNavigateStory,
      activeFlowStep,
      onSelectFlowStep,
      onPreviewFlowStep,
      onHoverEdge,
      graph,
      placeholders: projection?.placeholders,
      edgeOrigins: projection?.edgeOrigins,
      onOpenDomain,
      onViewConcept,
      onFoldContext,
      onRevealCollapsedNode,
      onQuickMutate,
      onDispatchIntent,
      onSelectNode,
      onSelectEdge,
    }),
    [
      graph,
      companionFlowControls,
      selectStoryOnActivate,
      playback?.onSelectFork,
      activeFlowId,
      playback?.entityToStories,
      playback?.providersBySlot,
      playback?.onNavigateStory,
      onSelectNode,
      onSelectEdge,
      flowActive,
      activeFlowStep,
      onSelectFlowStep,
      onPreviewFlowStep,
      viewMode,
      routeLabels,
      projection,
      onOpenDomain,
      onViewConcept,
      onFoldContext,
      onHoverEdge,
      onRevealCollapsedNode,
      onQuickMutate,
      onDispatchIntent,
    ],
  );
}
