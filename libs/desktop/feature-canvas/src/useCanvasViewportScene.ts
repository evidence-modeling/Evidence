import { useMemo } from 'react';
import {
  computeHighlight,
  emptyHighlight,
  type CollapsedContextProjection,
  type HighlightResult,
} from '@evidence/canvas-interaction';

import { useCanvasChainPresentation } from './CanvasChainPresentation';
import {
  convertLayoutToReactFlow,
  projectLiveChainEdges,
  type ConvertLayoutInput,
} from './useReactFlowAdapter';

interface CanvasViewportSceneOptions
  extends Pick<
    ConvertLayoutInput,
    | 'layout'
    | 'graph'
    | 'selection'
    | 'flowHighlight'
    | 'activeFlowStep'
    | 'activeStoryPath'
    | 'storySummaries'
    | 'storyScenes'
    | 'traceHop'
    | 'scope'
    | 'overlay'
    | 'summaries'
    | 'hoveredEdgeId'
    | 'diagnostics'
  > {
  projection?: CollapsedContextProjection;
  primaryId: string | null;
}

export function useCanvasViewportScene({
  layout,
  graph,
  projection,
  selection,
  flowHighlight,
  activeFlowStep,
  activeStoryPath,
  storySummaries,
  storyScenes,
  traceHop,
  scope,
  overlay,
  summaries,
  hoveredEdgeId,
  diagnostics,
  primaryId,
}: CanvasViewportSceneOptions) {
  const { overlay: chainOverlay } = useCanvasChainPresentation();
  const visibleGraph = projection?.graph ?? graph;
  const hiddenLabels = useMemo(
    () =>
      new Map(
        Array.from(projection?.edgeOrigins ?? [], ([id, origins]) => [
          id,
          origins.hiddenEntityRefs.map(
            (ref) => graph.getEntity(ref)?.label ?? ref,
          ),
        ]),
      ),
    [projection, graph],
  );

  const focusNodeId = flowHighlight ? null : primaryId;
  const highlight = useMemo<HighlightResult>(
    () =>
      flowHighlight
        ? emptyHighlight()
        : computeHighlight({
            graph: visibleGraph,
            layout,
            activeNodeId: focusNodeId,
          }),
    [flowHighlight, visibleGraph, layout, focusNodeId],
  );

  const { nodes, edges } = useMemo(
    () =>
      convertLayoutToReactFlow({
        layout,
        graph,
        hiddenLabels,
        selection,
        flowHighlight,
        activeFlowStep,
        activeStoryPath,
        storySummaries,
        storyScenes,
        traceHop,
        focusNodeId,
        highlightedNodeIds: highlight.nodeIds,
        highlightedEdgeIds: highlight.edgeIds,
        highlightedContextIds: highlight.contextIds,
        dimmed: highlight.dimmed,
        scope,
        overlay,
        edgeOrigins: projection?.edgeOrigins,
        summaries,
        hoveredEdgeId,
        ...(diagnostics === undefined ? {} : { diagnostics }),
      }),
    [
      layout,
      graph,
      hiddenLabels,
      selection,
      flowHighlight,
      activeFlowStep,
      activeStoryPath,
      storySummaries,
      storyScenes,
      traceHop,
      focusNodeId,
      highlight,
      scope,
      overlay,
      projection?.edgeOrigins,
      summaries,
      hoveredEdgeId,
      diagnostics,
    ],
  );
  const canvasEdges = useMemo(() => {
    return chainOverlay
      ? [...edges, ...projectLiveChainEdges(layout, chainOverlay, scope)]
      : edges;
  }, [edges, chainOverlay, layout, scope]);

  return { nodes, edges: canvasEdges, liveChain: !!chainOverlay };
}
