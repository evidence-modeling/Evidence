import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type RefObject,
} from 'react';
import { useStore, type OnMove } from '@xyflow/react';
import type { ModelSelection } from '@evidence/model-session/view';
import type {
  CameraFollowMode,
  ContextScope,
  DomainGraphLayout,
  FlowHighlightResult,
} from '@evidence/canvas-interaction';
import type { DomainGraph } from '@evidence/model-core';

import type {
  CanvasFocusRequest,
  CanvasViewportMemory,
  ZoomDirection,
} from './CanvasViewport';
import {
  nodeBox,
  reducedMotion,
  type CanvasViewportFlow,
} from './canvasViewportGeometry';
import { useCanvasViewportFit } from './useCanvasViewportFit';
import {
  useCanvasViewportRequests,
  type CanvasFrameRequest,
} from './useCanvasViewportRequests';
import { useCanvasViewportFollow } from './useCanvasViewportFollow';

const nearestNodeId = (layout: DomainGraphLayout, x: number, y: number) => {
  let nearest: string | undefined;
  let distance = Infinity;
  for (const node of layout.nodes) {
    const next = Math.hypot(
      node.worldBox.x + node.worldBox.width / 2 - x,
      node.worldBox.y + node.worldBox.height / 2 - y,
    );
    if (next < distance) {
      nearest = node.nodeId;
      distance = next;
    }
  }
  return nearest;
};

interface CanvasViewportCameraOptions {
  viewport: CanvasViewportFlow;
  canvasRef: RefObject<HTMLDivElement | null>;
  overviewToolbarRef: RefObject<HTMLDivElement | null>;
  layout: DomainGraphLayout;
  graph: DomainGraph;
  scope: ContextScope | null;
  followTargetId?: string;
  expanded: boolean;
  explicitLocation: boolean;
  sourceHopId?: string;
  flowHighlight: FlowHighlightResult | null;
  activeFlowStep: number | null;
  companionFlowControls: boolean;
  cameraMode: CameraFollowMode;
  onCameraModeChange?: (mode: CameraFollowMode) => void;
  frameRequest?: CanvasFrameRequest;
  focusRequest: CanvasFocusRequest | null;
  onConsumeFocusRequest?: (token: number) => void;
  zoomCommand: { direction: ZoomDirection; token: number } | null;
  viewportMemory?: CanvasViewportMemory;
  selection: ModelSelection;
  primaryId: string | null;
  setHoveredEdgeId: (id: string | null) => void;
  collapsedContexts: string;
  canvasVisible: boolean;
  domainFocused: boolean;
}

