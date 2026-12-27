import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { getViewportForBounds } from '@xyflow/react';
import {
  boundsOfRects,
  type CameraFollowMode,
  type ContextScope,
  type DomainGraphLayout,
  type Point,
} from '@evidence/canvas-interaction';
import {
  selectedNodeIdsOf,
  type ModelSelection,
} from '@evidence/model-session/view';
import type { DomainGraph } from '@evidence/model-core';
import { ownerContextOf } from '@evidence/schema';

import { edgeGuideBetween } from './canvasOverlay';
import {
  centerOf,
  FIT_PADDING,
  MAX_ZOOM,
  MIN_ZOOM,
  nodeBox,
  reducedMotion,
  type CanvasViewportFlow,
} from './canvasViewportGeometry';
import type { CanvasFocusRequest, ZoomDirection } from './CanvasViewport';
import { longestSegmentMidpoint } from './edgeLabels';
import { boundsOf } from './useReactFlowAdapter';

export interface CanvasFrameRequest {
  turnId: string;
  nodeIds: readonly string[];
  initial: boolean;
  skip?: boolean;
}

/** The box a "zoom to selection" request should frame. */
const selectedBox = (layout: DomainGraphLayout, selection: ModelSelection) => {
  const points =
    selection.kind === 'relationship'
      ? layout.edges.find((edge) => edge.relationshipId === selection.edgeId)
          ?.points
      : selectedNodeIdsOf(selection).flatMap((id) => {
          const box = nodeBox(layout, id);
          return box
            ? [
                { x: box.x, y: box.y },
                { x: box.x + box.width, y: box.y + box.height },
              ]
            : [];
        });
  if (!points?.length) return null;
  const x = Math.min(...points.map((p) => p.x)),
    y = Math.min(...points.map((p) => p.y));
  return {
    x,
    y,
    width: Math.max(1, ...points.map((p) => p.x - x)),
    height: Math.max(1, ...points.map((p) => p.y - y)),
  };
};

interface CanvasViewportRequestOptions {
  viewport: Pick<
    CanvasViewportFlow,
    | 'fitBounds'
    | 'getZoom'
    | 'getViewport'
    | 'setCenter'
    | 'setViewport'
    | 'viewportInitialized'
  >;
  canvasRef: RefObject<HTMLDivElement | null>;
  overviewToolbarRef: RefObject<HTMLDivElement | null>;
  frameRequest?: CanvasFrameRequest;
  framedTurn: RefObject<string | undefined>;
  cameraMode: CameraFollowMode;
  hasCompanionStep: boolean;
  storyRange: 'step' | 'story';
  domainFocused: boolean;
  zoomCommand: { direction: ZoomDirection; token: number } | null;
  selection: ModelSelection;
  takeOverCamera: () => void;
  stepZoom: (direction: 'in' | 'out', duration: number) => Promise<boolean>;
  fitToContent: () => void;
  resetZoom: (duration: number) => void;
  focusRequest: CanvasFocusRequest | null;
  onConsumeFocusRequest?: (token: number) => void;
  graph: DomainGraph;
  layout: DomainGraphLayout;
  contextScope: ContextScope | null;
  canvasVisible: boolean;
  viewportSized: boolean;
  viewportWidth: number;
  viewportHeight: number;
  getVisibleHeight: () => number;
  setHoveredEdgeId: (id: string | null) => void;
}

