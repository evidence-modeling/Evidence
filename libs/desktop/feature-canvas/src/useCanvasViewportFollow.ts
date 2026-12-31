import { useEffect, useEffectEvent, useRef } from 'react';
import {
  computeCameraFollow,
  type CameraFollowMode,
  type DomainGraphLayout,
  type FlowHighlightResult,
} from '@evidence/canvas-interaction';
import {
  centerOf,
  nodeBox,
  reducedMotion,
  type CanvasViewportFlow,
} from './canvasViewportGeometry';

interface CanvasViewportFollowOptions {
  viewport: CanvasViewportFlow;
  flowHighlight: FlowHighlightResult | null;
  activeFlowStep: number | null;
  sourceHopId?: string;
  followTargetId?: string;
  explicitLocation: boolean;
  layout: DomainGraphLayout;
  cameraMode: CameraFollowMode;
  companionFlowControls: boolean;
  canvasVisible: boolean;
  viewportSized: boolean;
  viewportWidth: number;
  viewportHeight: number;
  getVisibleHeight: () => number;
}

export function useCanvasViewportFollow({
  viewport: { getViewport, setCenter, viewportInitialized },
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
}: CanvasViewportFollowOptions) {
  const step =
    activeFlowStep === null
      ? undefined
      : flowHighlight?.orderedSteps.find(
          ({ sequence }) => sequence === activeFlowStep,
        );
  const target = sourceHopId ?? followTargetId ?? step?.nodeId;
  const box = target ? nodeBox(layout, target) : undefined;
  const stepKey = step && `${step.storyId}:${step.stepId}:${step.sequence}`;
  const last = useRef<{ key: string; placed: boolean }>(null);
  const follow = useEffectEvent(() => {
    if (!canvasVisible || !viewportInitialized || !viewportSized) return;
    const key = JSON.stringify([
      flowHighlight?.storyId,
      stepKey,
      target,
      cameraMode,
    ]);
    const previous = last.current;
    last.current = { key, placed: !!box };
    if (!box || cameraMode === 'manual' || explicitLocation) return;
    if (companionFlowControls) {
      // The default first step is a reading anchor, not a request to move the camera.
      if (
        (!previous && !sourceHopId) ||
        (previous?.key === key && previous.placed)
      )
        return;
      const camera = getViewport();
      const height = getVisibleHeight();
      const center = centerOf(box);
      const x = camera.x + center.x * camera.zoom;
      const y = camera.y + center.y * camera.zoom;
      if (x >= 0 && x <= viewportWidth && y >= 0 && y <= height) return;
      void setCenter(
        center.x,
        center.y + (viewportHeight - height) / (2 * camera.zoom),
        {
          zoom: camera.zoom,
          duration: reducedMotion() ? 0 : 250,
        },
      );
      return;
    }
    if (previous?.key === key && previous.placed) return;
    const actor =
      activeFlowStep !== null &&
      flowHighlight?.stepParticipants.get(activeFlowStep)?.actorNodeId;
    const decision = computeCameraFollow({
      mode: cameraMode,
      workObjectBox: box,
      actorBox: actor ? (nodeBox(layout, actor) ?? null) : null,
      viewport: {
        ...getViewport(),
        width: viewportWidth,
        height: viewportHeight,
      },
      speed: 1,
      isPlaybackStart: false,
      reducedMotion: reducedMotion(),
    });
    if (decision.center && decision.zoom)
      void setCenter(
        decision.center.x,
        decision.center.y - 34 / decision.zoom,
        { zoom: decision.zoom, duration: decision.duration },
      );
  });
  useEffect(() => {
    follow();
  }, [
    activeFlowStep,
    box,
    cameraMode,
    canvasVisible,
    explicitLocation,
    flowHighlight?.storyId,
    sourceHopId,
    stepKey,
    target,
    viewportInitialized,
    viewportSized,
    viewportWidth,
    viewportHeight,
  ]);
}
