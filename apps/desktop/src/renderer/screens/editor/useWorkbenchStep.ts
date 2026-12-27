import { useState } from 'react';
import type { HealthFinding } from '@evidence/desktop-feature-delivery';
import type { ChainStepOpenIntent } from '@evidence/desktop-contracts/chainDebug';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { WorkbenchComparison } from './useWorkbenchComparison';

export function useWorkbenchStep({
  surfaces,
  hub,
  playback,
  canvas,
  checks,
  stage,
  debug,
  health,
  comparisonNav,
}: {
  surfaces: EditorSurfaces;
  hub: WorkbenchDelivery;
  playback: EditorPlayback;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
  stage: WorkbenchStage;
  debug: WorkbenchChain;
  health: WorkbenchHealth;
  comparisonNav: WorkbenchComparison;
}) {
  const { selectedFlowId, showDelivery, tool } = surfaces;
  const { currentAnalysis } = hub;
  const { story } = playback;
  const { navigation, locateGraphStory } = canvas;
  const { externalConflict } = checks;
  const { activeStory } = stage;
  const { resolveStepDebug, flowProgress } = debug;
  const { findingsByStep, storyProgress } = health;
  const { readingStory } = comparisonNav;
  const stepRouteId = currentAnalysis?.storyFlows
    .find(({ storyId }) => storyId === selectedFlowId)
    ?.steps.find(({ ref }) => ref === story.step?.ref)?.routeId;
  const graphSteps = navigation.flowHighlight?.orderedSteps ?? [];
  const graphStepIndex = graphSteps.findIndex(
    ({ sequence }) => sequence === surfaces.activeFlowStep,
  );
  const selectGraphStep = (sequence: number | null) => {
    const target = activeStory?.steps.find(
      (step) => step.sequence === sequence,
    );
    if (activeStory && target && !story.blockedScenes.has(target.sequence))
      locateGraphStory({
        flowId: activeStory.flowId,
        stepKey: target.ref,
      });
  };
  const graphFlow = currentAnalysis?.storyFlows.find(
    ({ storyId }) => storyId === selectedFlowId,
  );
  const graphDebugStep =
    graphFlow && playback.activeStepRef
      ? resolveStepDebug(graphFlow.storyId, {
          mode: 'positive',
          stepRef: playback.activeStepRef,
        })?.intent
      : undefined;
  const graphDebugRoute = graphFlow?.steps.find(
    ({ ref }) => ref === playback.activeStepRef,
  )?.routeId;
  const currentGraphRoute = currentAnalysis?.candidateRoutes.find(
    ({ id }) => id === graphDebugRoute,
  );
  const readingRouteLabel = currentGraphRoute
    ? `${currentGraphRoute.method.toUpperCase()} ${currentGraphRoute.path}`
    : undefined;
  const [diagnosticOrigin, setDiagnosticFocus] = useState<{
    request: number;
    flowId: string;
    sequence?: number;
    stepRef?: string;
  }>();
  const diagnosticFocus =
    diagnosticOrigin?.request === surfaces.deliveryCheckRequest
      ? diagnosticOrigin
      : undefined;
  const openStepDiagnostics = () => {
    tool.clear();
    if (selectedFlowId)
      setDiagnosticFocus({
        request: surfaces.deliveryCheckRequest + 1,
        flowId: selectedFlowId,
        sequence: story.step?.sequence,
        stepRef: story.step?.ref,
      });
    showDelivery();
  };
  const focusedDeliveryFlow = currentAnalysis?.storyFlows.find(
    ({ storyId }) => storyId === diagnosticFocus?.flowId,
  );
  const focusedDeliveryProgress =
    diagnosticFocus && flowProgress.get(diagnosticFocus.flowId);
  const firstDeliveryGap = focusedDeliveryProgress?.frontierStepSequence;
  const diagnosticBinding = focusedDeliveryFlow?.steps.find(
    (step) => step.ref === diagnosticFocus?.stepRef,
  );
  const focusedDeliveryStep = diagnosticBinding?.sequence;
  const missingDiagnosticStep = !!(
    diagnosticFocus?.stepRef &&
    currentAnalysis &&
    !diagnosticBinding
  );
  const localProgress =
    diagnosticFocus && storyProgress.get(diagnosticFocus.flowId);
  const diagnosticDebugIntent = (
    target:
      | NonNullable<typeof diagnosticFocus>
      | NonNullable<HealthFinding['story']>
      | undefined,
  ): ChainStepOpenIntent | undefined => {
    if (!target?.stepRef) return;
    return resolveStepDebug(target.flowId, {
      mode: 'positive',
      stepRef: target.stepRef,
      sequence: target.sequence,
    })?.intent;
  };
  const focusedDebugIntent = diagnosticDebugIntent(
    diagnosticFocus && { ...diagnosticFocus, sequence: focusedDeliveryStep },
  );
  const focusedStepFindings =
    (diagnosticFocus && focusedDeliveryStep !== undefined
      ? findingsByStep.get(diagnosticFocus.flowId)?.get(focusedDeliveryStep)
      : undefined) ?? [];
  const focusedDeliveryTitle =
    focusedDeliveryFlow?.title ??
    (diagnosticFocus
      ? playback.localFlows.find(
          ({ flowId }) => flowId === diagnosticFocus.flowId,
        )?.flowTitle
      : undefined);
  const diagnosticRoute = currentAnalysis?.candidateRoutes.find(
    ({ id }) => id === diagnosticBinding?.routeId,
  );
  const readiness = currentAnalysis?.storyReadiness
    ?.find((report) => report.storyId === diagnosticFocus?.flowId)
    ?.steps.find((step) => step.stepSequence === focusedDeliveryStep);
  const frontierBinding = focusedDeliveryFlow?.steps.find(
    (step) => step.sequence === firstDeliveryGap,
  );
  const liveStoryProjection =
    readingStory &&
    !externalConflict &&
    !story.stale &&
    !story.loading &&
    story.projection?.flowId === selectedFlowId
      ? story.projection
      : undefined;

  return {
    stepRouteId,
    graphSteps,
    graphStepIndex,
    selectGraphStep,
    graphFlow,
    graphDebugStep,
    readingRouteLabel,
    setDiagnosticFocus,
    diagnosticFocus,
    openStepDiagnostics,
    firstDeliveryGap,
    diagnosticBinding,
    missingDiagnosticStep,
    localProgress,
    diagnosticDebugIntent,
    focusedDebugIntent,
    focusedStepFindings,
    focusedDeliveryTitle,
    diagnosticRoute,
    readiness,
    frontierBinding,
    liveStoryProjection,
  };
}

export type WorkbenchStep = ReturnType<typeof useWorkbenchStep>;
