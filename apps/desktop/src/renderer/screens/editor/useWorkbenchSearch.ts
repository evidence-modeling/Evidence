import { useLayoutEffect, useMemo, useState } from 'react';
import {
  supportingStorySources,
  buildStorySearchIndex,
  type StorySearchResult,
} from '@evidence/desktop-feature-story';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { SourceStories } from './useSourceStories';

export function useWorkbenchSearch({
  sources,
  clearSourceFilter,
  surfaces,
  state,
  hub,
  annotations,
  triage,
  playback,
  canvas,
  stage,
  debug,
  health,
}: {
  sources: SourceStories;
  clearSourceFilter: () => void;
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  hub: WorkbenchDelivery;
  annotations: WorkbenchReading;
  triage: WorkbenchTriage;
  playback: EditorPlayback;
  canvas: WorkbenchCanvas;
  stage: WorkbenchStage;
  debug: WorkbenchChain;
  health: WorkbenchHealth;
}) {
  const { setDeliveryTab, setDeliveryTarget, currentAnalysis } = hub;
  const { showLocatedStory } = annotations;
  const { contextKinds, contextLabels, inbox } = triage;
  const { searchRecords } = canvas;
  const { setAnnouncement } = stage;
  const { flowProgress } = debug;
  const { findingsByStep } = health;
  const engineering = surfaces.canvasLens === 'engineering';
  const [supportSource, setSupportSource] = useState<{
    serviceId: string;
    credentialId: string;
  }>();

  const supportingServices = useMemo(
    () => supportingStorySources(state.graph, playback.localFlows),
    [state.graph, playback.localFlows],
  );
  const supportService = supportingServices.find(
    ({ id }) => id === supportSource?.serviceId,
  );
  const supportCredential = supportService?.credentials.find(
    ({ id }) => id === supportSource?.credentialId,
  );
  useLayoutEffect(() => {
    if (supportSource && !supportCredential) {
      setSupportSource(undefined);
      setAnnouncement('原凭证来源已变化，已返回工作区。');
    }
  }, [supportSource, supportCredential, setAnnouncement]);
  const storySearchIndex = useMemo(
    () =>
      buildStorySearchIndex({
        // Show matches for the current story before its template or other callers.
        sources:
          sources.plan && sources.plan !== sources.plans[0]
            ? [
                sources.plan,
                ...sources.plans.filter((plan) => plan !== sources.plan),
              ]
            : sources.plans,
        engineering,
        records: searchRecords,
        progress: flowProgress,
        analysis: currentAnalysis,
        diagnostics: findingsByStep,
        inbox,
        contexts: contextLabels,
        supporting: sources.domainStories.filter(
          ({ contextRef }) => contextKinds.get(contextRef) === 'domain',
        ),
        supportingServices,
      }),
    [
      sources.plans,
      sources.plan,
      sources.domainStories,
      engineering,
      searchRecords,
      flowProgress,
      currentAnalysis,
      findingsByStep,
      inbox,
      contextLabels,
      contextKinds,
      supportingServices,
    ],
  );
  const openSource = (
    id: string,
    sectionId?: string,
    stepRef?: string,
    fieldName?: string,
  ) => {
    const opened =
      sectionId || stepRef || fieldName
        ? sources.open(id, sectionId, stepRef, false, fieldName)
        : sources.reopen(id);
    if (!opened) return false;
    if (surfaces.selectedScope) {
      const flow = state.flows.find((flow) => flow.flowId === id);
      if (flow && !flow.involvedContextRefs.includes(surfaces.selectedScope))
        surfaces.setSelectedScope(null);
    }
    clearSourceFilter();
    showLocatedStory();
    return true;
  };
  const openSearchResult = (
    { destination }: StorySearchResult,
    source: 'search' | 'command',
  ) => {
    if (destination.kind === 'source') {
      return openSource(
        destination.id,
        destination.sectionId,
        destination.stepRef,
        destination.fieldName,
      );
    }
    if (destination.kind === 'flow') {
      if (!playback.locate({ ...destination.location, source })) return false;
      clearSourceFilter();
      showLocatedStory();
    } else if (destination.kind === 'route') {
      setDeliveryTarget({
        requestId: ++hub.deliveryRequest.current,
        storyId: destination.id,
        routeId: destination.routeId,
        stepRef: destination.stepRef,
      });
      setDeliveryTab('openapi');
      surfaces.showDeliveryWorkspace();
    } else if (destination.kind === 'support') {
      setSupportSource({
        serviceId: destination.serviceId,
        credentialId: destination.credentialId,
      });
    } else {
      surfaces.openDomain(destination.id, destination.storyId);
      showLocatedStory();
    }
    return true;
  };

  return {
    setSupportSource,
    supportingServices,
    supportService,
    supportCredential,
    storySearchIndex,
    clearSourceFilter,
    openSource,
    openSearchResult,
  };
}

export type WorkbenchSearch = ReturnType<typeof useWorkbenchSearch>;
