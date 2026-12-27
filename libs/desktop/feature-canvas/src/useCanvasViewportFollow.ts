import { useEffect, useEffectEvent, useRef, type RefObject } from 'react';
import { getViewportForBounds, type Viewport } from '@xyflow/react';
import {
  computeCameraFollow,
  computeReadingViewport,
  MIN_READING_ZOOM,
  type CameraFollowMode,
  type ContextScope,
  type DomainGraphLayout,
  type FlowHighlightResult,
} from '@evidence/canvas-interaction';

import {
  FIT_PADDING,
  MAX_ZOOM,
  MIN_ZOOM,
  reducedMotion,
  type CanvasBoard,
  type CanvasViewportFlow,
} from './canvasViewportGeometry';

import type { CanvasFrameRequest } from './useCanvasViewportRequests';

type StoryPath = { nodeIds: ReadonlySet<string> };

interface CanvasViewportFollowOptions {
  viewport: Pick<
    CanvasViewportFlow,
    'getViewport' | 'setViewport' | 'setCenter' | 'viewportInitialized'
  >;
  canvasRef: RefObject<HTMLDivElement | null>;
  flowHighlight: FlowHighlightResult | null;
  activeFlowStep: number | null;
  sourceHopId?: string;
  layout: DomainGraphLayout;
  collapsedContexts: string;
  stepScope: ContextScope | null;
  storyPath: StoryPath | null | undefined;
  cameraMode: CameraFollowMode;
  board: CanvasBoard;
  followCompanionStep: boolean;
  companionFlowControls: boolean;
  frameRequest?: CanvasFrameRequest;
  framedTurn: RefObject<string | undefined>;
  canvasVisible: boolean;
  viewportSized: boolean;
  viewportWidth: number;
  viewportHeight: number;
  getVisibleHeight: () => number;
  readingFit: Viewport | null;
  fitContentBounds: (duration: number) => void;
  fitToContent: () => void;
}

