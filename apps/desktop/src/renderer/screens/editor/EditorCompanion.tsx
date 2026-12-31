import { useState } from 'react';
import { DomainFocusCanvas } from '@evidence/desktop-feature-canvas';
import { primaryNodeIdOf } from '@evidence/model-session/view';
import { Button, toast } from '@evidence/desktop-ui-kit';
import { EditorCanvasStage } from './EditorCanvasStage';
import { CompanionGraphPane } from './CompanionGraphPane';
import { EntityStoryLocation } from './EntityStoryLocation';
import type { EditorSurfaces } from './useEditorSurfaces';
import type {
  EditorSessionState,
  useEditorSession,
} from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { WorkbenchOverlay } from './useWorkbenchOverlay';
import type { WorkbenchHandoff } from './useWorkbenchHandoff';
import type { WorkbenchStep } from './useWorkbenchStep';
import type { WorkbenchReturn } from './useWorkbenchReturn';
import type { WorkbenchRepairs } from './createWorkbenchRepairs';

export function EditorCompanion({
  surfaces,
  state,
  session,
  modeling,
  annotations,
  hub,
  playback,
  canvas,
  checks,
  stage,
  debug,
  health,
  overlay,
  glossaryNav,
  stepInfo,
  returnPath,
  repairs,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  session: ReturnType<typeof useEditorSession>;
  modeling: EditorModeling;
  annotations: WorkbenchReading;
  hub: WorkbenchDelivery;
  playback: EditorPlayback;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
  stage: WorkbenchStage;
  debug: WorkbenchChain;
  health: WorkbenchHealth;
  overlay: WorkbenchOverlay;
  glossaryNav: WorkbenchHandoff;
  stepInfo: WorkbenchStep;
  returnPath: WorkbenchReturn;
  repairs: WorkbenchRepairs;
}) {
  const { showDelivery, workspaceRef, layout, tool } = surfaces;
  const { retryLayout } = session;
  const source = canvas.sources;
  const operation = source?.focused?.operation;
  function discussOperation() {
    if (!source?.current || !source.focused || !operation) return;
    const field = source.field;
    const result = modeling.stageComposerDraft(
      {
        focus: { kind: 'canvas' },
        readOnly: true,
        prompt: `请解释「${source.focused.text}」${field ? `中的「${field.label}」` : ''}，并说明依据。`,
      },
      {
        label: `第 ${operation.sequence} 步 · ${field?.label ?? operation.label}`,
        selection: { flowId: source.current.id, stepRef: operation.ref },
        readOnly: true,
        sentenceDiscussion: true,
      },
    );
    if (!result.accepted) toast.error(result.reason);
    else if (layout.companionOverlay) layout.closeOverlay();
  }
  const { story } = playback;
  const { graphDebugStep } = stepInfo;
  const graphFlow = canvas.readingSource ? undefined : stepInfo.graphFlow;
  // Avoid constructing the canvas in the default business layout, but keep
  // its viewport and selection mounted after the user has opened it once.
  const [canvasVisited, setCanvasVisited] = useState(layout.companionGraphOpen);
  if (layout.companionGraphOpen && !canvasVisited) setCanvasVisited(true);
  return (
    <CompanionGraphPane
      contentRef={layout.companionPane.ref}
      open={layout.companionGraphOpen}
      overlay={layout.companionOverlay}
      blocked={layout.sidebarOverlay}
      closeOverlay={
        layout.companionOverlay && overlay.closeOverlayButton('关闭临时伴随图')
      }
      onOpenGlossary={glossaryNav.glossary.openDefault}
      onClose={() => {
        layout.toggleCompanionGraph();
        workspaceRef.current
          ?.querySelector<HTMLElement>('[data-workbench-trigger="more"]')
          ?.focus({ preventScroll: true });
      }}
      range={
        stepInfo.graphStepIndex < 0 ? 'story' : canvas.navigation.storyRange
      }
      following={surfaces.cameraFollowMode === 'auto'}
      onFollowChange={(follow) => {
        surfaces.setCameraFollowMode(follow ? 'auto' : 'manual');
      }}
      onRangeChange={
        canvas.navigation.flowHighlight && !stage.domain
          ? canvas.navigation.changeStoryRange
          : undefined
      }
      stepCount={stepInfo.graphSteps.length}
      stepIndex={
        stepInfo.graphStepIndex < 0 ? undefined : stepInfo.graphStepIndex + 1
      }
    >
      {checks.sensors.error !== null && (
        <p
          role="alert"
          className="absolute inset-x-3 top-2 z-20 rounded border border-border bg-surface p-2 text-xs text-destructive"
        >
          诊断失败：{checks.sensors.error}
          {state.runtimeConnected && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="ml-2"
              onClick={() => void checks.sensors.refresh()}
            >
              重试
            </Button>
          )}
        </p>
      )}
      {checks.sensors.loading && checks.sensors.error === null && (
        <p
          role="status"
          className="pointer-events-none absolute right-2 top-2 z-20 rounded bg-surface px-2 py-1 text-xs text-muted-foreground"
        >
          正在计算诊断…
        </p>
      )}
      {canvasVisited && (
        <div className="flex h-full min-h-0 flex-col">
          {source?.focused && (
            <div
              className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-surface px-3 py-2 text-xs"
              role="group"
              aria-label="伴随图当前句"
            >
              {operation ? (
                <>
                  <span className="text-muted-foreground">
                    第 {operation.sequence} / {source.steps.length} 步
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={source.focused.text}
                  >
                    {source.focused.text}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    type="button"
                    className="max-w-full"
                    onClick={glossaryNav.glossary.openDefault}
                  >
                    <span className="truncate">
                      查看词条 · {source.field?.label ?? operation.label}
                    </span>
                  </Button>
                  {modeling.ai?.aiConfigured !== false && (
                    <Button
                      size="xs"
                      variant="outline"
                      type="button"
                      disabled={modeling.modelActionsBlocked}
                      onClick={discussOperation}
                    >
                      先讨论
                    </Button>
                  )}
                </>
              ) : (
                <span className="text-muted-foreground">
                  这句是叙述，没有对应操作。
                </span>
              )}
            </div>
          )}
          <EditorCanvasStage
            readingSource={canvas.readingSource}
            onViewConcept={glossaryNav.glossary.view}
            chain={{
              enabled: debug.chain.enabled,
              busy: debug.chain.busy,
              snapshot: debug.chain.snapshot,
              network: hub.currentAnalysis?.preview.network,
              focusedStep:
                debug.chain.focusedStep ?? debug.chainTarget?.ref ?? null,
              activeTarget: debug.chainTarget,
              focusStep: debug.chain.focusStep,
              openStep:
                checks.deliveryDebugAnalysis && graphFlow
                  ? (step) =>
                      debug.openStepDebug(
                        graphFlow.storyId,
                        {
                          mode: 'positive',
                          stepRef: step.ref,
                          routeId: step.routeId,
                        },
                        '[data-workbench-trigger="more"]',
                      )
                  : undefined,
            }}
            domainFocus={
              stage.domain && (
                <DomainFocusCanvas
                  graph={state.graph}
                  contextRef={stage.domain.contextRef}
                  selection={primaryNodeIdOf(state.selection)}
                  routes={hub.delivery.analysis?.candidateRoutes}
                  onExit={surfaces.exitDomain}
                  onSelect={state.session.select}
                  onDelivery={showDelivery}
                  engineering={checks.engineering}
                  onToggleLens={surfaces.toggleCanvasLens}
                />
              )
            }
            state={state}
            surfaces={surfaces}
            navigation={canvas.navigation}
            modeling={modeling}
            playback={playback}
            diagnostics={checks.diagnostics}
            onOpenIssues={repairs.openCanvasIssues}
            quickMutate={canvas.quickMutate}
            routeLabels={health.routeLabels}
            diagnosticsAvailable={checks.sensors.report !== null}
            onRetryLayout={retryLayout}
            onGraphStep={stepInfo.selectGraphStep}
            readingRouteLabel={
              canvas.readingSource ? undefined : stepInfo.readingRouteLabel
            }
            storyScenes={canvas.readingSource ? undefined : canvas.storyScenes}
            activeField={
              source.current ? source.field?.name : annotations.activeField
            }
            traceHop={source.current ? undefined : annotations.traceHop}
            readingScene={
              !source.current &&
              !story.stale &&
              story.scene?.stepIndex === surfaces.activeFlowStep
                ? story.scene
                : undefined
            }
            onOpenStepDebug={
              graphFlow && graphDebugStep
                ? () =>
                    debug.openStepDebug(
                      graphFlow.storyId,
                      graphDebugStep,
                      '[data-workbench-trigger="more"]',
                    )
                : undefined
            }
            onNavigateGraphStory={(flowId, sequence, label) => {
              const step = playback.localFlows
                .find((flow) => flow.flowId === flowId)
                ?.steps.find((step) => step.sequence === sequence);
              if (step)
                canvas.locateGraphStory({ flowId, stepKey: step.ref }, label);
            }}
            storyLocationAction={
              tool.visit?.target.kind === 'entity'
                ? returnPath.toolReturnButton
                : state.selection.kind === 'entities' &&
                  state.selection.nodeIds.length === 1 && (
                    <EntityStoryLocation
                      key={state.selection.primaryId}
                      label="定位关联故事"
                      targets={canvas.entityStoryTargets.get(
                        state.selection.primaryId,
                      )}
                      onLocate={(target) => canvas.locateGraphStory(target)}
                    />
                  )
            }
          />
        </div>
      )}
    </CompanionGraphPane>
  );
}
