import { useLayoutEffect, useMemo, useRef } from 'react';
import { indexGlossaryRoutes } from '@evidence/model-core';
import { useMcpBridge } from '../../state/useMcpBridge';
import { useEditorDiagnostics } from './useEditorDiagnostics';
import type { useAiConfiguration } from '../../state/AiConfiguration';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';

export function useWorkbenchChecks({
  ai,
  surfaces,
  state,
  modeling,
  hub,
  canvas,
}: {
  ai: ReturnType<typeof useAiConfiguration>;
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  hub: WorkbenchDelivery;
  canvas: WorkbenchCanvas;
}) {
  const { liveModel } = modeling;
  const { delivery, currentAnalysis } = hub;
  const { searchRecords } = canvas;
  const {
    sensors,
    diagnosticsComplete,
    diagnostics,
    diagnosticsNotice,
    regeneration,
    artifacts,
  } = useEditorDiagnostics(
    state,
    liveModel.revision,
    ai?.settingsRevision ?? 0,
  );
  useMcpBridge();
  const { persistence } = state;
  const pendingPersistence = persistence.kind !== 'persisted';
  const externalConflict = persistence.kind === 'conflict';
  const { closeChainDebug, clearStoryLocation } = surfaces;
  useLayoutEffect(() => {
    if (!externalConflict) return;
    closeChainDebug();
    clearStoryLocation();
  }, [externalConflict, closeChainDebug, clearStoryLocation]);
  const engineering = surfaces.canvasLens === 'engineering';
  const reviewRoutes = externalConflict
    ? undefined
    : currentAnalysis?.reviewRoutes;
  const glossarySearchRoutes = useMemo(
    () => indexGlossaryRoutes(reviewRoutes),
    [reviewRoutes, searchRecords],
  );
  const deliveryDebugAnalysis =
    !delivery.loading &&
    !delivery.error &&
    !externalConflict &&
    !pendingPersistence
      ? currentAnalysis
      : null;
  const latestDeliveryDebugAnalysis = useRef(deliveryDebugAnalysis);
  useLayoutEffect(() => {
    latestDeliveryDebugAnalysis.current = deliveryDebugAnalysis;
    return () => {
      latestDeliveryDebugAnalysis.current = null;
    };
  }, [deliveryDebugAnalysis]);

  return {
    sensors,
    diagnosticsComplete,
    diagnostics,
    diagnosticsNotice,
    regeneration,
    artifacts,
    persistence,
    pendingPersistence,
    externalConflict,
    engineering,
    glossarySearchRoutes,
    deliveryDebugAnalysis,
    latestDeliveryDebugAnalysis,
  };
}

export type WorkbenchChecks = ReturnType<typeof useWorkbenchChecks>;
