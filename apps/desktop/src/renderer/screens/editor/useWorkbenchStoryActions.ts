import { useLayoutEffect } from 'react';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchOverlay } from './useWorkbenchOverlay';
import type { WorkbenchComparison } from './useWorkbenchComparison';
import type { WorkbenchStep } from './useWorkbenchStep';

export function useWorkbenchStoryActions({
  surfaces,
  annotations,
  playback,
  stage,
  overlay,
  comparisonNav,
  stepInfo,
}: {
  surfaces: EditorSurfaces;
  annotations: WorkbenchReading;
  playback: EditorPlayback;
  stage: WorkbenchStage;
  overlay: WorkbenchOverlay;
  comparisonNav: WorkbenchComparison;
  stepInfo: WorkbenchStep;
}) {
  const { workspaceRef, layout } = surfaces;
  const {
    setCommentListOpen,
    interruptRehearsal,
    storyToolsOwner,
    setStoryToolsOwner,
    setCommentPosition,
    showLocatedStory,
  } = annotations;
  const { story } = playback;
  const { activeStory } = stage;
  const { activeOverlay } = overlay;
  const { readingStory } = comparisonNav;
  const { liveStoryProjection } = stepInfo;
  const openComments =
    !activeOverlay && liveStoryProjection?.source === 'authored'
      ? () => {
          setCommentPosition(undefined);
          setCommentListOpen(true);
        }
      : undefined;
  const openWhatIf =
    liveStoryProjection && story.step && story.scene && !layout.companionOverlay
      ? () => {
          showLocatedStory();
          surfaces.openWhatIf();
        }
      : undefined;
  const storyToolsFlowId =
    readingStory && !activeOverlay ? activeStory?.flowId : undefined;
  const openStoryTools = storyToolsFlowId
    ? () => {
        setStoryToolsOwner(storyToolsFlowId);
        interruptRehearsal();
      }
    : undefined;
  const storyToolsOpen =
    !!storyToolsFlowId && storyToolsOwner === storyToolsFlowId;
  useLayoutEffect(() => {
    if (!storyToolsOpen && storyToolsOwner) setStoryToolsOwner(undefined);
  }, [storyToolsOpen, storyToolsOwner, setStoryToolsOwner]);
  const focusCommandTrigger = () =>
    workspaceRef.current
      ?.querySelector<HTMLElement>('[data-workbench-trigger="commands"]')
      ?.focus({ preventScroll: true });

  return {
    openComments,
    openWhatIf,
    storyToolsFlowId,
    openStoryTools,
    storyToolsOpen,
    focusCommandTrigger,
  };
}

export type WorkbenchStoryActions = ReturnType<typeof useWorkbenchStoryActions>;