export function useCanvasViewportRequests({
  viewport: {
    fitBounds,
    getZoom,
    getViewport,
    setCenter,
    setViewport,
    viewportInitialized,
  },
  canvasRef,
  overviewToolbarRef,
  focusRequest,
  onConsumeFocusRequest,
  graph,
  layout,
  contextScope,
  canvasVisible,
  viewportSized,
  viewportWidth,
  viewportHeight,
  getVisibleHeight,
  setHoveredEdgeId,
  frameRequest,
  framedTurn,
  cameraMode,
  hasCompanionStep,
  storyRange,
  domainFocused,
  zoomCommand,
  selection,
  takeOverCamera,
  stepZoom,
  fitToContent,
  resetZoom,
}: CanvasViewportRequestOptions) {
  const lastZoomToken = useRef<number | null>(null);
  useEffect(() => {
    if (
      !canvasVisible ||
      !viewportSized ||
      zoomCommand === null ||
      lastZoomToken.current === zoomCommand.token
    ) {
      return;
    }
    lastZoomToken.current = zoomCommand.token;
    const duration = reducedMotion() ? 0 : 140;

    takeOverCamera();
    if (zoomCommand.direction === 'fit') {
      fitToContent();
      return;
    }

    if (zoomCommand.direction === 'reset') {
      resetZoom(duration);
      return;
    }

    if (zoomCommand.direction === 'selection') {
      const box = selectedBox(layout, selection);
      if (box === null) return;
      void fitBounds(box, {
        padding: 0.9,
        duration: reducedMotion() ? 0 : 250,
      });
      return;
    }

    void stepZoom(zoomCommand.direction, duration);
  }, [
    zoomCommand,
    canvasVisible,
    viewportSized,
    takeOverCamera,
    fitToContent,
    fitBounds,
    layout,
    selection,
    stepZoom,
    resetZoom,
  ]);

  const referenceBox = useCallback(
    (id: string) => {
      const box = nodeBox(layout, id);
      if (box) return box;
      const owner = ownerContextOf(graph.getEntity(id));
      // The business projection can represent an internal object only by its context.
      return owner ? nodeBox(layout, owner) : undefined;
    },
    [graph, layout],
  );
  const lastFocusToken = useRef<number | null>(null);
  useEffect(() => {
    if (
      !canvasVisible ||
      !viewportInitialized ||
      !viewportSized ||
      focusRequest === null ||
      lastFocusToken.current === focusRequest.token
    ) {
      return;
    }

    if ('viewport' in focusRequest || 'fit' in focusRequest) {
      lastFocusToken.current = focusRequest.token;
      if ('viewport' in focusRequest) {
        void setViewport(focusRequest.viewport, { duration: 0 });
      } else {
        const bounds = boundsOf(
          layout,
          focusRequest.fit === 'scope' ? contextScope : null,
        );
        void fitBounds(bounds, { padding: FIT_PADDING, duration: 0 });
      }
      const toolbar = overviewToolbarRef.current;
      if (toolbar) {
        const { activeElement, body } = toolbar.ownerDocument;
        if (
          activeElement === body ||
          (toolbar.contains(activeElement) &&
            activeElement?.matches(':disabled'))
        ) {
          toolbar
            .querySelector<HTMLElement>('button:not(:disabled)')
            ?.focus({ preventScroll: true });
        }
      }
      onConsumeFocusRequest?.(focusRequest.token);
      return;
    }

    const visibleHeight = focusRequest.aboveAiDock
      ? getVisibleHeight()
      : viewportHeight;
    const duration = reducedMotion() ? 0 : 250;

    if ('nodeIds' in focusRequest) {
      const boxes = focusRequest.nodeIds.map(referenceBox);
      if (!boxes.every((box) => box !== undefined)) return;
      const bounds = boundsOfRects(boxes);
      if (bounds === null) return;
      lastFocusToken.current = focusRequest.token;
      void setViewport(
        getViewportForBounds(
          bounds,
          viewportWidth,
          visibleHeight,
          MIN_ZOOM,
          MAX_ZOOM,
          0.5,
        ),
        { duration },
      );
      onConsumeFocusRequest?.(focusRequest.token);
      return;
    }

    let point: Point | undefined;
    if ('edgeId' in focusRequest) {
      const { edgeId } = focusRequest;
      const route = layout.edgeById.get(edgeId);
      if (route) {
        point = longestSegmentMidpoint(route.points);
        setHoveredEdgeId(edgeId);
      } else {
        const edge = graph.getRelationship(edgeId);
        if (edge) {
          const source = referenceBox(edge.sourceRef);
          const target = referenceBox(edge.targetRef);
          const endpoint = source ?? target;
          if (source && target) point = edgeGuideBetween(source, target).point;
          else if (endpoint) point = centerOf(endpoint);
        }
      }
    } else {
      const box = referenceBox(focusRequest.nodeId);
      if (box) point = centerOf(box);
    }
    if (point === undefined) return;

    lastFocusToken.current = focusRequest.token;
    if (focusRequest.focusElement && 'nodeId' in focusRequest) {
      const id = CSS.escape(focusRequest.nodeId);
      canvasRef.current
        ?.querySelector<HTMLElement>(
          `[data-node-id="${id}"], button[data-context-toggle="${id}"]`,
        )
        ?.focus({ preventScroll: true });
    }
    const currentZoom = getZoom();
    void setCenter(
      point.x,
      point.y + (viewportHeight - visibleHeight) / (2 * currentZoom),
      {
        zoom: currentZoom,
        duration,
      },
    );
    onConsumeFocusRequest?.(focusRequest.token);
  }, [
    focusRequest,
    canvasRef,
    overviewToolbarRef,
    setHoveredEdgeId,
    onConsumeFocusRequest,
    canvasVisible,
    contextScope,
    graph,
    layout,
    referenceBox,
    setCenter,
    setViewport,
    fitBounds,
    getZoom,
    getVisibleHeight,
    viewportHeight,
    viewportWidth,
    viewportInitialized,
    viewportSized,
  ]);
  useEffect(() => {
    if (!frameRequest || framedTurn.current === frameRequest.turnId) return;
    // A committed companion step follows its receipt as the updated layout lands.
    if (
      frameRequest.skip ||
      cameraMode === 'manual' ||
      hasCompanionStep ||
      storyRange === 'step' ||
      contextScope ||
      domainFocused
    ) {
      framedTurn.current = frameRequest.turnId;
      return;
    }
    if (!canvasVisible || !viewportInitialized || !viewportSized) return;
    const boxes = frameRequest.nodeIds.map((id) => nodeBox(layout, id));
    if (!boxes.every((box) => box !== undefined)) return;
    const bounds = boundsOfRects(boxes);
    if (!bounds) return;
    framedTurn.current = frameRequest.turnId;
    const camera = getViewport();
    const height = getVisibleHeight();
    const margin = 32;
    if (
      !frameRequest.initial &&
      bounds.x * camera.zoom + camera.x >= margin &&
      bounds.y * camera.zoom + camera.y >= 64 &&
      (bounds.x + bounds.width) * camera.zoom + camera.x <=
        viewportWidth - margin &&
      (bounds.y + bounds.height) * camera.zoom + camera.y <= height - 80
    )
      return;
    const target = getViewportForBounds(
      bounds,
      viewportWidth,
      Math.max(1, height - 144),
      MIN_ZOOM,
      frameRequest.initial ? 1 : camera.zoom,
      0.22,
    );
    void setViewport(
      { ...target, y: target.y + 64 },
      { duration: reducedMotion() ? 0 : 280 },
    );
  }, [
    frameRequest,
    framedTurn,
    cameraMode,
    hasCompanionStep,
    storyRange,
    contextScope,
    domainFocused,
    canvasVisible,
    getVisibleHeight,
    getViewport,
    layout,
    setViewport,
    viewportInitialized,
    viewportSized,
    viewportWidth,
  ]);
}
