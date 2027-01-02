import { Button } from '@evidence/desktop-ui-kit';
import { useMemo, useState, type ReactNode } from 'react';
import type { CanvasQuickMutatorActions } from '@evidence/desktop-contracts/canvas';
import { computeReceiptEvidencePath } from '@evidence/canvas-interaction';
import { FloatingCanvasDock } from './FloatingCanvasDock';
import {
  CanvasSelectionActions,
  CanvasViewport,
  type CanvasChainPresentation,
} from '@evidence/desktop-feature-canvas';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorModeling } from './useEditorModeling';
import type { CanvasNavigation } from './useCanvasNavigation';
import {
  summarizeStoryReceipt,
  type DiagnosticIndex,
  type DocumentCardField,
  type SensorIssue,
  type StoryScene,
  type StoryFieldHop,
} from '@evidence/model-core';
import type { EditorPlayback } from './useEditorPlayback';
import type { SourceStories } from './useSourceStories';

export const EditorCanvasStage = ({
  chain,
  state,
  surfaces,
  navigation,
  modeling,
  playback,
  diagnostics,
  onOpenIssues,
  onViewConcept,
  quickMutate,
  domainFocus,
  routeLabels,
  storyLocationAction,
  onGraphStep,
  readingSource,
  readingScene,
  sourceExecutionRef,
  storyScenes,
  activeField,
  traceHop,
  onNavigateGraphStory,
  diagnosticsAvailable,
  onOpenStepDebug,
  onRetryLayout,
}: {
  chain?: CanvasChainPresentation;
  state: EditorSessionState;
  surfaces: EditorSurfaces;
  navigation: CanvasNavigation;
  modeling: EditorModeling;
  playback: EditorPlayback;
  diagnostics: DiagnosticIndex;
  onOpenIssues: (issues: readonly SensorIssue[]) => void;
  onViewConcept: (entityId?: string) => void;
  quickMutate?: CanvasQuickMutatorActions;
  domainFocus?: ReactNode;
  routeLabels?: ReadonlyMap<string, string>;
  storyLocationAction?: ReactNode;
  readingSource?: SourceStories;
  readingScene?: StoryScene;
  sourceExecutionRef?: string;
  storyScenes?: ReadonlyMap<number, StoryScene>;
  activeField?: string;
  traceHop?: StoryFieldHop;
  onGraphStep: (sequence: number | null) => void;
  onNavigateGraphStory: (
    flowId: string,
    sequence?: number,
    label?: string,
  ) => void;
  diagnosticsAvailable: boolean;
  onOpenStepDebug?: () => void;
  onRetryLayout: () => void;
}) => {
  const { canvasStageRef, canvasMemory, canvasLens } = surfaces;
  const { changeScope, scope, focusRequest, zoomCommand, foldContext } =
    navigation;
  const { dispatchIntent, modelActionsBlocked } = modeling;
  const canvasIntent =
    modelActionsBlocked || modeling.ai?.aiConfigured === false
      ? undefined
      : dispatchIntent;
  const storySummaries = useMemo(() => {
    const summaries = new Map<number, readonly DocumentCardField[]>();
    const summarize = (scene: StoryScene, sequence: number) => {
      const { highlights } = summarizeStoryReceipt(scene);
      const { entityId } = scene.activity.workObject;
      const fields = highlights.length
        ? highlights
        : [
            ...scene.documentCard.submittedFields,
            ...scene.documentCard.systemFields,
          ].filter(
            (field) =>
              !field.internalIdentifier &&
              state.graph.attribute(entityId, field.name)?.keyData,
          );
      summaries.set(sequence, fields.slice(0, 2));
    };
    storyScenes?.forEach(summarize);
    if (
      readingScene &&
      storyScenes?.get(readingScene.stepIndex) !== readingScene
    )
      summarize(readingScene, readingScene.stepIndex);
    return summaries;
  }, [readingScene, storyScenes, state.graph]);
  const { activeFlowId, stale, step } = playback.story;
  const { selectedFlowId, activeFlowStep } = surfaces;
  const selectedTrail = useMemo(() => {
    if (!activeField || !readingScene) return;
    const { submittedFields, systemFields } = readingScene.documentCard;
    return (
      submittedFields.find(({ name }) => name === activeField) ??
      systemFields.find(({ name }) => name === activeField)
    )?.trail;
  }, [activeField, readingScene]);
  const receiptEvidencePath = useMemo(() => {
    if (
      stale ||
      !activeField ||
      !step ||
      activeFlowId !== selectedFlowId ||
      (sourceExecutionRef !== undefined && sourceExecutionRef !== step.ref) ||
      readingSource ||
      step.sequence !== activeFlowStep
    )
      return null;
    const trace = playback.localFlows.find(
      ({ flowId }) => flowId === activeFlowId,
    );
    if (
      !trace ||
      (!step.receiptFields?.[activeField] &&
        !state.graph.attribute(step.objectRef, activeField))
    )
      return null;
    const targetId =
      state.canvas.projection.hiddenOwners.get(step.objectRef) ??
      step.objectRef;
    const path = computeReceiptEvidencePath({
      graph: state.graph,
      ...state.canvas,
      trace,
      step,
      field: activeField,
      trail: selectedTrail,
    });
    const node = state.canvas.layout.nodeById.get(targetId);
    return {
      nodeIds: path?.nodeIds ?? new Set([targetId]),
      edgeIds: path?.edgeIds ?? new Set<string>(),
      contextIds:
        path?.contextIds ?? new Set(node?.contextId ? [node.contextId] : []),
      targetId,
    };
  }, [
    activeField,
    selectedTrail,
    sourceExecutionRef,
    readingSource,
    activeFlowId,
    activeFlowStep,
    playback.localFlows,
    selectedFlowId,
    stale,
    step,
    state.canvas,
    state.graph,
  ]);
  const [clearedReading, setClearedReading] = useState(false);
  const readingKey = JSON.stringify([
    selectedFlowId,
    surfaces.stepFocusVersion,
    activeField,
    traceHop?.entityId,
    traceHop?.fieldName,
    traceHop?.stepIndex,
    traceHop?.depth,
    sourceExecutionRef,
    readingSource?.focused?.key,
    state.persistenceRevision,
  ]);
  const sourceOperation = readingSource?.focused?.operation;
  const readingTarget =
    sourceOperation &&
    (state.canvas.projection.hiddenOwners.get(sourceOperation.entityId) ??
      sourceOperation.entityId);
  const [explicit, setExplicit] = useState({
    selection: navigation.explicitSelection,
    key: readingKey,
    active: !!navigation.explicitSelection,
  });
  if (
    explicit.key !== readingKey ||
    explicit.selection !== navigation.explicitSelection
  ) {
    setExplicit({
      selection: navigation.explicitSelection,
      key: readingKey,
      active:
        !!navigation.explicitSelection &&
        explicit.selection !== navigation.explicitSelection,
    });
    if (explicit.key !== readingKey) setClearedReading(false);
  }
  const explicitLocation =
    !!navigation.explicitSelection &&
    (explicit.selection !== navigation.explicitSelection ||
      (explicit.active && explicit.key === readingKey));
  const readingCleared =
    (explicit.key === readingKey && clearedReading) || explicitLocation;
  const engineering = canvasLens === 'engineering';
  const sourceHighlight = useMemo(
    () =>
      sourceOperation && {
        kind: 'entities' as const,
        nodeIds: [sourceOperation.step.actorRef, sourceOperation.entityId],
        readOnly: true as const,
      },
    [sourceOperation],
  );
  return (
    <div
      ref={canvasStageRef}
      data-region="canvas-stage"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey ||
          event.repeat
        )
          return;
        if (event.key !== 'Delete' && event.key !== 'Backspace') return;
        const target = event.target;
        if (
          !(target instanceof Element) ||
          !event.currentTarget.contains(target) ||
          target.closest(
            'input, textarea, select, [contenteditable], [role="dialog"], [role="menu"], [data-canvas-control]',
          )
        )
          return;
        const selection = state.session.getSelection();
        if (selection.kind === 'relationship' && quickMutate) {
          event.preventDefault();
          quickMutate.deleteSelection(selection);
        }
      }}
      className="relative flex h-full min-h-0 flex-1 flex-col"
    >
      {!domainFocus && state.canvas.layoutError !== null ? (
        <div
          role="alert"
          className="absolute top-24 left-5 z-40 rounded bg-surface px-3 py-2 text-sm shadow"
        >
          画布布局失败：{state.canvas.layoutError}
          <Button
            size="xs"
            variant="outline"
            className="ml-2"
            onClick={onRetryLayout}
          >
            重试布局
          </Button>
        </div>
      ) : !domainFocus &&
        state.canvas.layout.nodes.length === 0 &&
        state.canvas.layout.contextGroups.length === 0 ? (
        <p
          role="status"
          className="pointer-events-none absolute inset-x-3 top-24 z-20 text-center text-xs text-muted-foreground"
        >
          暂无可绘制的对象。
        </p>
      ) : null}
      <div className="relative min-h-0 flex-1">
        <CanvasViewport
          chain={chain}
          graph={state.graph}
          layout={state.canvas.layout}
          projection={state.canvas.projection}
          domainFocus={domainFocus}
          onOpenDomain={surfaces.openDomain}
          onViewConcept={onViewConcept}
          onFoldContext={foldContext}
          onRevealCollapsedNode={navigation.revealCollapsedNode}
          overviewActions={navigation.overviewActions}
          onQuickMutate={quickMutate}
          onDispatchIntent={canvasIntent}
          document={state.document}
          viewMode="simplified"
          suspendFlowShortcuts
          companionFlowControls
          companionSchema={engineering}
          selectStoryOnActivate={
            !engineering && navigation.flowHighlight?.source !== 'structural'
          }
          selection={state.selection}
          inquiryPreview={
            navigation.inquiryPreview ??
            (readingCleared ? undefined : sourceHighlight)
          }
          visible={surfaces.layout.companionGraphOpen}
          expanded={surfaces.layout.companionExpanded}
          readingTargetId={readingCleared ? undefined : readingTarget}
          playback={
            readingSource
              ? {
                  cameraMode: surfaces.cameraFollowMode,
                  onCameraModeChange: surfaces.setCameraFollowMode,
                  onSelectFork: playback.controls.onSelectFork,
                }
              : {
                  ...playback.controls,
                  onNavigateStory: onNavigateGraphStory,
                  onSelectFork: (fork) =>
                    onNavigateGraphStory(fork.flowId, fork.step, fork.title),
                }
          }
          flowHighlight={
            domainFocus || navigation.overviewActive || readingCleared
              ? null
              : navigation.flowHighlight
          }
          activeFlowStep={readingSource ? null : surfaces.activeFlowStep}
          previewFlowStep={readingSource ? null : surfaces.previewFlowStep}
          storySummaries={storySummaries}
          storyScenes={
            !engineering && !stale && activeFlowId === selectedFlowId
              ? storyScenes
              : undefined
          }
          receiptEvidencePath={
            readingCleared || navigation.overviewActive
              ? null
              : receiptEvidencePath
          }
          traceHop={
            traceHop &&
            selectedTrail?.find(
              (source) =>
                source.entityId === traceHop.entityId &&
                source.fieldName === traceHop.fieldName &&
                source.stepIndex === traceHop.stepIndex &&
                source.depth === traceHop.depth &&
                source.value === traceHop.value,
            )
          }
          onSelectFlowStep={onGraphStep}
          onPreviewFlowStep={surfaces.setPreviewFlowStep}
          onClearFlow={surfaces.escapeFlow}
          onEscapeFlow={surfaces.escapeFlow}
          focusRequest={focusRequest}
          onConsumeFocusRequest={navigation.consumeFocusRequest}
          zoomCommand={zoomCommand}
          viewportMemory={canvasMemory}
          routeLabels={canvasLens === 'engineering' ? routeLabels : undefined}
          hud={(controls) => (
            <div className="flex min-w-0 flex-col items-center gap-2">
              <CanvasSelectionActions
                graph={state.graph}
                selection={state.selection}
                engineeringLens={engineering}
                onQuickMutate={quickMutate}
                onDispatchIntent={canvasIntent}
                onViewConcept={onViewConcept}
                storyAction={storyLocationAction}
              />
              {onOpenStepDebug && (
                <Button
                  size="xs"
                  variant="outline"
                  className="pointer-events-auto bg-surface/90 text-muted-foreground"
                  onClick={onOpenStepDebug}
                >
                  查看当前步联调
                </Button>
              )}
              {state.canvas.layoutError === null && (
                <FloatingCanvasDock
                  controls={controls}
                  onClearWhatIf={
                    !readingSource && playback.story.activeEvaluation
                      ? playback.story.resetSceneTrial
                      : undefined
                  }
                />
              )}
            </div>
          )}
          diagnostics={diagnosticsAvailable ? diagnostics : undefined}
          onOpenIssues={onOpenIssues}
          scope={scope}
          selectedScope={navigation.selectedScope}
          scopeGroups={state.semantics.contextGroups}
          onScopeChange={changeScope}
          onSelectNode={(id, additive) => {
            navigation.clearExplicitSelection();
            setClearedReading(false);
            if (additive) state.session.toggleSelectNode(id);
            else state.session.select(id);
            const selection = state.session.getSelection();
            modeling.markGraphReview(
              selection.kind === 'entities' && selection.nodeIds.length === 1
                ? { kind: 'entity', id: selection.nodeIds[0]! }
                : undefined,
            );
          }}
          onSelectEdge={(id) => {
            setClearedReading(false);
            state.session.selectEdge(id);
            modeling.markGraphReview({ kind: 'relationship', id });
          }}
          onClearSelection={() => {
            navigation.clearExplicitSelection();
            navigation.previewInquiry(null);
            setClearedReading(true);
            state.session.clearSelection();
            modeling.markGraphReview();
          }}
        />
      </div>
    </div>
  );
};
