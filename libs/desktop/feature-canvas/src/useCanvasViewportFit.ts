import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { getViewportForBounds, type Viewport } from '@xyflow/react';
import type {
  CameraFollowMode,
  ContextScope,
  DomainGraphLayout,
  FlowHighlightResult,
} from '@evidence/canvas-interaction';

import {
  FIT_PADDING,
  MAX_ZOOM,
  MIN_ZOOM,
  nodeBox,
  reducedMotion,
  type CanvasBoard,
  type CanvasViewportFlow,
} from './canvasViewportGeometry';
import {
  fitReadingStepOverview,
  type ReadingStepLayout,
} from './state/readingStepLayout';
import { boundsOf } from './useReactFlowAdapter';
import type { CanvasViewportMemory } from './CanvasViewport';

interface CanvasViewportFitOptions {
  viewport: Pick<
    CanvasViewportFlow,
    | 'fitBounds'
    | 'getViewport'
    | 'setViewport'
    | 'setCenter'
    | 'viewportInitialized'
  >;
  layout: DomainGraphLayout;
  reading: ReadingStepLayout | null;
  stepScope: ContextScope | null;
  contextScope: ContextScope | null;
  flowHighlight: FlowHighlightResult | null;
  activeFlowStep: number | null;
  collapsedContexts: string;
  companionFlowControls: boolean;
  followCompanionStep: boolean;
  cameraMode: CameraFollowMode;
  board: CanvasBoard;
  canvasVisible: boolean;
  viewportSized: boolean;
  viewportWidth: number;
  viewportHeight: number;
  viewportMemory?: CanvasViewportMemory;
  primaryId: string | null;
  setHoveredEdgeId: (id: string | null) => void;
}