export function useCanvasViewportFollow({
  viewport: { getViewport, setViewport, setCenter, viewportInitialized },
  canvasRef,
  flowHighlight,
  activeFlowStep,
  sourceHopId,
  layout,
  collapsedContexts,
  stepScope,
  storyPath,
  cameraMode,
  board,
  followCompanionStep,
  companionFlowControls,
  frameRequest,
  framedTurn,
  canvasVisible,
  viewportSized,
  viewportWidth,
  viewportHeight,
  getVisibleHeight,
  readingFit,
  fitContentBounds,
  fitToContent,
}: CanvasViewportFollowOptions) {
  const companionFrameRequest = followCompanionStep ? frameRequest : undefined;
  const stepTarget =
    sourceHopId ??
    (activeFlowStep !== null &&
      flowHighlight?.orderedSteps.find(
        ({ sequence }) => sequence === activeFlowStep,
      )?.nodeId);
  const stepBox = stepTarget
    ? layout.nodeById.get(stepTarget)?.worldBox
    : undefined;
  const flowId = flowHighlight?.storyId;
  // A visibility change alone isn't a camera command. Coalesce hidden changes
  // and use the latest geometry, not React Flow's pre-resize measurement.
  const pendingFollow = useRef(false);
  const lastFollowTarget = useRef<{
    key: string;
    layout: DomainGraphLayout;
    placed: boolean;
    width: number;
    height: number;
    collapsedContexts: string;
  }>(null);
  const followTarget = JSON.stringify([
    flowId,
    activeFlowStep,
    sourceHopId,
    cameraMode,
    board,
  ]);
  const followStep = useEffectEvent(() => {
    if (!canvasVisible || !viewportInitialized || !viewportSized) return;
    const canvas = canvasRef.current;
    if (
      canvas &&
      (canvas.offsetWidth !== viewportWidth ||
        canvas.offsetHeight !== viewportHeight)
    )
      return;
    pendingFollow.current = false;
    if (!stepBox || cameraMode === 'manual') return;
    const camera = getViewport();
    if (readingFit && readingFit.zoom >= MIN_READING_ZOOM) {
      if (
        Math.abs(camera.zoom - readingFit.zoom) > 0.001 ||
        Math.abs(camera.x - readingFit.x) > 0.5 ||
        Math.abs(camera.y - readingFit.y) > 0.5
      )
        fitContentBounds(0);
      return;
    }
    if (stepScope && board !== 'reading') {
      const { x, y, width, height } = stepScope.bounds;
      const margin = 32;
      const fits =
        x * camera.zoom + camera.x >= margin &&
        y * camera.zoom + camera.y >= margin &&
        (x + width) * camera.zoom + camera.x <= viewportWidth - margin &&
        (y + height) * camera.zoom + camera.y <= viewportHeight - margin;
      if (!companionFlowControls) {
        if (!fits) fitToContent();
        return;
      }
      if (fits && camera.zoom >= MIN_READING_ZOOM) return;
      const target = getViewportForBounds(
        stepScope.bounds,
        viewportWidth,
        viewportHeight,
        MIN_ZOOM,
        MAX_ZOOM,
        FIT_PADDING,
      );
      if (target.zoom >= MIN_READING_ZOOM) {
        fitToContent();
        return;
      }
    }
    if (followCompanionStep) {
      const relatedBoxes = [];
      for (const id of storyPath?.nodeIds ?? []) {
        const box = layout.nodeById.get(id)?.worldBox;
        if (box && box !== stepBox) relatedBoxes.push(box);
      }
      const target = computeReadingViewport(
        { ...camera, width: viewportWidth, height: getVisibleHeight() },
        stepBox,
        relatedBoxes,
      );
      if (
        target.x !== camera.x ||
        target.y !== camera.y ||
        target.zoom !== camera.zoom
      )
        void setViewport(target, { duration: reducedMotion() ? 0 : 360 });
      return;
    }
    const actor =
      activeFlowStep !== null &&
      flowHighlight?.stepParticipants.get(activeFlowStep)?.actorNodeId;
    const decision = computeCameraFollow({
      mode: cameraMode,
      workObjectBox: stepBox,
      actorBox: actor ? (layout.nodeById.get(actor)?.worldBox ?? null) : null,
      viewport: {
        ...camera,
        width: viewportWidth,
        height: viewportHeight,
      },
      speed: 1,
      isPlaybackStart: false,
      reducedMotion: reducedMotion(),
    });
    if (decision.center && decision.zoom) {
      // The safe area begins at 140px and ends 72px above the bottom.
      // setCenter targets the whole pane, so offset by half that difference.
      void setCenter(
        decision.center.x,
        decision.center.y - 34 / decision.zoom,
        { zoom: decision.zoom, duration: decision.duration },
      );
    }
  });
  useEffect(() => {
    const previous = lastFollowTarget.current;
    const frameStep =
      companionFrameRequest &&
      !companionFrameRequest.skip &&
      framedTurn.current !== companionFrameRequest.turnId;
    if (
      !companionFlowControls ||
      frameStep ||
      previous?.key !== followTarget ||
      (previous.layout !== layout &&
        previous.collapsedContexts === collapsedContexts &&
        (followCompanionStep || board !== 'model')) ||
      (followCompanionStep &&
        (previous.width !== viewportWidth ||
          previous.height !== viewportHeight)) ||
      (!previous.placed &&
        stepBox &&
        previous.collapsedContexts === collapsedContexts)
    )
      pendingFollow.current = true;
    lastFollowTarget.current = {
      key: followTarget,
      layout,
      placed: !!stepBox,
      collapsedContexts,
      width: viewportWidth,
      height: viewportHeight,
    };
    if (pendingFollow.current) followStep();
  }, [
    companionFlowControls,
    followCompanionStep,
    companionFrameRequest,
    framedTurn,
    followTarget,
    board,
    layout,
    collapsedContexts,
    stepBox,
    viewportInitialized,
    viewportSized,
    viewportWidth,
    viewportHeight,
  ]);

  useEffect(() => {
    if (canvasVisible && pendingFollow.current) followStep();
  }, [canvasVisible]);
}
