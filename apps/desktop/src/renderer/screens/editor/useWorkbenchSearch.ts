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

export function useWorkbenchSearch({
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
  const [readToolsId, setReadToolsId] = useState<string>();
  const [readStoryId, setReadStoryId] = useState<string>();
  const readStory = state.document.readStories.find(
    (item) => item.id === readStoryId,
  );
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
        records: searchRecords,
        progress: flowProgress,
        analysis: currentAnalysis,
        diagnostics: findingsByStep,
        inbox,
        contexts: contextLabels,
        supporting: state.document.domainStories?.filter(
          ({ contextRef }) => contextKinds.get(contextRef) === 'domain',
        ),
        supportingServices,
      }),
    [
      searchRecords,
      flowProgress,
      currentAnalysis,
      findingsByStep,
      inbox,
      contextLabels,
      contextKinds,
      supportingServices,
      state.document.domainStories,
    ],
  );
  const openReadStory = (id: string, routeId?: string) => {
    setDeliveryTarget({ storyId: id, routeId });
    setDeliveryTab('openapi');
    surfaces.showDeliveryWorkspace();
  };
  const openSearchResult = (
    { destination }: StorySearchResult,
    source: 'search' | 'command',
  ) => {
    if (destination.kind === 'flow') {
      if (!playback.locate({ ...destination.location, source })) return false;
      showLocatedStory();
    } else if (destination.kind === 'read') {
      openReadStory(destination.id, destination.routeId);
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
    readToolsId,
    setReadToolsId,
    setReadStoryId,
    readStory,
    setSupportSource,
    supportingServices,
    supportService,
    supportCredential,
    storySearchIndex,
    openReadStory,
    openSearchResult,
  };
}

export type WorkbenchSearch = ReturnType<typeof useWorkbenchSearch>;