export function useCanvasViewportFit({
  viewport: {
    fitBounds,
    getViewport,
    setViewport,
    setCenter,
    viewportInitialized,
  },
  layout,
  reading,
  stepScope,
  contextScope,
  flowHighlight,
  activeFlowStep,
  collapsedContexts,
  companionFlowControls,
  followCompanionStep,
  cameraMode,
  board,
  canvasVisible,
  viewportSized,
  viewportWidth,
  viewportHeight,
  viewportMemory,
  primaryId,
  setHoveredEdgeId,
}: CanvasViewportFitOptions) {
  const fitArea = useMemo(
    () =>
      reading?.layout.bounds ??
      stepScope?.bounds ??
      contextScope?.bounds ??
      flowHighlight?.bounds ??
      boundsOf(layout, null),
    [reading, stepScope, contextScope, flowHighlight, layout],
  );
  const readingFit = useMemo(
    () =>
      reading
        ? fitReadingStepOverview(
            reading,
            viewportWidth,
            viewportHeight,
            MIN_ZOOM,
          )
        : null,
    [reading, viewportWidth, viewportHeight],
  );
  const fitContentBounds = useCallback(
    (duration: number) => {
      if (!canvasVisible || !viewportSized) return;
      if (readingFit) {
        void setViewport(readingFit, { duration });
        return;
      }
      void fitBounds(fitArea, {
        padding: FIT_PADDING,
        duration,
      });
    },
    [fitBounds, fitArea, canvasVisible, viewportSized, readingFit, setViewport],
  );
  const fitToContent = useCallback(
    () => fitContentBounds(reducedMotion() ? 0 : 180),
    [fitContentBounds],
  );

  const previousFit = useRef<{
    key: string;
    flowId: string | null;
    bounds: typeof fitArea;
    step: number | null;
    collapsedContexts: string;
    layout: DomainGraphLayout;
    width: number;
    height: number;
    board: CanvasBoard;
  } | null>(null);

  const boardViews = useRef(new Map<CanvasBoard, Viewport>());
  useLayoutEffect(() => {
    if (
      !canvasVisible ||
      !viewportInitialized ||
      !viewportSized ||
      layout.bounds.width === 0
    )
      return;
    const scopeId = contextScope?.contextId ?? null;
    const flowId = flowHighlight?.storyId ?? null;
    const key = JSON.stringify([scopeId, flowId]);
    const previous = previousFit.current;
    previousFit.current = {
      key,
      flowId,
      bounds: fitArea,
      step: activeFlowStep,
      layout,
      collapsedContexts,
      width: viewportWidth,
      height: viewportHeight,
      board,
    };
    if (companionFlowControls) {
      if (previous) {
        if (previous.key !== key) {
          boardViews.current.delete('reading');
          boardViews.current.delete('detail');
        }
        if (previous.board !== board) {
          if (previous.key === key || previous.board === 'model')
            boardViews.current.set(previous.board, getViewport());
          if (followCompanionStep) return;
          const saved = boardViews.current.get(board);
          if (saved && (cameraMode === 'manual' || board === 'model')) {
            void setViewport(saved);
            return;
          }
          fitContentBounds(0);
          return;
        }
        if (cameraMode === 'manual' || followCompanionStep) return;
        if (
          (activeFlowStep === null &&
            (previous.key !== key || previous.step !== null)) ||
          (previous.layout.nodes.length === 0 && layout.nodes.length > 0)
        ) {
          fitContentBounds(0);
          return;
        }
        if (board !== 'model' || previous.key !== key) return;
      }
      if (followCompanionStep) return;
      // The mounted companion keeps its transform across collapse and lens changes.
    }
    if (
      !companionFlowControls &&
      ((previous?.flowId ?? null) !== flowId ||
        (flowId && activeFlowStep === null && previous?.step != null) ||
        (previous && previous.collapsedContexts !== collapsedContexts))
    ) {
      // Refitting can move the inspected edge away from the pointer.
      setHoveredEdgeId(null);
      if (activeFlowStep !== null) return;
      if (previous) fitToContent();
      else fitContentBounds(0);
      return;
    }
    if (previous?.key === key) {
      // Resizable editor panes can report a narrow first measurement. Keep a
      // fitted board centered as the pane settles, preserving an intentional pan or zoom.
      if (
        previous.width !== viewportWidth ||
        previous.height !== viewportHeight
      ) {
        const fitted = getViewportForBounds(
          previous.bounds,
          previous.width,
          previous.height,
          MIN_ZOOM,
          MAX_ZOOM,
          FIT_PADDING,
        );
        const camera = getViewport();
        if (
          camera.x === fitted.x &&
          camera.y === fitted.y &&
          camera.zoom === fitted.zoom
        ) {
          fitContentBounds(0);
          return;
        }
      }
      if (previous.layout === layout) return;
      if (previous.layout.nodes.length === 0 && layout.nodes.length > 0) {
        fitToContent();
        return;
      }
      return;
    }
    if (
      !previous &&
      viewportMemory?.current?.scopeId === scopeId &&
      (viewportMemory.current.collapsedContexts ?? '[]') === collapsedContexts
    ) {
      const memory = viewportMemory.current;
      const nodeId = primaryId ?? memory.nodeId;
      const remembered = nodeBox(layout, nodeId);
      if (remembered) {
        const offset = nodeId === memory.nodeId ? memory.offset : undefined;
        void setCenter(
          remembered.x + remembered.width / 2 + (offset?.x ?? 0),
          remembered.y + remembered.height / 2 + (offset?.y ?? 0),
          { zoom: memory.zoom, duration: 0 },
        );
        return;
      }
    }
    // On startup, frame the model immediately instead of animating from 100%.
    if (previous === null) fitContentBounds(0);
    else fitToContent();
    setHoveredEdgeId(null);
  }, [
    fitContentBounds,
    activeFlowStep,
    flowHighlight,
    fitArea,
    collapsedContexts,
    fitToContent,
    layout,
    contextScope,
    board,
    followCompanionStep,
    setViewport,
    canvasVisible,
    companionFlowControls,
    cameraMode,
    viewportInitialized,
    viewportSized,
    getViewport,
    setCenter,
    primaryId,
    viewportWidth,
    viewportHeight,
    viewportMemory,
    setHoveredEdgeId,
  ]);

  return { readingFit, fitContentBounds, fitToContent };
}
