import { SourceStoryCards } from './SourceStoryCards';
import { StoryHttpCoverage } from './StoryHttpCoverage';
import type { SourceStories } from './useSourceStories';
import type { ReactNode } from 'react';
import { stepFindings } from './DeliveryStepContext';
import { StepDiagnostics } from './StepDiagnostics';
import {
  FlowActiveBanner,
  gapSlotPrompt,
} from '@evidence/desktop-feature-canvas';
import { BookOpen } from 'lucide-react';
import {
  storyProjectionStepKey,
  variationExamples,
  type StoryScene,
} from '@evidence/model-core';
import type { Assumption } from '@evidence/schema';
import { rehearsalReviewScope, type ReviewPromptScope } from './reviewRouting';
import { rehearsalPrompt } from './rehearsalPrompt';
import {
  BusinessRegressionSet,
  StoryToolsMenu,
  StoryReviewStage,
  type StorySentenceFocus,
  type useStoryReviewComments,
} from '@evidence/desktop-feature-story';
import { Button, toast } from '@evidence/desktop-ui-kit';
import type { remoteProjection } from '../../state/remoteProjection';
import type { useAiConfiguration } from '../../state/AiConfiguration';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { EditorReview } from './useEditorReview';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { WorkbenchSearch } from './useWorkbenchSearch';
import type { ReviewNavigation } from './useReviewNavigation';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { WorkbenchOverlay } from './useWorkbenchOverlay';
import type { WorkbenchHandoff } from './useWorkbenchHandoff';
import type { WorkbenchComparison } from './useWorkbenchComparison';
import type { WorkbenchStep } from './useWorkbenchStep';
import type { WorkbenchStoryActions } from './useWorkbenchStoryActions';
import type { useWorkspaceCommands } from './useWorkspaceCommands';
import type { WorkbenchMenu } from './buildWorkbenchMenu';
import type { WorkbenchReturn } from './useWorkbenchReturn';
import type { WorkbenchRepairs } from './createWorkbenchRepairs';

type ReadingProps = {
  sources: SourceStories;
  projection: ReturnType<typeof remoteProjection>;
  ai: ReturnType<typeof useAiConfiguration>;
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  storyHandle: string | undefined;
  reviewComments: ReturnType<typeof useStoryReviewComments>;
  modeling: EditorModeling;
  review: EditorReview;
  annotations: WorkbenchReading;
  hub: WorkbenchDelivery;
  stage: WorkbenchStage;
  triage: WorkbenchTriage;
  search: WorkbenchSearch;
  reviews: ReviewNavigation;
  playback: EditorPlayback;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
  debug: WorkbenchChain;
  health: WorkbenchHealth;
  overlay: WorkbenchOverlay;
  glossaryNav: WorkbenchHandoff;
  comparisonNav: WorkbenchComparison;
  stepInfo: WorkbenchStep;
  storyActions: WorkbenchStoryActions;
  commandsUI: ReturnType<typeof useWorkspaceCommands>;
  menu: WorkbenchMenu;
  returnPath: WorkbenchReturn;
  repairs: WorkbenchRepairs;
  sourceStepRefs?: ReadonlySet<string>;
  storyQuestionCount: number;
  storyMenuItems?: ReactNode;
  storyToolEditor?: ReactNode;
  nextQuestion?: ReactNode;
  onSentenceFocus?: (focus?: StorySentenceFocus) => void;
};

export function EditorReadingStage(props: ReadingProps) {
  const {
    sources,
    stage,
    surfaces,
    state,
    hub,
    modeling,
    debug,
    health,
    glossaryNav,
    sourceStepRefs,
    storyMenuItems,
    storyToolEditor,
    nextQuestion,
  } = props;
  const { glossaryOpen, deliveryOpen: isDeliveryOpen } = surfaces;
  return (
    <div
      data-workbench-story-reading=""
      tabIndex={-1}
      hidden={!!stage.domain}
      inert={!!stage.comparison || glossaryOpen || isDeliveryOpen}
      aria-hidden={
        !!stage.comparison || glossaryOpen || isDeliveryOpen || undefined
      }
      className="h-full min-h-0"
    >
      {sources.current ? (
        <SourceStoryCards
          key={JSON.stringify([sources.current.id, state.persistenceRevision])}
          sources={sources}
          state={state}
          surfaces={surfaces}
          hub={hub}
          modeling={modeling}
          debug={debug}
          health={health}
          onViewConcept={glossaryNav.glossary.view}
          onOpenProjection={(id) => {
            if (props.playback.selectFlow(id))
              props.annotations.showLocatedStory();
          }}
          sourceStepRefs={sourceStepRefs}
          storyMenuItems={storyMenuItems}
          storyToolEditor={storyToolEditor}
          nextQuestion={nextQuestion}
        />
      ) : (
        <ProjectedStoryReview {...props} />
      )}
    </div>
  );
}

