import type { ToolSource } from './useToolReturn';
import { useState } from 'react';
import { canonicalStepRef } from '@evidence/schema';
import type { GlossaryOccurrence } from '@evidence/desktop-feature-ledger';
import { useGlossaryNavigation } from './useGlossaryNavigation';
import { useGlossaryQuestion } from './useGlossaryQuestion';
import type { StoryVariationComparison } from '@evidence/desktop-feature-story';
import type { ChainStepOpenIntent } from '@evidence/desktop-contracts/chainDebug';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchChain } from './useWorkbenchChain';

export function useWorkbenchHandoff({
  surfaces,
  state,
  modeling,
  hub,
  playback,
  canvas,
  checks,
  stage,
  debug,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  hub: WorkbenchDelivery;
  playback: EditorPlayback;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
  stage: WorkbenchStage;
  debug: WorkbenchChain;
}) {
  const { tool } = surfaces;
  const { liveModel, modelActionsBlocked } = modeling;
  const { deliveryTab, setDeliveryTab, setDeliveryTarget, deliveryRequest } =
    hub;
  const { locateGraphStory } = canvas;
  const { deliveryDebugAnalysis, latestDeliveryDebugAnalysis } = checks;
  const { setAnnouncement } = stage;
  const { resolveStepDebug, openStepDebug } = debug;
  const [comparisonState, setComparisonState] =
    useState<
      React.ComponentProps<typeof StoryVariationComparison>['restoreState']
    >();
  const glossary = useGlossaryNavigation({
    state,
    readingSource: canvas.readingSource,
    surfaces,
    playback,
    blocked: modelActionsBlocked,
    analysis: deliveryDebugAnalysis,
    tool,
    deliveryTab,
    setDeliveryTab,
    setComparisonState,
    announce: setAnnouncement,
  });
  const glossaryQuestion = useGlossaryQuestion({
    state,
    openConversation: modeling.focusComposer,
    // A dictionary question is scoped by its verified term list, not by an
    // earlier flow, and accepting its text must not select nodes for editing.
    stageDraft: ({ prompt, label }) =>
      modeling.stageComposerDraft(
        { focus: { kind: 'canvas' }, prompt, readOnly: true },
        { label, readOnly: true },
      ).accepted,
    openTerm: glossary.openCitation,
  });

  const handoffTool = (
    source: ToolSource,
    target: Parameters<typeof tool.open>[0]['target'],
    navigate: () => boolean,
  ) => {
    tool.open(
      {
        source,
        target,
        reading: source === 'glossary' ? glossary.reading : undefined,
      },
      () => {
        if (navigate()) return true;
        setAnnouncement('目标已变化，请重新选择。');
        if (source === 'glossary') surfaces.restoreGlossary();
        else surfaces.restoreDelivery();
        return false;
      },
    );
  };
  const openDeliveryStepDebug = (
    flowId: string,
    intent: ChainStepOpenIntent,
    source: 'openapi' | 'bruno' | 'check' = 'check',
  ) => {
    if (
      !deliveryDebugAnalysis ||
      state.session.revision() !== deliveryDebugAnalysis.revision
    )
      return;
    handoffTool(
      source,
      { kind: 'debug', flowId, intent },
      () =>
        latestDeliveryDebugAnalysis.current === deliveryDebugAnalysis &&
        openStepDebug(flowId, intent, '[data-workbench-trigger="more"]'),
    );
  };

  const glossaryRoute = (item: GlossaryOccurrence) =>
    item.read
      ? (() => {
          if (
            !deliveryDebugAnalysis ||
            (item.snapshot &&
              item.snapshot.modelDigest !== deliveryDebugAnalysis.modelDigest)
          )
            return undefined;
          const matches = deliveryDebugAnalysis.readBindings?.filter(
            ({ ref, storyId, stepId }) =>
              storyId === item.flowId &&
              ref === item.stepKey &&
              ref === canonicalStepRef(storyId, stepId),
          );
          if (matches?.length === 1) return matches[0]?.routeId;
          const routes = deliveryDebugAnalysis.reviewRoutes.filter((route) =>
            route.operationUses?.some(
              (use) =>
                use.origin === 'explicit' &&
                use.storyId === item.flowId &&
                canonicalStepRef(use.storyId, use.stepId) === item.stepKey,
            ),
          );
          return routes.length === 1 ? routes[0]?.id : undefined;
        })()
      : glossary.binding(item)?.routeId;
  const openGlossaryContract = (
    routeId: string,
    entityId: string,
    attribute?: string,
    item?: GlossaryOccurrence,
  ) => {
    if (!deliveryDebugAnalysis) return;
    handoffTool('glossary', { kind: 'delivery', routeId }, () => {
      if (
        latestDeliveryDebugAnalysis.current !== deliveryDebugAnalysis ||
        !deliveryDebugAnalysis.reviewRoutes.some(
          (route) => route.id === routeId && route.entityRef === entityId,
        )
      )
        return false;
      setDeliveryTarget({
        requestId: ++deliveryRequest.current,
        storyId: item?.flowId,
        stepRef: item?.stepKey,
        sequence:
          item && !item.read ? glossary.binding(item)?.sequence : undefined,
        routeId,
        concept: { entityId, attribute, revision: liveModel.revision },
      });
      setDeliveryTab('openapi');
      surfaces.showDeliveryWorkspace();
      return true;
    });
  };
  const debugGlossaryStep = (
    item: Pick<GlossaryOccurrence, 'flowId' | 'stepKey'>,
  ) => {
    const step = glossary.binding(item);
    const target =
      step &&
      resolveStepDebug(item.flowId, { mode: 'sample', stepRef: item.stepKey });
    if (!target || !step || !deliveryDebugAnalysis) return;
    const { stepRef, sequence, routeId } = target.intent;
    handoffTool(
      'glossary',
      {
        kind: 'sample',
        preview: {
          flowId: item.flowId,
          target: {
            ref: stepRef,
            sequence,
            entityId: step.workObjectRef,
          },
          routeId,
          revision: deliveryDebugAnalysis.revision,
        },
      },
      () => latestDeliveryDebugAnalysis.current === deliveryDebugAnalysis,
    );
  };
  const locateGlossaryStory = (item: GlossaryOccurrence) => {
    const { flowId, stepKey, attribute } = item;
    if (item.read) {
      const routeId = glossaryRoute(item);
      if (routeId)
        openGlossaryContract(routeId, item.entityId, item.attribute, item);
      else setAnnouncement('未找到此操作的当前契约，请检查接口绑定。');
      return;
    }
    handoffTool(
      'glossary',
      { kind: 'story', flowId, stepRef: stepKey, fieldName: attribute },
      () => {
        surfaces.suspendChainDebug();
        return !!locateGraphStory(item, '概念词典', 'glossary', attribute);
      },
    );
  };

  return {
    handoffTool,
    openDeliveryStepDebug,
    comparisonState,
    setComparisonState,
    glossary,
    glossaryQuestion,
    glossaryRoute,
    openGlossaryContract,
    debugGlossaryStep,
    locateGlossaryStory,
  };
}

export type WorkbenchHandoff = ReturnType<typeof useWorkbenchHandoff>;
