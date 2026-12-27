import { useLayoutEffect, useRef, useState } from 'react';
import { canonicalStepRef } from '@evidence/schema';
import {
  resolveDeliveryStepDebug,
  useDeliveryChain,
} from '@evidence/desktop-feature-delivery';
import type { ChainStepOpenIntent } from '@evidence/desktop-contracts/chainDebug';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';

export function useWorkbenchChain({
  surfaces,
  state,
  modeling,
  stage,
  hub,
  playback,
  canvas,
  checks,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  stage: WorkbenchStage;
  hub: WorkbenchDelivery;
  playback: EditorPlayback;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
}) {
  const {
    glossaryOpen,
    selectedFlowId,
    deliveryOpen: isDeliveryOpen,
    tool,
    closeChainDebug,
  } = surfaces;
  const { glossaryPreview, domain, lifecycle, activeStory } = stage;
  const { delivery, currentAnalysis } = hub;
  const { focusNode } = canvas;
  const {
    pendingPersistence,
    externalConflict,
    engineering,
    deliveryDebugAnalysis,
    latestDeliveryDebugAnalysis,
  } = checks;
  const [chainMode, setChainMode] =
    useState<ChainStepOpenIntent['mode']>('positive');
  const chainOpeningVersion = useRef(0);
  const [chainOpening, setChainOpening] = useState<{
    intent: ChainStepOpenIntent;
    revision: number;
    flowId: string;
    version: number;
  }>();
  const openChain = (
    mode: ChainStepOpenIntent['mode'],
    fallbackSelector?: string,
  ) => {
    if (externalConflict) return;
    modeling.closeCanvasAi(false);
    setChainMode(mode);
    surfaces.openChainDebug(
      mode === 'sample' ? 'sample' : 'execute',
      fallbackSelector,
    );
  };
  const resolveStepDebug = (
    flowId: string,
    selection: Parameters<typeof resolveDeliveryStepDebug>[3],
  ) =>
    deliveryDebugAnalysis
      ? resolveDeliveryStepDebug(
          deliveryDebugAnalysis,
          state.persistenceRevision,
          flowId,
          selection,
          state.document.domainStories,
        )
      : undefined;
  const openStepDebug = (
    flowId: string,
    selection: Parameters<typeof resolveDeliveryStepDebug>[3],
    fallbackSelector?: string,
  ) => {
    if (
      !deliveryDebugAnalysis ||
      latestDeliveryDebugAnalysis.current !== deliveryDebugAnalysis ||
      state.session.revision() !== deliveryDebugAnalysis.revision
    )
      return false;
    const target = resolveStepDebug(flowId, selection);
    if (!target) return false;
    const { intent, domain: destination } = target;
    if (destination) {
      if (domain?.contextRef !== destination.contextRef)
        surfaces.openDomain(destination.contextRef, flowId);
      surfaces.selectDomainStep(flowId, destination.entityRef, intent.stepRef);
    } else if (domain || flowId !== selectedFlowId) {
      if (
        !playback.locate({
          flowId,
          stepKey: intent.stepRef,
          engineering: true,
          source: 'receipt',
        })
      )
        return false;
    } else if (!playback.commitStep(flowId, intent.stepRef, { focus: true })) {
      return false;
    }
    setChainOpening({
      intent,
      flowId,
      revision: deliveryDebugAnalysis.revision,
      version: ++chainOpeningVersion.current,
    });
    openChain(intent.mode, fallbackSelector);
    return true;
  };
  const openChainDebug = () => {
    const fallback = '[data-workbench-trigger="commands"]';
    if (
      !domain &&
      selectedFlowId &&
      playback.activeStepRef &&
      openStepDebug(
        selectedFlowId,
        { mode: 'positive', stepRef: playback.activeStepRef },
        fallback,
      )
    )
      return;
    setChainOpening(undefined);
    openChain('positive', fallback);
  };

  const chainOwner = JSON.stringify([
    state.persistenceId,
    selectedFlowId,
    lifecycle?.id,
    state.persistenceRevision,
  ]);
  const lastVisibleChainOwner = useRef<string>(undefined);
  const lastExecutionChainOwner = useRef<string>(undefined);
  const chainAvailable =
    (!selectedFlowId || !!activeStory) &&
    (!domain?.domainStoryId || domain.domainStoryId === lifecycle?.id);
  useLayoutEffect(() => {
    if (surfaces.chainDebugOpen && chainAvailable) {
      lastVisibleChainOwner.current = chainOwner;
      if (chainMode !== 'sample') lastExecutionChainOwner.current = chainOwner;
    } else if (
      surfaces.chainSessionOpen &&
      (!chainAvailable || lastVisibleChainOwner.current !== chainOwner)
    ) {
      closeChainDebug();
    }
  }, [
    chainAvailable,
    chainOwner,
    chainMode,
    closeChainDebug,
    surfaces.chainDebugOpen,
    surfaces.chainSessionOpen,
  ]);
  const selectChainLocation = (
    flowId: string,
    stepRef: string,
    expectedEntityId?: string,
  ) => {
    if (domain) {
      if (
        state.session.revision() !== state.persistenceRevision ||
        flowId !== lifecycle?.id
      )
        return false;
      const step = lifecycle.steps.find(
        ({ id }) => canonicalStepRef(flowId, id) === stepRef,
      );
      if (
        !step ||
        (expectedEntityId !== undefined && step.entityRef !== expectedEntityId)
      )
        return false;
      surfaces.selectDomainStep(flowId, step.entityRef, stepRef);
      return true;
    }
    if (flowId !== activeStory?.flowId) return false;
    const step = activeStory.steps.find(({ ref }) => ref === stepRef);
    if (
      !step ||
      (expectedEntityId !== undefined && step.entityId !== expectedEntityId)
    )
      return false;
    if (activeStory.journey || step.origin === 'local') {
      if (!playback.commitStep(flowId, stepRef, { focus: true })) return false;
    } else if (expectedEntityId === undefined) return false;
    focusNode(step.entityId);
    return true;
  };
  const {
    chain,
    chainTarget,
    chainTargets,
    chainReport,
    activeWork,
    domainStepRef,
    flowId: chainFlowId,
    flowProgress,
  } = useDeliveryChain({
    api: window.evidenceAPI.chainDebug,
    workspaceId: state.persistenceId,
    enabled:
      state.runtimeConnected &&
      engineering &&
      surfaces.chainSessionOpen &&
      !externalConflict &&
      chainAvailable &&
      (chainMode !== 'sample' ||
        lastExecutionChainOwner.current === chainOwner) &&
      (surfaces.chainDebugOpen || lastVisibleChainOwner.current === chainOwner),
    analysis: currentAnalysis,
    stale: delivery.stale || pendingPersistence,
    flows: playback.analyzedFlows,
    rootPath: state.rootPath,
    revision: state.persistenceRevision,
    story: activeStory,
    stepRef: playback.activeStepRef,
    domain: domain ? { story: lifecycle, stepRef: domain.stepRef } : undefined,
    navigationVersion: surfaces.stepFocusVersion,
    visible:
      surfaces.chainDebugOpen &&
      !isDeliveryOpen &&
      !glossaryOpen &&
      !glossaryPreview &&
      !tool.leavingGlossary,
    mode: chainMode,
    focusEntity: (flowId, ref, id) => {
      if (surfaces.chainDebugOpen) selectChainLocation(flowId, ref, id);
    },
  });
  const selectChainStep = (flowId: string, stepRef: string) => {
    if (selectChainLocation(flowId, stepRef)) setChainOpening(undefined);
  };

  return {
    chainMode,
    chainOpening,
    setChainOpening,
    openChain,
    resolveStepDebug,
    openStepDebug,
    openChainDebug,
    chainAvailable,
    chain,
    chainTarget,
    chainTargets,
    chainReport,
    activeWork,
    domainStepRef,
    chainFlowId,
    flowProgress,
    selectChainStep,
  };
}

export type WorkbenchChain = ReturnType<typeof useWorkbenchChain>;
