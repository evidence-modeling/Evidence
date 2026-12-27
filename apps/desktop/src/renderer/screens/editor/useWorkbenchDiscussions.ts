import { useMemo } from 'react';
import { primaryNodeIdOf } from '@evidence/model-session/view';
import type { BusinessQuestion } from '@evidence/model-core';
import { canonicalStepRef, ownerContextOf } from '@evidence/schema';
import type { StoryLocation } from '@evidence/desktop-feature-story';
import {
  recommendBusinessQuestion,
  useBusinessDiscussions,
} from './useBusinessDiscussions';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchStage } from './useWorkbenchStage';

export function useWorkbenchDiscussions({
  surfaces,
  state,
  modeling,
  annotations,
  playback,
  canvas,
  checks,
  stage,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  annotations: WorkbenchReading;
  playback: EditorPlayback;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
  stage: WorkbenchStage;
}) {
  const { modelActionsBlocked } = modeling;
  const { showLocatedStory } = annotations;
  const { navigation, revealOnGraph } = canvas;
  const { pendingPersistence, externalConflict } = checks;
  const { domain, activeStory } = stage;
  const discussions = useBusinessDiscussions(state.graph, state.rootPath);
  const discussionBlocked =
    pendingPersistence || modelActionsBlocked || !!state.reloadError;
  const discussionStep = activeStory?.steps.find(
    ({ sequence }) => sequence === surfaces.activeFlowStep,
  );
  const discussionStorySteps = useMemo(
    () =>
      activeStory &&
      new Set(
        activeStory.steps.map(({ storyId, stepId }) =>
          canonicalStepRef(storyId, stepId),
        ),
      ),
    [activeStory],
  );
  const discussionEntity = primaryNodeIdOf(state.selection);
  const focusedDiscussionStep =
    !discussionEntity || discussionEntity === discussionStep?.entityId
      ? discussionStep
      : undefined;
  const recommendedDiscussion = recommendBusinessQuestion(discussions.pending, {
    entityId: discussionEntity ?? undefined,
    stepRef:
      focusedDiscussionStep &&
      canonicalStepRef(
        focusedDiscussionStep.storyId,
        focusedDiscussionStep.stepId,
      ),
    storySteps: discussionStorySteps,
    contextRef:
      domain?.contextRef ??
      surfaces.selectedScope ??
      ownerContextOf(
        discussionEntity ? state.graph.getEntity(discussionEntity) : undefined,
      ) ??
      discussionStep?.contextRef ??
      activeStory?.primaryContextRef,
  });
  const locateBusinessQuestion = (item: BusinessQuestion, reveal = true) => {
    if (
      externalConflict ||
      state.session.revision() !== state.persistenceRevision
    )
      return false;
    const refs = new Set(item.steps.map(({ stepRef }) => stepRef));
    let fallback: StoryLocation | undefined;
    for (const flow of [activeStory, ...playback.localFlows]) {
      if (!flow) continue;
      for (const step of flow.steps) {
        if (
          (!flow.journey && step.origin !== 'local') ||
          !refs.has(canonicalStepRef(step.storyId, step.stepId))
        )
          continue;
        const location: StoryLocation = {
          flowId: flow.flowId,
          stepKey: step.ref,
          source: 'review',
        };
        if (step.entityId === item.entityId && playback.locate(location)) {
          showLocatedStory();
          return true;
        }
        fallback ??= location;
      }
    }
    if (fallback && playback.locate(fallback)) {
      showLocatedStory();
      return true;
    }
    if (!state.graph.getEntity(item.entityId)) return false;
    showLocatedStory();
    if (reveal) revealOnGraph(item.entityId);
    else
      navigation.focusInquiry({ kind: 'entities', nodeIds: [item.entityId] });
    return true;
  };

  return {
    discussions,
    discussionBlocked,
    recommendedDiscussion,
    locateBusinessQuestion,
  };
}

export type WorkbenchDiscussions = ReturnType<typeof useWorkbenchDiscussions>;
