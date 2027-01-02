import { useLayoutEffect, useRef, useState } from 'react';
import { primaryNodeIdOf } from '@evidence/model-session/view';
import { zoomableContextForStep } from '@evidence/model-core';
import { isContextEntity } from '@evidence/schema';
import type { StoryLocation } from '@evidence/desktop-feature-story';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchOverlay } from './useWorkbenchOverlay';
import type { WorkbenchHandoff } from './useWorkbenchHandoff';

export function useWorkbenchComparison({
  sources,
  surfaces,
  state,
  playback,
  checks,
  stage,
  overlay,
  glossaryNav,
}: {
  sources: import('./useSourceStories').SourceStories;
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  playback: EditorPlayback;
  checks: WorkbenchChecks;
  stage: WorkbenchStage;
  overlay: WorkbenchOverlay;
  glossaryNav: WorkbenchHandoff;
}) {
  const { selectedFlowId, workspaceRef, tool, storyLocation } = surfaces;
  const { story } = playback;
  const { engineering } = checks;
  const { setAnnouncement, domain, comparison, activeStory } = stage;
  const { activeOverlay } = overlay;
  const { setComparisonState } = glossaryNav;
  const comparisonOrigin = useRef<{
    location: StoryLocation;
    lens: typeof surfaces.canvasLens;
    scroll: number;
  }>(undefined);
  const getStoryScroll = () =>
    workspaceRef.current?.querySelector<HTMLElement>('[data-story-scroll]');
  const inStoryStage = surfaces.stageView.kind === 'story';
  const readingStory = inStoryStage && !!activeStory;
  const sourceStory =
    sources.current &&
    playback.localFlows.find(
      ({ flowId, source }) =>
        source === 'authored' && flowId === sources.current?.id,
    );
  const baseStory =
    sourceStory ??
    (activeStory?.source === 'authored' ? activeStory : undefined);
  const openComparison =
    inStoryStage && !activeOverlay && baseStory
      ? (stepRef?: string) => {
          story.resetSceneTrial();
          tool.clear();
          setComparisonState(undefined);
          comparisonOrigin.current = {
            location: {
              flowId: baseStory.flowId,
              stepKey:
                stepRef ??
                (sources.current?.id === baseStory.flowId
                  ? sources.executionRef
                  : baseStory.steps.find(
                      ({ sequence }) => sequence === surfaces.activeFlowStep,
                    )?.ref),
              fieldName:
                stepRef === undefined
                  ? (getStoryScroll()?.querySelector<HTMLElement>(
                      '[data-story-field][aria-current="true"]:not([inert] *)',
                    )?.dataset.storyField ?? storyLocation?.fieldName)
                  : undefined,
              source: 'history',
              engineering,
            },
            lens: surfaces.canvasLens,
            scroll: getStoryScroll()?.scrollTop ?? 0,
          };
          surfaces.openVariationComparison(baseStory.flowId);
        }
      : undefined;
  const [comparisonScroll, setComparisonScroll] = useState<{
    flowId: string;
    top: number;
  }>();
  useLayoutEffect(() => {
    if (
      !comparisonScroll ||
      comparison ||
      domain ||
      story.stale ||
      story.loading
    )
      return;
    if (selectedFlowId !== comparisonScroll.flowId) {
      setComparisonScroll(undefined);
      return;
    }
    const scroll = workspaceRef.current?.querySelector<HTMLElement>(
      '[data-story-scroll]',
    );
    if (scroll) scroll.scrollTop = comparisonScroll.top;
    setComparisonScroll(undefined);
  }, [
    comparisonScroll,
    comparison,
    domain,
    selectedFlowId,
    story.stale,
    story.loading,
    workspaceRef,
  ]);
  const closeComparison = (restoreFocus = true) => {
    const origin = comparisonOrigin.current;
    comparisonOrigin.current = undefined;
    tool.clear();
    surfaces.exitStageView();
    if (origin) {
      const hasStep = playback.localFlows
        .find(({ flowId }) => flowId === origin.location.flowId)
        ?.steps.some(({ ref }) => ref === origin.location.stepKey);
      if (
        selectedFlowId !== origin.location.flowId ||
        story.step?.ref !== origin.location.stepKey ||
        storyLocation?.fieldName !== origin.location.fieldName
      ) {
        if (!playback.locate(origin.location, !origin.location.stepKey))
          setAnnouncement('来源故事已删除，已返回可用故事。');
      } else if (origin.location.stepKey && !hasStep) {
        playback.locate(origin.location);
      }
      surfaces.setCanvasLens(origin.lens);
      setComparisonScroll({
        flowId: origin.location.flowId,
        top: origin.scroll,
      });
    }
    if (restoreFocus) surfaces.restoreStageOrigin();
  };
  const selectedContext = primaryNodeIdOf(state.selection);
  const stepContext =
    story.step &&
    zoomableContextForStep(state.graph, story.step.objectRef)?.contextRef;
  const structuralSources =
    activeStory?.source === 'structural' && story.step
      ? (playback.entityToStories.get(story.step.objectRef) ?? []).filter(
          ({ composed }) => !composed,
        )
      : [];
  const lifecycleContext = stepContext ?? activeStory?.primaryContextRef;
  const availableLifecycleContext =
    readingStory &&
    lifecycleContext &&
    isContextEntity(state.graph.getEntity(lifecycleContext))
      ? lifecycleContext
      : selectedContext &&
          sources.lifecycles.some(
            ({ contextRef }) => contextRef === selectedContext,
          )
        ? selectedContext
        : undefined;
  const openLifecycle =
    inStoryStage && !activeOverlay && availableLifecycleContext
      ? () => surfaces.openDomain(availableLifecycleContext)
      : undefined;

  return {
    comparisonOrigin,
    inStoryStage,
    readingStory,
    openComparison,
    closeComparison,
    structuralSources,
    openLifecycle,
  };
}

export type WorkbenchComparison = ReturnType<typeof useWorkbenchComparison>;
