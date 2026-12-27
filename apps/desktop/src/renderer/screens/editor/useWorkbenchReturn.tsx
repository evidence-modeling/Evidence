import { useLayoutEffect } from 'react';
import { primaryNodeIdOf } from '@evidence/model-session/view';
import { isContextEntity } from '@evidence/schema';
import { Button } from '@evidence/desktop-ui-kit';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { WorkbenchSearch } from './useWorkbenchSearch';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchHandoff } from './useWorkbenchHandoff';
import type { WorkbenchComparison } from './useWorkbenchComparison';
import type { WorkbenchStoryActions } from './useWorkbenchStoryActions';
import type { useWorkspaceCommands } from './useWorkspaceCommands';

export function useWorkbenchReturn({
  surfaces,
  state,
  annotations,
  triage,
  search,
  playback,
  stage,
  debug,
  glossaryNav,
  comparisonNav,
  storyActions,
  commandsUI,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  annotations: WorkbenchReading;
  triage: WorkbenchTriage;
  search: WorkbenchSearch;
  playback: EditorPlayback;
  stage: WorkbenchStage;
  debug: WorkbenchChain;
  glossaryNav: WorkbenchHandoff;
  comparisonNav: WorkbenchComparison;
  storyActions: WorkbenchStoryActions;
  commandsUI: ReturnType<typeof useWorkspaceCommands>;
}) {
  const {
    glossaryOpen,
    selectedFlowId,
    deliveryOpen: isDeliveryOpen,
    tool,
  } = surfaces;
  const { commentListOpen, setCommentListOpen, requestFieldReview } =
    annotations;
  const { reviewList, setReviewList, reviewAnchor } = triage;
  const { readStory } = search;
  const { setAnnouncement, activeStory } = stage;
  const { chainFlowId } = debug;
  const { glossary } = glossaryNav;
  const { inStoryStage } = comparisonNav;
  const { storyToolsOpen } = storyActions;
  const { paletteOpen } = commandsUI;
  const returnToTool = () =>
    tool.back(({ source, reading, target }) => {
      if (state.session.isDocumentLocked()) return;
      if (surfaces.chainDebugOpen && target.kind === 'debug')
        surfaces.suspendChainDebug();
      switch (source) {
        case 'glossary':
          if (reading) glossary.restore(reading);
          break;
        case 'review':
          setReviewList(reviewAnchor.current);
          break;
        case 'comments':
          setCommentListOpen(true);
          break;
        case 'fields':
          requestFieldReview((count) => count + 1);
          break;
        case 'domain':
        case 'comparison': {
          const stage = target.kind === 'story' ? target.stage : undefined;
          if (!stage) return;
          if (
            stage.kind === 'variation_compare' &&
            !playback.localFlows.some(
              (flow) => flow.flowId === stage.baseStoryId,
            )
          ) {
            setAnnouncement('主例已删除，请重新选择故事。');
            return;
          }
          if (
            stage.kind === 'domain_zoom' &&
            !isContextEntity(state.graph.getEntity(stage.contextRef))
          ) {
            setAnnouncement('原边界已删除，已返回来源故事。');
            surfaces.exitDomain();
            return;
          }
          surfaces.restoreStage(stage);
          break;
        }
        default:
          surfaces.restoreDelivery();
      }
    });
  const target = tool.visit?.target;
  const currentRef = activeStory?.steps.find(
    (step) => step.sequence === surfaces.activeFlowStep,
  )?.ref;
  const leftDestination =
    target &&
    (target.kind === 'glossary'
      ? !glossaryOpen
      : target.kind === 'delivery'
        ? !isDeliveryOpen
        : target.kind === 'read'
          ? readStory?.id !== target.flowId
          : target.kind === 'conversation' || target.kind === 'sample'
            ? glossaryOpen || isDeliveryOpen
            : glossaryOpen ||
              isDeliveryOpen ||
              !!reviewList ||
              commentListOpen ||
              !!readStory ||
              paletteOpen ||
              storyToolsOpen ||
              (target.kind === 'debug'
                ? !surfaces.chainDebugOpen || chainFlowId !== target.flowId
                : surfaces.chainDebugOpen ||
                  !inStoryStage ||
                  (target.kind === 'entity'
                    ? primaryNodeIdOf(state.selection) !== target.entityId
                    : target.flowId !== selectedFlowId ||
                      (!!target.stepRef && target.stepRef !== currentRef))));
  const clearVisit = tool.clear;
  useLayoutEffect(() => {
    if (leftDestination) clearVisit();
  }, [leftDestination, clearVisit]);
  const toolReturnButton = tool.label && !leftDestination && (
    <Button size="xs" variant="outline" onClick={returnToTool}>
      {tool.label}
    </Button>
  );

  return { returnToTool, target, currentRef, toolReturnButton };
}

export type WorkbenchReturn = ReturnType<typeof useWorkbenchReturn>;
