import type { ToolSource } from './useToolReturn';
import { toast } from '@evidence/desktop-ui-kit';
import type { CanvasAiIntent } from '@evidence/desktop-contracts/canvas';
import { rehearsalPrompt } from './rehearsalPrompt';
import { rehearsalRangeOf, type SensorIssue } from '@evidence/model-core';
import type { StoryLocation } from '@evidence/desktop-feature-story';
import {
  repairIntent,
  type HealthAction,
  type HealthFinding,
} from '@evidence/desktop-feature-delivery';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorPlayback } from './useEditorPlayback';
import type { ReviewNavigation } from './useReviewNavigation';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchHandoff } from './useWorkbenchHandoff';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { WorkbenchStep } from './useWorkbenchStep';
import type { ReviewPromptScope } from './reviewRouting';

export function createWorkbenchRepairs({
  surfaces,
  state,
  modeling,
  triage,
  hub,
  playback,
  reviews,
  canvas,
  checks,
  stage,
  glossaryNav,
  debug,
  health,
  stepInfo,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  triage: WorkbenchTriage;
  hub: WorkbenchDelivery;
  playback: EditorPlayback;
  reviews: ReviewNavigation;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
  stage: WorkbenchStage;
  glossaryNav: WorkbenchHandoff;
  debug: WorkbenchChain;
  health: WorkbenchHealth;
  stepInfo: WorkbenchStep;
}) {
  const {
    selectedFlowId,
    deliveryOpen: isDeliveryOpen,
    showReview,
    showDelivery,
    workspaceRef,
    layout,
    closeDeliveryForAction,
  } = surfaces;
  const { liveModel, modelActionsBlocked } = modeling;
  const { inbox } = triage;
  const { delivery, currentAnalysis } = hub;
  const { story } = playback;
  const { openStep } = reviews;
  const { revealOnGraph, focusIssue, resolveIssueTarget } = canvas;
  const { pendingPersistence, externalConflict } = checks;
  const { domain, lifecycle, activeStory } = stage;
  const { handoffTool, openDeliveryStepDebug } = glossaryNav;
  const { chainTarget, activeWork } = debug;
  const { findings } = health;
  const { diagnosticDebugIntent } = stepInfo;
  const offerRequest = (
    intent: CanvasAiIntent,
    context?: ReviewPromptScope,
  ) => {
    const offer = () => {
      const result = modeling.stageComposerDraft(intent, context);
      return result.accepted
        ? { kind: 'repair' as const, prompt: intent.prompt?.trim() }
        : { kind: 'repair' as const, error: result.reason };
    };
    if (isDeliveryOpen) {
      surfaces.tool.open(
        { source: 'check', target: { kind: 'repair' } },
        offer,
      );
    } else {
      const result = offer();
      if (result.error)
        toast.error(`未能预填请求。${result.error}请求未发送，模型未修改。`);
      else toast.info('请求尚未发送，模型未修改。');
    }
  };
  const stageRepair = (items: readonly HealthFinding[], bulk = false) => {
    const intent = repairIntent(items, bulk);
    if (!intent) return;
    const first = items[0];
    const target = first?.story;
    const range =
      target &&
      selectedFlowId === target.flowId &&
      !story.stale &&
      story.analysis.kind === 'ready'
        ? rehearsalRangeOf(story.projection?.prefixProgress)
        : undefined;
    const rehearsal =
      !bulk && first?.repair === 'example' && target
        ? {
            flowId: target.flowId,
            fromStep:
              range &&
              target.sequence >= range.fromStep &&
              target.sequence <= range.toStep
                ? range.fromStep
                : target.sequence,
            toStep: target.sequence,
          }
        : undefined;
    const route =
      target &&
      playback.localFlows.find(
        ({ flowId, source }) =>
          flowId === target.flowId && source === 'authored',
      );
    const step =
      route &&
      target &&
      route.steps.find(({ ref, sequence, stepId, storyId }) =>
        target.stepRef
          ? ref === target.stepRef
          : sequence === target.sequence &&
            stepId === target.stepId &&
            (!target.ownerId || storyId === target.ownerId),
      );
    const entityId = first?.entityId;
    const context: ReviewPromptScope | undefined =
      !bulk &&
      entityId &&
      ((first.gapKind && route && step) || first.repair === 'inquiry')
        ? {
            label: first.label,
            selection:
              route && step
                ? { flowId: route.flowId, stepRef: step.ref }
                : undefined,
            review: {
              revision: state.persistenceRevision,
              target: { kind: 'gap', id: first.id, entityIds: [entityId] },
            },
          }
        : undefined;
    offerRequest(
      {
        ...intent,
        ...(rehearsal && {
          rehearsal,
          prompt: `${rehearsalPrompt(rehearsal.flowId, rehearsal.fromStep, rehearsal.toStep)}
${intent.prompt}`,
        }),
      },
      context,
    );
  };
  const focusEngineeringEntity = (entityId: string, stepOnly = false) => {
    const target =
      activeStory?.source === 'authored'
        ? activeWork?.entityId === entityId
          ? activeWork
          : activeStory.steps.find((step) => step.entityId === entityId)
        : undefined;
    const related = playback.entityToStories.get(entityId)?.[0];
    const flowId = target ? selectedFlowId : related?.flowId;
    if (!flowId && stepOnly) return false;
    surfaces.giveUpChainFocus();
    if (flowId) {
      return openStep(
        flowId,
        target?.sequence ?? related?.sequence,
        undefined,
        true,
      );
    } else {
      surfaces.exitStageView();
      surfaces.showEngineering();
      revealOnGraph(entityId);
    }
    return true;
  };
  const openCanvasIssues = (issues: readonly SensorIssue[]) => {
    if (!issues.length) return;
    for (const issue of issues) {
      const finding = findings.find(({ id }) => id === issue.issueId);
      const target = resolveIssueTarget(issue);
      const entityId =
        finding?.entityId ?? (target?.kind === 'node' ? target.id : undefined);
      if (entityId && focusEngineeringEntity(entityId, true)) return;
    }
    showDelivery();
  };
  const openCentralContract = () => {
    surfaces.suspendChainDebug();
    if (domain) {
      if (!lifecycle || !chainTarget) return;
      surfaces.selectDomainStep(
        lifecycle.id,
        chainTarget.entityId,
        chainTarget.ref,
      );
      requestAnimationFrame(() => {
        const card = Array.from(
          workspaceRef.current?.querySelectorAll<HTMLElement>(
            '[data-domain-step]',
          ) ?? [],
        ).find(({ dataset }) => dataset.domainStep === chainTarget.ref);
        const contract = card?.querySelector<HTMLElement>(
          '[data-engineering-contract]',
        );
        contract?.focus({ preventScroll: true });
        contract?.scrollIntoView?.({ block: 'nearest' });
      });
    } else if (selectedFlowId && chainTarget) {
      openStep(
        selectedFlowId,
        chainTarget.sequence,
        undefined,
        true,
        'receipt',
      );
    }
  };
  const visitStory = (source: ToolSource, location: StoryLocation) => {
    if (!isDeliveryOpen) {
      playback.locate(location);
      return;
    }
    handoffTool(
      source,
      {
        kind: 'story',
        flowId: location.flowId,
        stepRef: location.stepKey,
        fieldName: location.fieldName,
        assumptionId:
          location.item?.kind === 'assumption' ? location.item.id : undefined,
      },
      () => {
        surfaces.giveUpChainFocus();
        return playback.locate(location);
      },
    );
  };
  const visitEntity = (
    source: ToolSource,
    entityId: string,
    lens?: 'engineering',
    attributeName?: string | null,
  ) => {
    handoffTool(source, { kind: 'entity', entityId }, () => {
      if (!state.graph.getEntity(entityId)) return false;
      surfaces.giveUpChainFocus();
      if (lens) surfaces.showEngineering();
      else showReview();
      revealOnGraph(entityId, attributeName);
      return true;
    });
  };
  const handleHealthAction = (action: HealthAction, item: HealthFinding) => {
    if (externalConflict || state.session.revision() !== liveModel.revision)
      return;
    if (action === 'debug') {
      const intent = diagnosticDebugIntent(item.story);
      if (intent && item.story)
        openDeliveryStepDebug(item.story.flowId, intent);
      return;
    }
    if (action === 'repair' && modelActionsBlocked) return;
    if (action === 'restore') {
      if (
        !currentAnalysis ||
        !item.routeIds?.length ||
        delivery.loading ||
        pendingPersistence ||
        externalConflict
      )
        return;
      offerRequest({
        focus: item.entityId
          ? { kind: 'entities', nodeIds: [item.entityId] }
          : { kind: 'canvas' },
        prompt: `请复核裁剪断链的交付路由 ${item.routeIds.join('、')}，提出恢复必要路由及前置依赖的修订草稿，供我确认。`,
        sketch: false,
      });
    } else if (action === 'locate') {
      const assumption =
        item.assumptionId &&
        inbox.find(
          ({ kind, id }) => kind === 'assumption' && id === item.assumptionId,
        );
      if (assumption) {
        visitStory('check', {
          flowId: assumption.flowId,
          stepKey: assumption.stepKey,
          item: { kind: assumption.kind, id: assumption.id },
          source: 'review',
        });
      } else if (item.story) {
        const target = item.story;
        const step = playback.localFlows
          .find((flow) => flow.flowId === target.flowId)
          ?.steps.find(
            (step) =>
              (!target.stepRef || step.ref === target.stepRef) &&
              step.sequence === target.sequence &&
              step.stepId === target.stepId &&
              (!target.ownerId || target.ownerId === step.storyId),
          );
        if (step)
          visitStory('check', {
            flowId: target.flowId,
            stepKey: step.ref,
            fieldName: target.fieldName,
            source: 'diagnostic',
            engineering: true,
          });
      } else {
        const target = item.sensor && resolveIssueTarget(item.sensor);
        const entityId = target?.kind === 'node' ? target.id : item.entityId;
        if (entityId)
          visitEntity(
            'check',
            entityId,
            'engineering',
            target && target.kind !== 'relationship' && target.id === entityId
              ? target.attributeName
              : undefined,
          );
        else if (target && item.sensor) {
          closeDeliveryForAction();
          surfaces.exitStageView();
          surfaces.showEngineering();
          layout.openCompanionGraph();
          focusIssue(item.sensor);
        }
      }
    } else if (item.repair === 'simulate' && item.entityId) {
      closeDeliveryForAction();
      if (story.openAtEntityExample(item.entityId)) surfaces.openWhatIf();
    } else {
      stageRepair([item]);
    }
  };

  return {
    stageRepair,
    openCanvasIssues,
    openCentralContract,
    visitStory,
    visitEntity,
    handleHealthAction,
  };
}

export type WorkbenchRepairs = ReturnType<typeof createWorkbenchRepairs>;
