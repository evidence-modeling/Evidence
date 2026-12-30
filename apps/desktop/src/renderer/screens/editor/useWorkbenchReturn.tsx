import { useLayoutEffect } from 'react';
import { primaryNodeIdOf } from '@evidence/model-session/view';
import { isContextEntity } from '@evidence/schema';
import { Button } from '@evidence/desktop-ui-kit';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { WorkbenchTriage } from './useWorkbenchTriage';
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
  modeling,
  health,
  annotations,
  triage,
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
  modeling: EditorModeling;
  health: WorkbenchHealth;
  annotations: WorkbenchReading;
  triage: WorkbenchTriage;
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
  const { setAnnouncement, activeStory } = stage;
  const { chainFlowId } = debug;
  const { glossary } = glossaryNav;
  const { inStoryStage } = comparisonNav;
  const { storyToolsOpen } = storyActions;
  const { paletteOpen } = commandsUI;
  const target = tool.visit?.target;
  const assumptionId =
    target?.kind === 'story' ? target.assumptionId : undefined;
  const confirmed =
    assumptionId &&
    state.document.assumptions?.some(
      ({ id, status }) =>
        id === assumptionId &&
        (status === 'user_confirmed' || status === 'user_overridden'),
    );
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
          if (confirmed) health.checkAgain();
      }
    });
  const currentRef = activeStory?.steps.find(
    (step) => step.sequence === surfaces.activeFlowStep,
  )?.ref;
  const leftDestination =
    target &&
    (target.kind === 'glossary'
      ? !glossaryOpen
      : target.kind === 'delivery'
        ? !isDeliveryOpen
        : target.kind === 'conversation' ||
            target.kind === 'sample' ||
            target.kind === 'repair'
          ? glossaryOpen || isDeliveryOpen
          : glossaryOpen ||
            isDeliveryOpen ||
            !!reviewList ||
            commentListOpen ||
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
    <Button
      size="xs"
      variant={confirmed ? 'default' : 'outline'}
      disabled={state.session.isDocumentLocked()}
      onClick={returnToTool}
    >
      {confirmed ? '返回交付并重新检查' : tool.label}
    </Button>
  );

  const repairNotice = target?.kind === 'repair' && !leftDestination && (
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1 text-xs">
      {target.error ? (
        <p role="alert" className="text-destructive">
          未能预填请求。{target.error}请求未发送，模型未修改。
        </p>
      ) : (
        (modeling.draftOffer?.text === target.prompt ||
          modeling.composerDraft?.text === target.prompt) && (
          <p role="status" className="text-muted-foreground">
            请求尚未发送，模型未修改。
          </p>
        )
      )}
      <Button
        size="xs"
        variant="ghost"
        disabled={state.session.isDocumentLocked()}
        onClick={returnToTool}
      >
        返回交付
      </Button>
    </div>
  );

  return { returnToTool, target, currentRef, toolReturnButton, repairNotice };
}

export type WorkbenchReturn = ReturnType<typeof useWorkbenchReturn>;
