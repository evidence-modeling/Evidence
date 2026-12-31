import { useCallback, useLayoutEffect, useRef } from 'react';
import { getViewportForBounds, type Viewport } from '@xyflow/react';
import type {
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
  type CanvasViewportFlow,
} from './canvasViewportGeometry';
import type { CanvasViewportMemory } from './CanvasViewport';

interface CanvasViewportFitOptions {
  viewport: CanvasViewportFlow;
  layout: DomainGraphLayout;
  scope: ContextScope | null;
  flowHighlight: FlowHighlightResult | null;
  activeFlowStep: number | null;
  collapsedContexts: string;
  companionFlowControls: boolean;
  expanded: boolean;
  canvasVisible: boolean;
  viewportSized: boolean;
  viewportWidth: number;
  viewportHeight: number;
  viewportMemory?: CanvasViewportMemory;
  primaryId: string | null;
  setHoveredEdgeId: (id: string | null) => void;
}

export function useCanvasViewportFit({
  viewport: { fitBounds, getViewport, setViewport, viewportInitialized },
  layout,
  scope,
  flowHighlight,
  activeFlowStep,
  collapsedContexts,
  companionFlowControls,
  expanded,
  canvasVisible,
  viewportSized,
  viewportWidth: width,
  viewportHeight: height,
  viewportMemory,
  primaryId,
  setHoveredEdgeId,
}: CanvasViewportFitOptions) {
  const bounds =
    scope?.bounds ??
    (!companionFlowControls ? flowHighlight?.bounds : null) ??
    layout.bounds;
  const fitToContent = useCallback(() => {
    if (canvasVisible && viewportSized)
      void fitBounds(bounds, {
        padding: FIT_PADDING,
        duration: reducedMotion() ? 0 : 180,
      });
  }, [bounds, canvasVisible, viewportSized, fitBounds]);
  const scopeId = scope?.contextId ?? null;
  const flowId = companionFlowControls
    ? null
    : (flowHighlight?.storyId ?? null);
  const previous = useRef<{
    width: number;
    height: number;
    scopeId: string | null;
    flowId: string | null;
    step: number | null;
    collapsedContexts: string;
    bounds: typeof bounds;
    expanded: boolean;
  }>(null);
  const beforeExpand = useRef<{
    camera: Viewport;
    width: number;
    height: number;
  }>(null);
  useLayoutEffect(() => {
    if (
      !canvasVisible ||
      !viewportInitialized ||
      !viewportSized ||
      !layout.bounds.width
    )
      return;
    const last = previous.current;
    previous.current = {
      width,
      height,
      scopeId,
      flowId,
      step: activeFlowStep,
      collapsedContexts,
      bounds,
      expanded,
    };
    const fit = () =>
      void fitBounds(bounds, { padding: FIT_PADDING, duration: 0 });
    const recenter = (
      camera: Viewport,
      from: { width: number; height: number },
    ) => {
      if (
        from.width !== width ||
        from.height !== height ||
        !last ||
        last.expanded !== expanded
      )
        void setViewport({
          x: camera.x + (width - from.width) / 2,
          y: camera.y + (height - from.height) / 2,
          zoom: camera.zoom,
        });
    };
    if (!last) {
      const saved = viewportMemory?.current;
      if (
        saved?.scopeId === scopeId &&
        (saved.collapsedContexts ?? '[]') === collapsedContexts
      ) {
        const box =
          nodeBox(layout, saved.nodeId) ??
          (primaryId ? nodeBox(layout, primaryId) : undefined);
        if (box) {
          void setViewport({
            zoom: saved.zoom,
            x:
              width / 2 -
              (box.x + box.width / 2 + (saved.offset?.x ?? 0)) * saved.zoom,
            y:
              height / 2 -
              (box.y + box.height / 2 + (saved.offset?.y ?? 0)) * saved.zoom,
          });
          return;
        }
      }
      fit();
      return;
    }
    if (expanded !== last.expanded) {
      if (expanded) {
        beforeExpand.current = {
          camera: getViewport(),
          width: last.width,
          height: last.height,
        };
        fit();
      } else if (beforeExpand.current) {
        const saved = beforeExpand.current;
        beforeExpand.current = null;
        recenter(saved.camera, saved);
      }
      return;
    }
    if (
      scopeId !== last.scopeId ||
      (!companionFlowControls &&
        (last.flowId !== flowId ||
          (flowId && activeFlowStep === null && last.step !== null) ||
          last.collapsedContexts !== collapsedContexts))
    ) {
      setHoveredEdgeId(null);
      if (companionFlowControls || activeFlowStep === null) fit();
      return;
    }
    if (width !== last.width || height !== last.height) {
      const fitted = getViewportForBounds(
        last.bounds,
        last.width,
        last.height,
        MIN_ZOOM,
        MAX_ZOOM,
        FIT_PADDING,
      );
      const camera = getViewport();
      if (
        Math.abs(camera.x - fitted.x) < 0.5 &&
        Math.abs(camera.y - fitted.y) < 0.5 &&
        Math.abs(camera.zoom - fitted.zoom) < 0.001
      )
        fit();
      else recenter(camera, last);
    }
  }, [
    activeFlowStep,
    bounds,
    canvasVisible,
    collapsedContexts,
    companionFlowControls,
    expanded,
    fitBounds,
    flowId,
    getViewport,
    height,
    layout,
    primaryId,
    scopeId,
    setHoveredEdgeId,
    setViewport,
    viewportInitialized,
    viewportMemory,
    viewportSized,
    width,
  ]);

  return fitToContent;
}
