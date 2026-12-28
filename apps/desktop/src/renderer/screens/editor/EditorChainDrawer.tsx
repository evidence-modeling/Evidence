import { rehearsalPrompt } from './rehearsalPrompt';
import { rehearsalReviewScope } from './reviewRouting';
import {
  ChainDebugDrawer,
  ChainStepDrawer,
} from '@evidence/desktop-feature-delivery';
import type { RehearsalScope } from '@evidence/desktop-contracts/agentIpc';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { WorkbenchHandoff } from './useWorkbenchHandoff';
import type { WorkbenchStep } from './useWorkbenchStep';
import type { WorkbenchReturn } from './useWorkbenchReturn';
import type { WorkbenchRepairs } from './createWorkbenchRepairs';

export function EditorChainDrawer({
  surfaces,
  state,
  modeling,
  stage,
  hub,
  playback,
  checks,
  debug,
  health,
  glossaryNav,
  stepInfo,
  returnPath,
  repairs,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  stage: WorkbenchStage;
  hub: WorkbenchDelivery;
  playback: EditorPlayback;
  checks: WorkbenchChecks;
  debug: WorkbenchChain;
  health: WorkbenchHealth;
  glossaryNav: WorkbenchHandoff;
  stepInfo: WorkbenchStep;
  returnPath: WorkbenchReturn;
  repairs: WorkbenchRepairs;
}) {
  const {
    glossaryOpen,
    selectedFlowId,
    deliveryOpen: isDeliveryOpen,
    showDelivery,
    tool,
  } = surfaces;
  const { modelActionsBlocked } = modeling;
  const { story } = playback;
  return (
    <ChainDebugDrawer
      open={
        (!!stage.glossaryPreview ||
          (checks.engineering &&
            surfaces.chainDebugOpen &&
            debug.chainAvailable &&
            !checks.externalConflict)) &&
        !isDeliveryOpen &&
        !glossaryOpen &&
        !tool.leavingGlossary
      }
      onOpenChange={(open) => {
        if (!open && stage.glossaryPreview) returnPath.returnToTool();
        else if (!open) surfaces.hideChainDebug();
      }}
      onCloseAutoFocus={(event) => surfaces.restoreSurfaceFocus(event, 'chain')}
    >
      <ChainStepDrawer
        {...glossaryNav.glossary.chain}
        glossaryPreview={stage.glossaryPreview}
        opening={
          debug.chainOpening?.revision === hub.currentAnalysis?.revision &&
          debug.chainOpening?.flowId === debug.chainFlowId
            ? debug.chainOpening?.intent
            : undefined
        }
        openingVersion={debug.chainOpening?.version}
        chain={debug.chain}
        report={debug.chainReport}
        canRetryAcrossRevisions={
          !!checks.deliveryDebugAnalysis &&
          !health.checking &&
          health.checkCurrent &&
          !health.findings.some(({ blocking }) => blocking)
        }
        analysis={
          stage.glossaryPreview
            ? checks.deliveryDebugAnalysis
            : hub.currentAnalysis
        }
        flowId={debug.chainFlowId}
        target={debug.chainTarget}
        targets={debug.chainTargets}
        selectStep={debug.selectChainStep}
        mode={debug.chainMode}
        revision={state.persistenceRevision}
        onModeChange={(mode) => {
          if (
            debug.chainOpening?.intent.mode === 'negative' &&
            mode !== 'negative'
          ) {
            const { stepRef, sequence, routeId } = debug.chainOpening.intent;
            debug.setChainOpening({
              ...debug.chainOpening,
              intent: { mode: 'positive', stepRef, sequence, routeId },
            });
          }
          debug.openChain(mode);
        }}
        domain={!!stage.domain}
        domainStory={stage.lifecycle}
        stale={
          stage.glossaryPreview ? !checks.deliveryDebugAnalysis : story.stale
        }
        projection={
          !story.stale && story.analysis.kind === 'ready'
            ? story.projection
            : undefined
        }
        entityLabel={(id) => state.graph.getEntity(id)?.label ?? id}
        chooseFlow={(id) => {
          debug.setChainOpening(undefined);
          playback.selectFlow(id);
        }}
        onOpenCentralContract={
          debug.chainTarget ? repairs.openCentralContract : undefined
        }
        returnAction={
          (stage.glossaryPreview || tool.visit?.target.kind === 'debug') &&
          tool.label
            ? { label: tool.label, run: returnPath.returnToTool }
            : undefined
        }
        onDiagnostics={(ref) => {
          if (!debug.chainFlowId) return;
          const diagnosticStep = debug.chainTargets.find(
            (step) => step.ref === ref,
          );
          surfaces.suspendChainDebug();

          stepInfo.setDiagnosticFocus({
            request: surfaces.deliveryCheckRequest + 1,
            flowId: debug.chainFlowId,
            sequence: diagnosticStep?.sequence,
            stepRef: diagnosticStep?.ref,
          });
          showDelivery();
        }}
        onGenerateScenario={
          modelActionsBlocked
            ? undefined
            : () => health.generateScenario(selectedFlowId)
        }
        onRehearsalPrefix={
          modelActionsBlocked || story.stale || story.analysis.kind !== 'ready'
            ? undefined
            : (scope: RehearsalScope) => {
                void modeling.dispatchIntent(
                  {
                    focus: { kind: 'canvas' },
                    prompt: rehearsalPrompt(
                      scope.flowId,
                      scope.fromStep,
                      scope.toStep,
                    ),
                    rehearsal: scope,
                    sketch: false,
                  },
                  '',
                  rehearsalReviewScope(
                    playback.localFlows,
                    state.persistenceRevision,
                    story.projection,
                    scope.flowId,
                    scope.toStep,
                  ),
                );
              }
        }
        deliveryError={
          state.runtimeConnected
            ? hub.delivery.error
            : 'CLI 连接中断。已发送但未收到回执的请求执行结果未知，请先核对后端记录，再重新加载项目。'
        }
      />
    </ChainDebugDrawer>
  );
}