export function useCanvasViewportCamera({
  viewport,
  canvasRef,
  overviewToolbarRef,
  layout,
  graph,
  scope,
  followTargetId,
  expanded,
  explicitLocation,
  sourceHopId,
  flowHighlight,
  activeFlowStep,
  companionFlowControls,
  cameraMode,
  onCameraModeChange,
  frameRequest,
  focusRequest,
  onConsumeFocusRequest,
  zoomCommand,
  viewportMemory,
  selection,
  primaryId,
  setHoveredEdgeId,
  collapsedContexts,
  canvasVisible,
  domainFocused,
}: CanvasViewportCameraOptions) {
  const {
    zoomIn,
    zoomOut,
    zoomTo,
    getViewport,
    setViewport,
    viewportInitialized,
  } = viewport;
  const framedTurn = useRef<string | undefined>(undefined);
  const hasCompanionStep =
    companionFlowControls && flowHighlight !== null && activeFlowStep !== null;
  const previousCameraMode = useRef(cameraMode);
  const takeOverCamera = useCallback(() => {
    if (companionFlowControls) {
      previousCameraMode.current = 'manual';
      onCameraModeChange?.('manual');
    }
  }, [companionFlowControls, onCameraModeChange]);

  const zoom = useStore((state) => state.transform[2]);
  const stepZoom = useCallback(
    (direction: 'in' | 'out', duration: number) =>
      direction === 'in' ? zoomIn({ duration }) : zoomOut({ duration }),
    [zoomIn, zoomOut],
  );
  const viewportSized = useStore(
    (state) => state.width > 0 && state.height > 0,
  );
  const viewportWidth = useStore((state) => state.width);
  const viewportHeight = useStore((state) => state.height);

  const getVisibleHeight = useCallback(() => {
    const canvas = canvasRef.current;
    const dock = canvas?.querySelector<HTMLElement>(
      '[data-canvas-ai="dock"]:not([hidden], [inert], [hidden] *, [inert] *)',
    );
    if (!canvas || !dock) return viewportHeight;
    const dockTop =
      dock.getBoundingClientRect().top - canvas.getBoundingClientRect().top;
    return dockTop > 0 ? Math.min(dockTop, viewportHeight) : viewportHeight;
  }, [canvasRef, viewportHeight]);

  useLayoutEffect(() => {
    if (
      previousCameraMode.current === 'auto' &&
      cameraMode === 'manual' &&
      viewportInitialized
    )
      void setViewport(getViewport());
    previousCameraMode.current = cameraMode;
  }, [cameraMode, getViewport, setViewport, viewportInitialized]);

  const fitToContent = useCanvasViewportFit({
    viewport,
    layout,
    flowHighlight,
    activeFlowStep,
    scope,
    expanded,
    collapsedContexts,
    companionFlowControls,
    canvasVisible,
    viewportSized,
    viewportWidth,
    viewportHeight,
    viewportMemory,
    primaryId,
    setHoveredEdgeId,
  });

  useCanvasViewportFollow({
    viewport,
    flowHighlight,
    activeFlowStep,
    sourceHopId,
    followTargetId,
    explicitLocation,
    layout,
    cameraMode,
    companionFlowControls,
    canvasVisible,
    viewportSized,
    viewportWidth,
    viewportHeight,
    getVisibleHeight,
  });

  const resettingZoom = useRef(false);
  const rememberViewport = useEffectEvent(() => {
    if (!viewportMemory || !viewportInitialized || !viewportSized) return;
    const viewport = getViewport();
    const x = (viewportWidth / 2 - viewport.x) / viewport.zoom;
    const y = (viewportHeight / 2 - viewport.y) / viewport.zoom;
    const nodeId = primaryId ?? nearestNodeId(layout, x, y);
    if (!nodeId) return;
    const box = nodeBox(layout, nodeId);
    viewportMemory.current = {
      nodeId,
      zoom: resettingZoom.current ? 1 : viewport.zoom,
      scopeId: scope?.contextId ?? null,
      collapsedContexts,
      offset: box
        ? { x: x - (box.x + box.width / 2), y: y - (box.y + box.height / 2) }
        : undefined,
    };
  });
  useLayoutEffect(() => () => rememberViewport(), []);
  const resetZoom = useCallback(
    (duration: number) => {
      resettingZoom.current = true;
      void zoomTo(1, { duration }).finally(() => {
        resettingZoom.current = false;
      });
    },
    [zoomTo],
  );

  useCanvasViewportRequests({
    viewport,
    canvasRef,
    overviewToolbarRef,
    focusRequest,
    onConsumeFocusRequest,
    graph,
    layout,
    contextScope: scope,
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
    domainFocused,
    zoomCommand,
    selection,
    takeOverCamera,
    stepZoom,
    fitToContent,
    resetZoom,
  });

  const onMoveStart: OnMove = (event) => {
    if (event === null) return;
    if (companionFlowControls) takeOverCamera();
    else if (activeFlowStep !== null) onCameraModeChange?.('manual');
  };

  const runHudCommand = (command: 'in' | 'out' | 'reset' | 'fit') => {
    takeOverCamera();
    if (command === 'fit') fitToContent();
    else {
      const duration = reducedMotion() ? 0 : 120;
      if (command === 'reset') resetZoom(duration);
      else void stepZoom(command, duration);
    }
  };

  return { zoom, viewportWidth, onMoveStart, runHudCommand };
}