function ProjectedStoryReview({
  sources,
  projection,
  ai,
  surfaces,
  state,
  storyHandle,
  reviewComments,
  modeling,
  review,
  annotations,
  hub,
  stage,
  triage,
  search,
  reviews,
  playback,
  canvas,
  checks,
  debug,
  health,
  overlay,
  glossaryNav,
  comparisonNav,
  stepInfo,
  storyActions,
  commandsUI,
  menu,
  returnPath,
  repairs,
  sourceStepRefs,
  storyQuestionCount,
  storyMenuItems,
  storyToolEditor,
  nextQuestion,
  onSentenceFocus,
}: ReadingProps) {
  const {
    glossaryOpen,
    selectedFlowId,
    deliveryOpen: isDeliveryOpen,
    tool,
    storyLocation,
    closeChainDebug,
    showDeliveryWorkspace,
  } = surfaces;
  const { modelActionsBlocked } = modeling;
  const { story } = playback;
  const { paletteOpen, shortcutsOpen } = commandsUI;
  const { reviewReturn } = reviews;
  const liveFlow = playback.localFlows.find(
    ({ flowId, source }) => flowId === selectedFlowId && source === 'authored',
  );
  const sceneSelection = (scene: StoryScene) => {
    const ref = storyProjectionStepKey(scene);
    return liveFlow?.steps.some(({ ref: current }) => current === ref)
      ? { flowId: liveFlow.flowId, stepRef: ref }
      : undefined;
  };
  const assumptionSubject = (assumption: Assumption, scene?: StoryScene) => ({
    label: `待确认 · ${assumption.summary}`,
    target: { kind: 'assumption' as const, id: assumption.id },
    flowId: liveFlow?.flowId,
    stepRef: scene && sceneSelection(scene)?.stepRef,
  });
  const fieldScope = (
    scene: StoryScene,
    fieldName: string,
    challenge?: true,
  ): ReviewPromptScope | undefined => {
    const selection = sceneSelection(scene);
    if (!selection || !stepInfo.liveStoryProjection) return;
    const label =
      scene.documentCard.submittedFields.find(
        (field) => field.name === fieldName,
      )?.label ??
      scene.documentCard.systemFields.find((field) => field.name === fieldName)
        ?.label ??
      (fieldName === 'asOf' ? '发生时间' : fieldName);
    return {
      label: `${challenge ? '质询字段' : '核对字段'} · ${label}`,
      selection,
      review: {
        revision: state.persistenceRevision,
        target: {
          kind: 'field',
          entityId: scene.activity.workObject.entityId,
          fieldName,
          ...(challenge && { challenge }),
        },
      },
    };
  };
  return (
    <StoryReviewStage
      storyMenuItems={storyMenuItems}
      storyToolEditor={storyToolEditor}
      nextQuestion={nextQuestion}
      onSentenceFocus={onSentenceFocus}
      sourceStepRefs={sourceStepRefs}
      onCompareStories={(line) => {
        if (!line) return;
        const scene = line.scene ?? line.anchorScene;
        const selection = scene && sceneSelection(scene);
        if (!scene || !selection || !stepInfo.liveStoryProjection) return;
        if (
          comparisonNav.openComparison &&
          variationExamples(
            state.document,
            playback.localFlows,
            selection.flowId,
          ).length > 0
        ) {
          comparisonNav.openComparison(selection.stepRef);
          return;
        }
        if (modeling.composerDraft) {
          toast.info('请先处理输入中的现有草稿，再讨论这个故事分支。');
          return;
        }
        review.open({
          label: `还有其他情况 · ${line.text}`,
          target: {
            kind: 'step',
            storyId: scene.storyId,
            stepId: scene.stepId,
          },
          ...selection,
        });
        modeling.focusComposer();
      }}
      changeReview={
        storyHandle
          ? {
              openingDocument: projection.baselineDocument,
              checkpoints: modeling.checkpoints.history,
              review: window.evidenceAPI.story.reviewChanges,
              counterexamples: (
                <BusinessRegressionSet
                  api={window.evidenceAPI.story}
                  rootPath={state.rootPath}
                  revision={state.persistenceRevision}
                />
              ),
            }
          : undefined
      }
      onViewConcept={glossaryNav.glossary.view}
      glossaryOpen={
        glossaryOpen ||
        tool.leavingGlossary ||
        tool.visit?.source === 'glossary'
      }
      source={stage.comparisonSource}
      graph={state.graph}
      edits={state.session}
      revision={state.persistenceRevision}
      reviewComments={reviewComments}
      onStageComments={(batch) =>
        batch.focus.flowId === selectedFlowId && !!stepInfo.liveStoryProjection
          ? modeling.stageStoryComments(batch)
          : { accepted: false, reason: '故事已变化，请重新核对意见。' }
      }
      commentFlowLabels={
        new Map(state.flows.map(({ flowId, flowTitle }) => [flowId, flowTitle]))
      }
      fieldReviewRequest={annotations.fieldReviewRequest}
      onActiveFieldChange={annotations.setActiveField}
      onTraceHop={annotations.setTraceHop}
      onVisitField={(fieldName) => {
        if (selectedFlowId && returnPath.currentRef)
          tool.open({
            source: 'fields',
            target: {
              kind: 'story',
              flowId: selectedFlowId,
              stepRef: returnPath.currentRef,
              fieldName,
            },
          });
      }}
      commentListPosition={annotations.commentPosition}
      onLocateComment={({ flowId, comment, stepKey }, position) => {
        const flow = state.flows.find((item) => item.flowId === flowId);
        const matches =
          flow?.steps.filter(
            ({ storyId, stepId, entityId, origin }) =>
              (flow.journey || origin === 'local') &&
              storyId === comment.storyId &&
              stepId === comment.stepId &&
              entityId === comment.workObjectRef,
          ) ?? [];
        const step = stepKey
          ? matches.find((match) => match.ref === stepKey)
          : matches.length === 1
            ? matches[0]
            : undefined;
        if (!step) return false;
        const located = playback.locate({
          flowId,
          stepKey: step.ref,
          fieldName: comment.fieldName,
          source: 'receipt',
        });
        if (located) {
          annotations.setCommentPosition(position);
          tool.open({
            source: 'comments',
            target: {
              kind: 'story',
              flowId,
              stepRef: step.ref,
              fieldName: comment.fieldName,
            },
          });
        }
        return located;
      }}
      onQuestion={(scene, fieldName) => {
        const scope = fieldScope(scene, fieldName);
        if (!scope?.review) return;
        const step = { storyId: scene.storyId, stepId: scene.stepId };
        review.open({
          label: scope.label,
          target: { kind: 'step', ...step, fieldName },
          ...scope.selection,
          reviewTarget: scope.review.target,
        });
        modeling.focusComposer();
      }}
      onDisputeRequest={(scene, fieldName) => {
        const scope = fieldScope(scene, fieldName, true);
        return scope
          ? modeling.runReviewPrompt(
              '请从对方当事人立场质询所选字段。沿现有凭证举证；明确区分原始凭证、模拟样例与尚缺的证据。不要编造凭证。',
              'W',
              scope,
            )
          : Promise.resolve(false);
      }}
      onDiscussReview={
        review.aiAvailable
          ? (assumption, scene) => {
              if (!liveFlow || (scene && !sceneSelection(scene))) return;
              review.open(assumptionSubject(assumption, scene));
              modeling.focusComposer();
            }
          : undefined
      }
      onAdoptAssumption={
        review.aiAvailable
          ? (assumption, choice, scene) => {
              if (!liveFlow || (scene && !sceneSelection(scene)))
                return Promise.resolve(false);
              const subject = assumptionSubject(assumption, scene);
              review.open(subject);
              return review.applyAssumption(subject, assumption, choice);
            }
          : undefined
      }
      onDeferAssumption={reviews.deferAssumption}
      applyingAssumption={review.applyingAssumption}
      onDiscussDispute={
        review.aiAvailable
          ? (dispute, scene) => {
              const selection = sceneSelection(scene);
              if (!selection) return;
              review.open({
                label: `核对举证 · ${dispute.title}`,
                target: { kind: 'dispute', id: dispute.id },
                ...selection,
              });
              modeling.focusComposer();
            }
          : undefined
      }
      onDisputeSource={(id, scene, source) => {
        if (!selectedFlowId) return;
        const stepKey = state.flows
          .find(({ flowId }) => flowId === selectedFlowId)
          ?.steps.find(({ sequence }) => sequence === scene.stepIndex)?.ref;
        if (stepKey)
          reviews.locateReviewSource(source, {
            flowId: selectedFlowId,
            stepKey,
            item: { kind: 'dispute', id },
            source: 'review',
          });
      }}
      onReviewDispute={review.actOnDispute}
      onSupplementDispute={
        review.aiAvailable
          ? (id, scene, facts) => {
              review.exit(false);
              void review.actOnDispute(
                id,
                'supplement',
                sceneSelection(scene),
                facts,
              );
            }
          : undefined
      }
      disputeFeedback={review.disputeFeedback}
      disputeDrafts={review.disputeDrafts}
      disputeAiAvailable={review.aiAvailable}
      onLocateDispute={(id, scene) => {
        if (!selectedFlowId) return;
        const stepKey = state.flows
          .find(({ flowId }) => flowId === selectedFlowId)
          ?.steps.find(({ sequence }) => sequence === scene.stepIndex)?.ref;
        if (stepKey)
          playback.locate({
            flowId: selectedFlowId,
            stepKey,
            item: { kind: 'dispute', id },
            source: 'review',
          });
      }}
      allowModelAction={surfaces.allowModelAction}
      checkpoint={modeling.checkpoints.latest}
      onRevertRename={
        modeling.checkpoints.canRevert ? modeling.checkpoints.revert : undefined
      }
      selectedFlowId={selectedFlowId}
      selectFlowStep={(flowId, stepRef) =>
        playback.commitStep(flowId, stepRef, { focus: true })
      }
      activeFlowStep={surfaces.activeFlowStep}
      stepFocusVersion={surfaces.stepFocusVersion}
      engineering={checks.engineering}
      onOpenEngineering={surfaces.showEngineering}
      onOpenBusiness={surfaces.showReview}
      onStartRehearsal={() => {
        modeling.closeCanvasAi(false);
        closeChainDebug();
      }}
      rehearsalUnavailable={
        !!stage.domain ||
        !!stage.comparison ||
        !!triage.reviewList ||
        !!search.supportCredential ||
        annotations.commentListOpen ||
        !!overlay.activeOverlay ||
        isDeliveryOpen ||
        glossaryOpen ||
        paletteOpen ||
        shortcutsOpen
      }
      rehearsalSuspended={
        modeling.threadOpen ||
        surfaces.chainDebugOpen ||
        !!stage.glossaryPreview
      }
      rehearsalInterruption={storyLocation?.nonce}
      interactionInterruption={annotations.rehearsalInteraction}
      storyBadge={
        playback.controls.navigation?.flows.find(
          ({ flowId }) => flowId === selectedFlowId,
        )?.badge ?? (story.projection?.journey ? 'journey' : undefined)
      }
      structuralSources={
        comparisonNav.structuralSources.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {comparisonNav.structuralSources.map(
              ({ flowId, title, sequence, stepId, stepNumber }) => (
                <Button
                  key={JSON.stringify([flowId, sequence])}
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    reviews.openStep(
                      flowId,
                      sequence,
                      stepId,
                      checks.engineering,
                      'receipt',
                    )
                  }
                >
                  查看作者故事 · {title} · 第 {stepNumber} 步
                </Button>
              ),
            )}
          </div>
        )
      }
      walkControls={
        canvas.navigation.flowHighlight && (
          <FlowActiveBanner
            inStory
            flow={canvas.navigation.flowHighlight}
            activeStep={surfaces.activeFlowStep}
            previewStep={null}
            onSelectStep={playback.chooseStep}
            onClear={surfaces.escapeFlow}
            shortcuts={false}
            playback={playback.controls}
          />
        )
      }
      walkNotice={
        playback.controls.journeyPreview?.rules.some(
          ({ id, error }) =>
            error ||
            playback.controls.journeyPreview?.triggeredRuleIds.includes(id),
        ) && (
          <div className="flex flex-wrap items-center gap-1 border-b border-warning-border bg-warning-subtle px-4 py-1 text-xs">
            {playback.controls.journeyPreview?.rules.map(
              ({ id, label, error }) =>
                error ||
                playback.controls.journeyPreview?.triggeredRuleIds.includes(
                  id,
                ) ? (
                  <span key={id} role="status" className="text-warning">
                    {error ? '规则暂无法判定：' : '触发业务规则：'}
                    {label}
                  </span>
                ) : null,
            )}
          </div>
        )
      }
      openDomain={surfaces.openDomain}
      domainOpen={!!stage.domain}
      focusWhatIf={surfaces.focusWhatIf}
      openWhatIf={storyActions.openWhatIf}
      clearWhatIfFocus={surfaces.clearWhatIfFocus}
      aiConfigured={ai?.aiConfigured}
      onConfigureAi={ai?.openSettings}
      modelActionsBlocked={modelActionsBlocked || checks.externalConflict}
      dispatchIntent={modeling.dispatchIntent}
      gapSlotPrompt={gapSlotPrompt}
      onRehearsalPrefix={(scope) => {
        review.exit(false);
        void modeling.dispatchIntent(
          {
            focus: { kind: 'canvas' },
            prompt: rehearsalPrompt(scope.flowId, scope.fromStep, scope.toStep),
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
      }}
      onGapReview={(slot, intent) => {
        const step = liveFlow?.steps.find(
          ({ sequence, entityId }) =>
            sequence === slot.stepSequence && entityId === slot.entityId,
        );
        if (liveFlow && !step) return;
        review.exit(false);
        void modeling.dispatchIntent(intent, '', {
          label: slot.label,
          selection:
            liveFlow && step
              ? { flowId: liveFlow.flowId, stepRef: step.ref }
              : undefined,
          review: {
            revision: state.persistenceRevision,
            target: step
              ? { kind: 'gap', id: slot.slotId, entityIds: [slot.entityId] }
              : { kind: 'entity', id: slot.entityId },
          },
        });
      }}
      story={story}
      analysis={hub.currentAnalysis}
      quickMutate={canvas.quickMutate}
      engineeringReadOnly={checks.externalConflict || hub.delivery.stale}
      engineeringIssues={checks.sensors.issues}
      onFieldDraft={modeling.stageComposerDraft}
      onOpenDiagnostics={stepInfo.openStepDiagnostics}
      onOpenDeliveryRoute={(routeId) => {
        hub.setDeliveryTarget({
          routeId,
          storyId: selectedFlowId ?? undefined,
          stepRef: story.step?.ref,
        });
        hub.setDeliveryTab('openapi');
        showDeliveryWorkspace();
      }}
      deliveryProgress={
        selectedFlowId ? health.storyProgress.get(selectedFlowId) : undefined
      }
      onDiscussWhatIf={(focus) => {
        review.exit(false);
        state.session.clearSelection();
        const evaluation = story.activeEvaluation;
        const effects = [...story.blockedScenes.values()].map(
          ({ activity }) => activity.workObject.entityLabel,
        );
        const evidence =
          evaluation?.trigger.expectedItems.map(({ label }) => label) ?? [];
        modeling.stageComposerDraft({
          focus,
          prompt: [
            `请围绕申请「${story.step?.entityLabel ?? focus.entityId}」（${focus.storyId}#${focus.stepId}）续写异常分支。`,
            focus.triggerSummary && `假设：${focus.triggerSummary}`,
            evidence.length > 0 && `所需凭证：${evidence.join('、')}。`,
            evaluation &&
              (effects.length > 0
                ? `受影响环节：${effects.join('、')}。`
                : '本次推演未发现受影响的后续步骤。'),
            '请先核对已有分支，明确责任方、触发条件、处置动作和补救凭证。保留正常履约流程。',
          ]
            .filter(Boolean)
            .join('\n'),
        });
      }}
      resolveChainDebug={debug.resolveStepDebug}
      onOpenChainDebug={
        checks.externalConflict ? undefined : debug.openStepDebug
      }
      stageActions={
        <>
          {checks.engineering &&
            liveFlow &&
            story.projection?.flowId === liveFlow.flowId &&
            !story.stale && (
              <StoryHttpCoverage
                analysis={hub.currentAnalysis}
                storyId={liveFlow.flowId}
              />
            )}
          {comparisonNav.openComparison &&
            story.projection?.flowId === selectedFlowId && (
              <Button
                size="xs"
                variant="ghost"
                aria-label="对比变化点"
                onClick={() => comparisonNav.openComparison?.()}
              >
                <BookOpen aria-hidden="true" className="size-3.5" />
                双例对照
              </Button>
            )}
          {reviewReturn && storyLocation?.source === 'receipt' && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                playback.locate(reviewReturn);
                reviews.setReviewReturn(undefined);
              }}
            >
              返回审阅位置
            </Button>
          )}
          {((returnPath.target?.kind === 'story' &&
            !returnPath.target.assumptionId) ||
            returnPath.target?.kind === 'conversation') &&
            returnPath.toolReturnButton}
          {stage.activeStory && (
            <StoryToolsMenu
              flowTitle={stage.activeStory.flowTitle}
              stepLabel={
                story.scene &&
                `第 ${story.scene.localStepIndex ?? story.scene.stepIndex} 步`
              }
              evidence={story.scene?.activity.workObject.entityLabel}
              open={storyActions.storyToolsOpen}
              disabled={!storyActions.openStoryTools}
              onOpenChange={(open) => {
                if (open) storyActions.openStoryTools?.();
                else annotations.setStoryToolsOwner(undefined);
              }}
              restoreFocus={storyActions.focusCommandTrigger}
              ownerKey={JSON.stringify([selectedFlowId, story.step?.ref])}
              groups={menu.storyToolGroups}
            />
          )}
        </>
      }
      reviewJump={checks.externalConflict ? undefined : storyLocation}
      onReviewLocated={reviews.setLocatedReviewNonce}
      assumptionStepKeys={
        new Map(
          triage.storyTriage?.flatMap(({ kind, id, stepKey }) =>
            kind === 'assumption' ? [[id, stepKey]] : [],
          ),
        )
      }
      favorite={!!selectedFlowId && sources.favorites.has(selectedFlowId)}
      onToggleFavorite={
        selectedFlowId && stage.activeStory
          ? () => sources.toggleFlowFavorite(selectedFlowId)
          : undefined
      }
      nextTriage={triage.nextInStory}
      stepBlockLabel={(sequence) => {
        const items =
          hub.currentAnalysis && selectedFlowId
            ? health.findingsByStep.get(selectedFlowId)?.get(sequence)
            : undefined;
        if (
          items?.some(
            ({ blocking, category }) => blocking && category === 'rule',
          )
        )
          return '规则校验失败';
        if (
          items?.some(
            ({ blocking, category }) => blocking && category === 'example',
          )
        )
          return '示例缺口';
        return undefined;
      }}
      renderDiagnostics={({ stepIndex }, blocking) => {
        const items =
          hub.currentAnalysis && selectedFlowId
            ? health.findingsByStep
                .get(selectedFlowId)
                ?.get(stepIndex)
                ?.filter((item) => item.blocking === blocking)
            : undefined;
        return items?.length ? (
          <StepDiagnostics
            items={stepFindings(items)}
            inline={blocking}
            onRepair={(finding) =>
              repairs.handleHealthAction('repair', finding)
            }
            busy={modelActionsBlocked}
          />
        ) : null;
      }}
      triageCount={
        triage.storyTriage?.filter(({ processed }) => !processed).length ?? 0
      }
      reviewedCount={
        triage.storyTriage?.filter(({ processed }) => processed).length ?? 0
      }
      onOpenReviewList={() =>
        triage.setReviewList({ flowId: stage.activeStory?.flowId })
      }
      questionCount={storyQuestionCount}
      otherTriageCount={triage.otherInStory}
      commentListOpen={annotations.commentListOpen}
      onCommentListClose={() => annotations.setCommentListOpen(false)}
      onSelectTriageItem={reviews.openTriageItem}
      revealOnGraph={canvas.revealOnGraph}
      onOpenPrerequisite={(storyId, stepId) => {
        const step = playback.localFlows
          .find(({ flowId }) => flowId === storyId)
          ?.steps.find(
            (candidate) =>
              candidate.origin === 'local' && candidate.stepId === stepId,
          );
        if (step) playback.navigateStory(storyId, step.sequence, '前置事实');
      }}
    />
  );
}
