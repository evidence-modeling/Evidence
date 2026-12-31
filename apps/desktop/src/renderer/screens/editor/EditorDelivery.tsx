import { useMemo, useState } from 'react';
import { DeliveryAssumptionDialog } from './DeliveryAssumptionDialog';
import { DeliveryStepContext, stepFindings } from './DeliveryStepContext';
import { Sparkles } from 'lucide-react';
import {
  digestBytes,
  prettyCanonicalJson,
  type Assumption,
} from '@evidence/schema';
import {
  acceptanceReceipts,
  DeliverySheet,
  deliverySourceRefs,
} from '@evidence/desktop-feature-delivery';
import { Button } from '@evidence/desktop-ui-kit';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchHandoff } from './useWorkbenchHandoff';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { WorkbenchStep } from './useWorkbenchStep';
import type { WorkbenchReturn } from './useWorkbenchReturn';
import type { WorkbenchRepairs } from './createWorkbenchRepairs';
import type { SourceStories } from './useSourceStories';

export function EditorDelivery({
  sources,
  surfaces,
  state,
  modeling,
  hub,
  triage,
  playback,
  canvas,
  checks,
  glossaryNav,
  debug,
  health,
  stepInfo,
  returnPath,
  repairs,
}: {
  sources: SourceStories;
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  hub: WorkbenchDelivery;
  triage: WorkbenchTriage;
  playback: EditorPlayback;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
  glossaryNav: WorkbenchHandoff;
  debug: WorkbenchChain;
  health: WorkbenchHealth;
  stepInfo: WorkbenchStep;
  returnPath: WorkbenchReturn;
  repairs: WorkbenchRepairs;
}) {
  const {
    selectedFlowId,
    deliveryOpen: isDeliveryOpen,
    tool,
    closeDeliveryForAction,
  } = surfaces;
  const { modelActionsBlocked } = modeling;
  const { currentAnalysis } = hub;
  const sourceId = sources.current?.id;
  const sourceRefs = useMemo(
    () =>
      isDeliveryOpen && sourceId && currentAnalysis
        ? deliverySourceRefs(currentAnalysis, state.document, sourceId)
        : undefined,
    [isDeliveryOpen, sourceId, currentAnalysis, state.document],
  );
  const { diagnosticFocus, frontierBinding, focusedDebugIntent } = stepInfo;
  const { persistenceId } = state;
  const [unlinked, setUnlinked] = useState<{
    item: Assumption;
    revision: number;
    trigger: HTMLElement | null;
    location?: string;
  }>();
  const { snapshot, target, revision } = debug.chain;
  const receipts = useMemo(
    () =>
      isDeliveryOpen &&
      checks.deliveryDebugAnalysis &&
      revision === state.persistenceRevision &&
      snapshot?.flowId === debug.chainFlowId
        ? acceptanceReceipts(snapshot, target)
        : null,
    [
      isDeliveryOpen,
      checks.deliveryDebugAnalysis,
      revision,
      state.persistenceRevision,
      snapshot,
      debug.chainFlowId,
      target,
    ],
  );
  return (
    <>
      <DeliverySheet
        {...glossaryNav.glossary.delivery}
        open={isDeliveryOpen}
        returnAction={
          returnPath.target?.kind === 'delivery' && tool.label
            ? { label: tool.label, run: returnPath.returnToTool }
            : undefined
        }
        onOpenChange={(open) => {
          if (!open && returnPath.target?.kind === 'delivery')
            returnPath.returnToTool();
          else surfaces.setDeliveryOpen(open);
        }}
        onCloseAutoFocus={(event) =>
          surfaces.restoreSurfaceFocus(event, 'delivery')
        }
        tab={hub.deliveryTab}
        onTabChange={hub.setDeliveryTab}
        hub={
          state.runtimeConnected
            ? hub.delivery
            : { ...hub.delivery, error: state.reloadError }
        }
        onGenerateStory={
          modelActionsBlocked
            ? undefined
            : (entityId, capability) => {
                closeDeliveryForAction();
                void modeling.dispatchIntent({
                  focus: { kind: 'entities', nodeIds: [entityId] },
                  prompt: `请为「${capability}」补充可执行的故事。把读取操作写成相应幕中的步骤，复用已有前置步骤，核对操作顺序和验收条件。`,
                  sketch: false,
                });
              }
        }
        initialStoryId={sources.current?.id ?? selectedFlowId}
        initialStepRef={
          sourceId
            ? sources.stepRef
              ? sourceRefs?.get(sources.stepRef)
              : undefined
            : returnPath.currentRef
        }
        preserveSelectionOnOpen={surfaces.returningToDelivery}
        openDocumentation={
          state.runtimeConnected &&
          persistenceId &&
          currentAnalysis &&
          !checks.externalConflict
            ? async (target) => {
                if (state.session.revision() !== currentAnalysis.revision)
                  throw Error('接口预览已过期，请重新打开当前接口。');
                const result =
                  await window.evidenceAPI.projects.openDocumentation({
                    ...target,
                    handle: persistenceId,
                    revision: currentAnalysis.revision,
                    modelDigest: currentAnalysis.modelDigest,
                    openApiDigest: digestBytes(
                      prettyCanonicalJson(currentAnalysis.openapi),
                    ),
                  });
                if (!result.success) throw Error(result.error);
              }
            : undefined
        }
        openTarget={hub.deliveryTarget}
        checkRequest={surfaces.deliveryCheckRequest}
        checkCurrent={health.modelChecked}
        checkError={health.checkError}
        checkContext={
          stepInfo.missingDiagnosticStep ? (
            <p role="status">原步骤已移除，已切换到全局检查。</p>
          ) : (
            diagnosticFocus &&
            stepInfo.focusedDeliveryTitle && (
              <DeliveryStepContext
                title={stepInfo.focusedDeliveryTitle}
                binding={stepInfo.diagnosticBinding}
                route={
                  stepInfo.diagnosticRoute &&
                  stepInfo.diagnosticRoute.method.toUpperCase() +
                    ' ' +
                    stepInfo.diagnosticRoute.path
                }
                progress={stepInfo.localProgress}
                hasExample={
                  stepInfo.readiness &&
                  !stepInfo.readiness.ownGaps.some(
                    (gap) => gap.category === 'example',
                  )
                }
                current={
                  !!currentAnalysis &&
                  !health.checking &&
                  checks.diagnosticsComplete
                }
                pending={
                  triage.inbox.filter(
                    (item) =>
                      item.flowId === diagnosticFocus.flowId &&
                      item.kind === 'assumption',
                  ).length
                }
                findings={stepFindings(stepInfo.focusedStepFindings)}
                frontier={stepInfo.firstDeliveryGap}
                onLocate={
                  frontierBinding && !checks.externalConflict
                    ? () =>
                        repairs.visitStory('check', {
                          flowId: diagnosticFocus.flowId,
                          stepKey: frontierBinding.ref,
                          source: 'diagnostic',
                        })
                    : undefined
                }
                onDebug={
                  focusedDebugIntent &&
                  (() =>
                    glossaryNav.openDeliveryStepDebug(
                      diagnosticFocus.flowId,
                      focusedDebugIntent,
                    ))
                }
              />
            )
          )
        }
        stories={[...health.storyProgress.values()].filter(
          ({ id }) =>
            !currentAnalysis?.storyFlows.find(({ storyId }) => storyId === id)
              ?.composed,
        )}
        sync={health.deliverySync}
        acceptance={health.acceptance}
        regeneration={checks.regeneration}
        findings={
          diagnosticFocus && !stepInfo.missingDiagnosticStep
            ? stepFindings([
                ...stepInfo.focusedStepFindings,
                ...(stepInfo.firstDeliveryGap
                  ? (health.findingsByStep
                      .get(diagnosticFocus.flowId)
                      ?.get(stepInfo.firstDeliveryGap) ?? [])
                  : []),
                ...health.findings,
              ])
            : health.findings
        }
        checking={health.checking}
        onCheck={health.checkAgain}
        onHealthAction={repairs.handleHealthAction}
        onReviewAssumption={
          state.runtimeConnected && !state.reloadError
            ? (item) => {
                if (
                  triage.inbox.some(
                    ({ kind, id }) =>
                      kind === 'assumption' && id === item.assumptionId,
                  )
                ) {
                  repairs.handleHealthAction('locate', item);
                  return;
                }
                const assumption = state.document.assumptions?.find(
                  ({ id }) => id === item.assumptionId,
                );
                if (assumption)
                  setUnlinked({
                    item: assumption,
                    revision: state.persistenceRevision,
                    trigger:
                      document.activeElement instanceof HTMLElement
                        ? document.activeElement
                        : null,
                    location: item.detail,
                  });
              }
            : undefined
        }
        canDebug={(finding) => !!stepInfo.diagnosticDebugIntent(finding.story)}
        busy={modelActionsBlocked || checks.externalConflict}
        canLocate={(finding) =>
          !checks.externalConflict &&
          (finding.assumptionId
            ? triage.inbox.some(
                ({ kind, id, stepKey }) =>
                  kind === 'assumption' &&
                  id === finding.assumptionId &&
                  !!stepKey,
              )
            : finding.story
              ? playback.localFlows.some(
                  ({ flowId, steps }) =>
                    flowId === finding.story?.flowId &&
                    steps.some(
                      ({ sequence, stepId, ref }) =>
                        (!finding.story?.stepRef ||
                          finding.story.stepRef === ref) &&
                        sequence === finding.story?.sequence &&
                        stepId === finding.story.stepId,
                    ),
                )
              : (!!finding.sensor &&
                  canvas.resolveIssueTarget(finding.sensor) !== null) ||
                (!!finding.entityId &&
                  state.semantics.nodeById.has(finding.entityId)))
        }
        canRestore={
          !hub.delivery.loading &&
          !hub.delivery.stale &&
          !checks.pendingPersistence &&
          !checks.externalConflict
        }
        onRepairBlockers={
          health.blockers.length
            ? () => repairs.stageRepair(health.blockers, true)
            : undefined
        }
        pendingPersistence={checks.pendingPersistence}
        externalChange={checks.externalConflict}
        onJumpToFrontier={({ storyId, stepId, sequence }) => {
          const binding = currentAnalysis?.storyFlows
            .find((flow) => flow.storyId === storyId)
            ?.steps.find(
              (step) => step.stepId === stepId && step.sequence === sequence,
            );
          if (binding)
            repairs.visitStory('bruno', {
              flowId: storyId,
              stepKey: binding.ref,
              source: 'diagnostic',
            });
        }}
        onFocusEntity={(entityRef, lens) =>
          repairs.visitEntity(hub.deliveryTab, entityRef, lens)
        }
        onLocateStory={(flowId, stepRef, fieldName) => {
          if (!fieldName) {
            if (!stepRef && sources.open(flowId, undefined, undefined, true))
              return true;
            if (stepRef && currentAnalysis) {
              const refs =
                flowId === sourceId
                  ? sourceRefs
                  : deliverySourceRefs(currentAnalysis, state.document, flowId);
              for (const [key, ref] of refs ?? []) {
                if (
                  ref === stepRef &&
                  sources.open(flowId, undefined, key, true)
                )
                  return true;
              }
            }
          }
          return repairs.visitStory(hub.deliveryTab, {
            flowId,
            stepKey: stepRef,
            fieldName,
            source: 'receipt',
            engineering: true,
          });
        }}
        acceptanceReceipts={receipts}
        onDebugStep={glossaryNav.openDeliveryStepDebug}
        renderScenarioAction={(storyId) => (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={modelActionsBlocked}
            onClick={() => health.generateScenario(storyId)}
          >
            <Sparkles
              aria-hidden="true"
              className="size-3.5"
              data-icon="inline-start"
            />
            AI 生成验收场景
          </Button>
        )}
      />
      {isDeliveryOpen && unlinked && (
        <DeliveryAssumptionDialog
          {...unlinked}
          state={state}
          onClose={() => setUnlinked(undefined)}
          onRecheck={health.checkAgain}
        />
      )}
    </>
  );
}
