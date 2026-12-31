import { useMemo } from 'react';
import { createWorkspaceSearchRecords } from '@evidence/model-core';
import { useCanvasQuickMutations } from './useCanvasQuickMutations';
import {
  indexEntityStoryTargets,
  type EntityStoryTarget,
} from './EntityStoryLocation';
import { useCanvasNavigation } from './useCanvasNavigation';
import type { remoteProjection } from '../../state/remoteProjection';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { EditorPlayback } from './useEditorPlayback';
import type { SourceStories } from './useSourceStories';

export function useWorkbenchCanvas({
  sources,
  projection,
  surfaces,
  state,
  modeling,
  annotations,
  playback,
}: {
  projection: ReturnType<typeof remoteProjection>;
  sources: SourceStories;
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  annotations: WorkbenchReading;
  playback: EditorPlayback;
}) {
  const { workspaceRef, layout } = surfaces;
  const { liveModel, modelActionsBlocked } = modeling;
  const { navigatorHandoff } = annotations;
  const { story } = playback;
  const storyScenes = useMemo(() => {
    if (story.stale) return;
    return new Map(story.scenes.map((scene) => [scene.stepIndex, scene]));
  }, [story.stale, story.scenes]);
  const searchRecords = useMemo(
    () => createWorkspaceSearchRecords(state.graph, playback.localFlows),
    [state.graph, playback.localFlows, projection.handle, liveModel.revision],
  );

  const graphSource =
    sources.current?.id === surfaces.selectedFlowId &&
    (!sources.stepRef || sources.executionRef === playback.activeStepRef);
  const readingSource =
    !graphSource && (sources.current || sources.empty) ? sources : undefined;
  const navigation = useCanvasNavigation(
    state,
    surfaces,
    playback.simulation,
    playback.localFlows,
    playback.analyzedFlows,
    readingSource
      ? {
          nodeId:
            surfaces.cameraFollowMode === 'auto'
              ? sources.focused?.operation?.entityId
              : undefined,
        }
      : undefined,
  );
  const entityStoryTargets = useMemo(
    () => indexEntityStoryTargets(searchRecords),
    [searchRecords],
  );
  const locateGraphStory = (
    { flowId, stepKey }: Pick<EntityStoryTarget, 'flowId' | 'stepKey'>,
    viaLabel = '伴随四色图',
    origin: 'graph' | 'glossary' = 'graph',
    fieldName?: string,
  ) => {
    if (
      !playback.locate({
        flowId,
        stepKey,
        fieldName,
        source: 'graph',
        viaLabel,
      })
    )
      return;
    if (layout.companionOverlay || layout.sidebarOverlay) {
      navigatorHandoff.current = true;
      layout.closeOverlay();
    } else if (origin === 'glossary') {
      workspaceRef.current
        ?.querySelector<HTMLElement>(
          '[data-workbench-story-reading]:not([hidden])',
        )
        ?.focus({ preventScroll: true });
    }
    return true;
  };
  const quickMutate = useCanvasQuickMutations(
    state.session,
    !modelActionsBlocked,
  );
  const { revealOnGraph, focusNode, focusIssue, resolveIssueTarget } =
    navigation;

  return {
    storyScenes,
    sources,
    readingSource,
    searchRecords,
    navigation,
    entityStoryTargets,
    locateGraphStory,
    quickMutate,
    revealOnGraph,
    focusNode,
    focusIssue,
    resolveIssueTarget,
  };
}

export type WorkbenchCanvas = ReturnType<typeof useWorkbenchCanvas>;
