import {
  useStoryComparisonState,
  type StoryComparisonSource,
} from '../../state/useStoryComparison';
import { useMemo, type ComponentProps, type ReactNode } from 'react';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import {
  deliveryStoryNegativeCases,
  indexDeliveryOccurrences,
} from '@evidence/acceptance-compiler';
import type {
  CanvasAiIntent,
  CanvasQuickMutatorActions,
  FieldRevisionDraftIntent,
} from '@evidence/desktop-contracts/canvas';
import type { ChainStepOpenIntent } from '@evidence/desktop-contracts/chainDebug';
import type { SensorIssue } from '@evidence/model-core';
import { StoryDrawer } from './StoryDrawer';
import type { StorySentence } from './StoryRetelling';
import type { ChangeReviewSources } from './ChangeReviewPanel';
import type { StoryLocationRequest } from '../../model/storyLocation';
import { StepEngineeringXRay } from './StepEngineeringXRay';
import type { RenameSemanticTerm } from './SemanticTermChip';
import type { StoryPlaybackController } from '../../state/useStoryPlayback';
import type { ValidateComments } from '../../state/useStoryReviewComments';
import type {
  EditorClient,
  TurnCheckpoint,
} from '@evidence/model-session/view';
import type {
  DomainGraph,
  FlowGapSlot,
  StoryScene,
} from '@evidence/model-core';
import { ArrowDown } from 'lucide-react';
import { Button, toast } from '@evidence/desktop-ui-kit';
import type { TriageItem } from '../../model/triageItems';
import type { RehearsalScope } from '@evidence/desktop-contracts/agentIpc';
import {
  computeStoryProjectionDiff,
  createStoryIndex,
  rehearsalPrefixPrompt,
  rehearsalRangeOf,
} from '@evidence/model-core';

export const StoryReviewStage = ({
  source,
  sourceStepRefs,
  graph,
  edits,
  revision,
  onDiscussReview,
  onAdoptAssumption,
  onDeferAssumption,
  applyingAssumption,
  onDisputeRequest,
  onGapReview,
  onRehearsalPrefix,
  onQuestion,
  reviewComments,
  commentFlowLabels,
  onStageComments,
  onLocateComment,
  fieldReviewRequest,
  onActiveFieldChange,
  onVisitField,
  onTraceHop,
  onViewConcept,
  glossaryOpen,
  onDiscussDispute,
  onReviewDispute,
  onSupplementDispute,
  onDisputeSource,
  disputeFeedback,
  disputeDrafts,
  onLocateDispute,
  disputeAiAvailable,
  allowModelAction,
  checkpoint,
  onRevertRename,
  selectedFlowId,
  selectFlowStep,
  activeFlowStep,
  stepFocusVersion,
  engineering,
  openDomain,
  domainOpen,
  focusWhatIf,
  clearWhatIfFocus,
  openWhatIf,
  aiConfigured,
  onConfigureAi,
  modelActionsBlocked,
  dispatchIntent,
  gapSlotPrompt,
  story,
  revealOnGraph,
  onOpenPrerequisite,
  reviewJump,
  onReviewLocated,
  assumptionStepKeys,
  favorite,
  onToggleFavorite,
  nextTriage,
  stepBlockLabel,
  renderDiagnostics,
  triageCount,
  onSelectTriageItem,
  reviewedCount,
  questionCount = 0,
  otherTriageCount,
  onOpenReviewList,
  analysis,
  stageActions,
  storyMenuItems,
  storyToolEditor,
  nextQuestion,
  changeReview,
  commentListOpen,
  onCommentListClose,
  commentListPosition,
  onDiscussWhatIf,
  walkControls,
  walkNotice,
  structuralSources,
  storyBadge,
  onOpenEngineering,
  onOpenBusiness,
  onStartRehearsal,
  rehearsalUnavailable,
  rehearsalSuspended,
  rehearsalInterruption,
  interactionInterruption,
  quickMutate,
  resolveChainDebug,
  onOpenChainDebug,
  onOpenDiagnostics,
  onOpenDeliveryRoute,
  deliveryProgress,
  onFieldDraft,
  onCompareStories,
  onSentenceFocus,
  engineeringReadOnly,
  engineeringIssues,
}: {
  source: StoryComparisonSource;
  graph: DomainGraph;
  edits: Pick<EditorClient, 'requestEdit' | 'getDocument' | 'revision'>;
  revision: number;
  reviewComments: React.ComponentProps<typeof StoryDrawer>['reviewComments'];
  commentFlowLabels: React.ComponentProps<
    typeof StoryDrawer
  >['commentFlowLabels'];
  onStageComments?: React.ComponentProps<typeof StoryDrawer>['onStageComments'];
  onLocateComment: React.ComponentProps<typeof StoryDrawer>['onLocateComment'];
  fieldReviewRequest?: number;
  onActiveFieldChange?: (fieldName?: string) => void;
  onVisitField?: (fieldName: string) => void;
  onTraceHop?: React.ComponentProps<typeof StoryDrawer>['onTraceHop'];
  onViewConcept?: React.ComponentProps<typeof StoryDrawer>['onViewConcept'];
  glossaryOpen?: boolean;
  onQuestion: React.ComponentProps<typeof StoryDrawer>['onQuestion'];
  onDiscussReview?: React.ComponentProps<typeof StoryDrawer>['onDiscussReview'];
  onAdoptAssumption?: React.ComponentProps<
    typeof StoryDrawer
  >['onAdoptAssumption'];
  onDeferAssumption?: React.ComponentProps<
    typeof StoryDrawer
  >['onDeferAssumption'];
  applyingAssumption?: string;
  onDisputeRequest: (scene: StoryScene, fieldName: string) => Promise<boolean>;
  onGapReview: (slot: FlowGapSlot, intent: CanvasAiIntent) => void;
  onRehearsalPrefix: (scope: RehearsalScope) => void;
  onDiscussDispute?: (
    item: { id: string; title: string },
    scene: StoryScene,
  ) => void;
  onReviewDispute?: React.ComponentProps<typeof StoryDrawer>['onReviewDispute'];
  onDisputeSource?: React.ComponentProps<typeof StoryDrawer>['onDisputeSource'];
  onSupplementDispute?: React.ComponentProps<
    typeof StoryDrawer
  >['onSupplementDispute'];
  disputeFeedback?: React.ComponentProps<typeof StoryDrawer>['disputeFeedback'];
  disputeDrafts?: React.ComponentProps<typeof StoryDrawer>['disputeDrafts'];
  onLocateDispute: (disputeId: string, scene: StoryScene) => void;
  disputeAiAvailable: boolean;
  allowModelAction: () => boolean;
  checkpoint?: TurnCheckpoint;
  onRevertRename?: () => void;
  selectedFlowId: string | null;
  selectFlowStep: (flowId: string, stepRef: string) => boolean;
  activeFlowStep: number | null;
  sourceStepRefs?: ReadonlySet<string>;
  stepFocusVersion: number;
  engineering: boolean;
  openDomain: (contextRef: string) => void;
  domainOpen: boolean;
  focusWhatIf: boolean;
  clearWhatIfFocus: () => void;
  openWhatIf?: () => void;
  aiConfigured?: boolean;
  onConfigureAi?: () => void;
  modelActionsBlocked: boolean;
  dispatchIntent: (intent: CanvasAiIntent) => Promise<boolean>;
  gapSlotPrompt: (flowId: string, slot: FlowGapSlot) => string;
  story: StoryPlaybackController;
  revealOnGraph: (id: string) => void;
  onOpenPrerequisite: (storyId: string, stepId: string) => void;
  reviewJump?: StoryLocationRequest;
  onReviewLocated?: (nonce: number) => void;
  assumptionStepKeys?: ReadonlyMap<string, string>;
  favorite?: boolean;
  onToggleFavorite?: () => void;
  nextTriage?: TriageItem;
  stepBlockLabel?: (sequence: number) => string | undefined;
  renderDiagnostics: (scene: StoryScene, blocking: boolean) => ReactNode;
  triageCount: number;
  onSelectTriageItem: (item: TriageItem) => void;
  reviewedCount: number;
  questionCount?: number;
  otherTriageCount: number;
  onOpenReviewList: () => void;
  analysis: LiveDeliveryPreview | null;
  stageActions?: ReactNode;
  storyMenuItems?: ReactNode;
  storyToolEditor?: ReactNode;
  nextQuestion?: ReactNode;
  changeReview?: ChangeReviewSources;
  commentListOpen?: boolean;
  commentListPosition?: React.ComponentProps<
    typeof StoryDrawer
  >['commentListPosition'];
  onCommentListClose?: () => void;
  onDiscussWhatIf?: React.ComponentProps<typeof StoryDrawer>['onDiscussWhatIf'];
  walkControls?: ReactNode;
  walkNotice?: ReactNode;
  structuralSources?: ReactNode;
  storyBadge?: NonNullable<
    React.ComponentProps<typeof StoryDrawer>['storyBadge']
  >;
  onOpenEngineering?: () => void;
  onOpenBusiness?: () => void;
  onStartRehearsal?: () => void;
  rehearsalUnavailable?: boolean;
  rehearsalSuspended?: boolean;
  rehearsalInterruption?: number;
  interactionInterruption?: number;
  quickMutate?: CanvasQuickMutatorActions;
  resolveChainDebug?: (
    flowId: string,
    intent: ChainStepOpenIntent,
  ) => { intent: ChainStepOpenIntent } | undefined;
  onOpenChainDebug?: (flowId: string, intent: ChainStepOpenIntent) => void;
  onOpenDiagnostics?: () => void;
  onOpenDeliveryRoute?: (routeId: string) => void;
  deliveryProgress?: ComponentProps<typeof StoryDrawer>['deliveryProgress'];
  onFieldDraft?: (intent: FieldRevisionDraftIntent) => void;
  onCompareStories?: (line?: StorySentence) => void;
  onSentenceFocus?: ComponentProps<typeof StoryDrawer>['onSentenceFocus'];
  engineeringReadOnly?: boolean;
  engineeringIssues?: readonly SensorIssue[];
}) => {
  const { document } = source;
  const occurrences =
    analysis && engineering ? indexDeliveryOccurrences(analysis) : undefined;
  const projectedAssumptions = story.projection?.assumptions;
  const assumptions = useMemo(() => {
    const byId = new Map(document.assumptions?.map((item) => [item.id, item]));
    return projectedAssumptions?.flatMap(({ id }) => {
      const current = byId.get(id);
      return current ? [current] : [];
    });
  }, [document.assumptions, projectedAssumptions]);
  const projectedDisputes = story.projection?.disputes;
  const disputes = useMemo(() => {
    const statusById = new Map(
      document.disputes?.map(({ id, status }) => [id, status]),
    );
    return projectedDisputes?.flatMap((item) => {
      const status = statusById.get(item.id);
      return status ? [{ ...item, status }] : [];
    });
  }, [document.disputes, projectedDisputes]);
  const { data: pair } = useStoryComparisonState({
    ...source,
    flowId: selectedFlowId,
    checkpointId:
      checkpoint &&
      (checkpoint.afterDocument === document ||
        checkpoint.changes.assumptionDelta.length > 0)
        ? checkpoint.turnId
        : undefined,
  });
  const storyDiff = useMemo(
    () =>
      pair?.after && pair.after.source !== 'structural'
        ? computeStoryProjectionDiff(pair.before, pair.after)
        : undefined,
    [pair],
  );
  const readinessActionsAvailable =
    !modelActionsBlocked && !story.stale && story.analysis.kind === 'ready';
  const onReviewRequest: NonNullable<
    React.ComponentProps<typeof StoryDrawer>['onReviewRequest']
  > = async (reviewRequest, scene) => {
    if (story.loading || story.stale || edits.revision() !== revision)
      return false;
    const { targetStepRef, fieldName } = reviewRequest;
    const findDispute = () =>
      edits
        .getDocument()
        .disputes?.find(
          ({ fieldTarget }) =>
            fieldTarget?.targetStepRef.storyId === targetStepRef.storyId &&
            fieldTarget?.targetStepRef.stepId === targetStepRef.stepId &&
            fieldTarget?.fieldName === fieldName,
        );
    const existing = findDispute();
    if (existing) {
      onLocateDispute(existing.id, scene);
      return true;
    }
    if (!disputeAiAvailable || modelActionsBlocked || !allowModelAction())
      return false;
    return onDisputeRequest(scene, fieldName);
  };
  const resolveLocally = async (
    resolutions: { id: string; action: 'confirm' | 'reopen' }[],
  ) => {
    if (modelActionsBlocked || story.stale || !allowModelAction()) return false;
    try {
      const live = edits.getDocument();
      if (
        edits.revision() !== revision ||
        resolutions.some(({ id, action }) => {
          const rendered = document.assumptions?.find((item) => item.id === id);
          const current = live.assumptions?.find((item) => item.id === id);
          return (
            !rendered ||
            !current ||
            rendered.currentChoice !== current.currentChoice ||
            rendered.status !== current.status ||
            (action === 'confirm') !== (current.status === 'ai_assumed')
          );
        })
      )
        throw Error('业务口径已变化，请重新核对。');
      const saved = await edits.requestEdit(
        { operator: 'resolve_assumptions', input: { resolutions } },
        { expectedRevision: revision },
      );
      if (!saved) throw Error('未能保存业务口径。');
      if (resolutions.every(({ action }) => action === 'confirm'))
        toast.success(
          resolutions.length > 1
            ? `已确认 ${resolutions.length} 项业务口径，请重新检查交付条件。`
            : '已确认业务口径，请重新检查交付条件。',
        );
      return true;
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : '未能保存业务口径。',
      );
      return false;
    }
  };
  const rename: RenameSemanticTerm = async (target, previousLabel, label) => {
    if (!allowModelAction()) return false;
    try {
      await edits.requestEdit({
        operator: 'rename_ubiquitous_term',
        input: { target, previousLabel, label },
      });
      return true;
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : '未能同步故事术语。',
      );
      return false;
    }
  };
  const validateComments: ValidateComments = ({ flowId, comments }, items) => {
    const live = edits.getDocument();
    const flows =
      live === document ? story.flows : createStoryIndex(live).flows;
    const flow = flows.find((entry) => entry.flowId === flowId);
    const invalid: number[] = [];
    const valid = comments.flatMap((comment, index) => {
      const matches =
        flow?.source === 'authored'
          ? flow.steps.filter(
              ({ storyId, stepId, entityId, origin }) =>
                (flow.journey || origin === 'local') &&
                storyId === comment.storyId &&
                stepId === comment.stepId &&
                entityId === comment.workObjectRef,
            )
          : [];
      const stepKey = items?.[index]?.stepKey;
      const step = stepKey
        ? matches.find(({ ref }) => ref === stepKey)
        : (matches.find(({ sequence }) => sequence === comment.stepSequence) ??
          (matches.length === 1 ? matches[0] : undefined));
      if (
        step &&
        comment.comment.trim() &&
        comment.comment.length <= 4000 &&
        (!comment.fieldName ||
          live.entities
            .find(({ id }) => id === step.entityId)
            ?.attributes?.some(({ name }) => name === comment.fieldName))
      )
        return [{ ...comment, stepSequence: step.sequence }];
      invalid.push(index);
      return [];
    });
    return {
      invalid,
      focus: valid.length ? { flowId, comments: valid } : undefined,
    };
  };
  return (
    <StoryDrawer
      onSentenceFocus={onSentenceFocus}
      retellingReview={
        story.projection?.source === 'authored' &&
        !story.stale &&
        !story.loading &&
        !modelActionsBlocked &&
        story.projection.flowId === selectedFlowId
          ? {
              workspace: source.rootPath,
              modelId: document.manifest.id,
              onCompare: onCompareStories,
            }
          : undefined
      }
      onCorrect={
        modelActionsBlocked ||
        story.stale ||
        !story.projection ||
        story.projection.source !== 'authored' ||
        story.projection.journey
          ? undefined
          : async (correction) => {
              if (!allowModelAction() || !story.projection) return false;
              try {
                const saved = await edits.requestEdit(
                  {
                    operator: 'upsert_stories',
                    input: {
                      stories: [
                        {
                          kind: 'fulfillment',
                          storyId: story.projection.flowId,
                          ...('activity' in correction
                            ? {
                                storytelling: {
                                  activities: [correction.activity],
                                },
                              }
                            : {
                                steps: {
                                  upsert: [
                                    {
                                      id: correction.stepId,
                                      narration: correction.narration,
                                    },
                                  ],
                                },
                              }),
                        },
                      ],
                    },
                  },
                  { expectedRevision: revision },
                );
                if (saved) toast.success('已保存故事纠正');
                return saved;
              } catch (error) {
                toast.error(
                  error instanceof Error
                    ? error.message
                    : '未能保存纠正，请重新核对。',
                );
                return false;
              }
            }
      }
      engineering={engineering}
      stepBlockLabel={stepBlockLabel}
      renderDiagnostics={renderDiagnostics}
      deliveryProgress={deliveryProgress}
      renderEngineering={(scene, navigation) => {
        const entityRef = scene.activity.workObject.entityId;
        const call =
          selectedFlowId && scene.stepRef
            ? occurrences?.storyCall(selectedFlowId, scene.stepRef)
            : undefined;
        const matched =
          call &&
          call.step.storyId === scene.storyId &&
          call.step.stepId === scene.stepId &&
          call.step.origin === scene.origin &&
          call.step.prerequisiteAlias === scene.prerequisiteAlias &&
          call.step.sequence === scene.stepIndex &&
          call.step.workObjectRef === entityRef
            ? call
            : undefined;
        const binding = matched?.step.routeId
          ? occurrences?.routeBinding(matched.step.routeId)
          : story.projection?.source === 'structural'
            ? occurrences?.structuralWriteBinding(entityRef)
            : undefined;
        const negativeCases =
          matched && occurrences
            ? deliveryStoryNegativeCases(occurrences, matched)
            : undefined;
        const issues = engineeringIssues ?? analysis?.issues;
        return (
          <StepEngineeringXRay
            scene={scene}
            flowId={selectedFlowId}
            inLens
            {...navigation}
            binding={binding}
            graph={graph}
            revision={analysis?.revision ?? source.revision}
            diagnostics={issues}
            negativeCases={negativeCases}
            readOnly={
              engineeringReadOnly ||
              story.stale ||
              scene.origin === 'prerequisite' ||
              scene.origin === 'fork_prefix' ||
              modelActionsBlocked ||
              !analysis
            }
            canReviseField={({ name, ruleRef }) =>
              !document.disputes?.some(
                ({ status, fieldTarget }) =>
                  status !== 'accepted' &&
                  fieldTarget?.fieldName === name &&
                  fieldTarget.targetStepRef.storyId === scene.storyId &&
                  fieldTarget.targetStepRef.stepId === scene.stepId,
              ) &&
              !document.assumptions?.some(
                ({ status, targetRefs }) =>
                  status === 'ai_assumed' &&
                  targetRefs.some(
                    (target) =>
                      (ruleRef && target.ruleIds?.includes(ruleRef)) ||
                      target.entityIds?.includes(entityRef) ||
                      (target.storyId === scene.storyId &&
                        (!target.stepId || target.stepId === scene.stepId) &&
                        !target.entityIds?.length &&
                        !target.ruleIds?.length),
                  ),
              )
            }
            lockRequestInput={quickMutate?.lockRequestInput}
            onDraft={onFieldDraft}
            resolveDebug={
              matched && !story.stale && selectedFlowId && resolveChainDebug
                ? (intent) => resolveChainDebug(selectedFlowId, intent)?.intent
                : undefined
            }
            onOpenDebug={
              selectedFlowId && onOpenChainDebug
                ? (intent) => onOpenChainDebug(selectedFlowId, intent)
                : undefined
            }
            onOpenDiagnostics={onOpenDiagnostics}
            onOpenDeliveryRoute={onOpenDeliveryRoute}
            onOpenDomain={domainOpen ? undefined : openDomain}
          />
        );
      }}
      stageActions={stageActions}
      storyMenuItems={storyMenuItems}
      storyToolEditor={storyToolEditor}
      nextQuestion={nextQuestion}
      changeReview={
        changeReview && {
          ...changeReview,
          document,
          rootPath: source.rootPath,
          handle: source.handle,
          revision: source.revision,
        }
      }
      commentListOpen={commentListOpen}
      onCommentListClose={onCommentListClose}
      commentListPosition={commentListPosition}
      fieldReviewRequest={fieldReviewRequest}
      onActiveFieldChange={onActiveFieldChange}
      onVisitField={onVisitField}
      onTraceHop={onTraceHop}
      onViewConcept={onViewConcept}
      glossaryOpen={glossaryOpen}
      hasConceptField={(entityId, name) =>
        graph.attribute(entityId, name) !== undefined
      }
      walkControls={walkControls}
      walkNotice={walkNotice}
      structuralSources={structuralSources}
      storyBadge={storyBadge}
      onOpenEngineering={onOpenEngineering}
      onOpenBusiness={onOpenBusiness}
      onStartRehearsal={onStartRehearsal}
      rehearsalUnavailable={rehearsalUnavailable}
      rehearsalSuspended={rehearsalSuspended}
      rehearsalInterruption={rehearsalInterruption}
      interactionInterruption={interactionInterruption}
      activeReviewStep={activeFlowStep ?? undefined}
      sourceStepRefs={sourceStepRefs}
      stepFocusVersion={stepFocusVersion}
      onReviewStep={selectFlowStep}
      diff={storyDiff}
      busy={modelActionsBlocked}
      onRename={modelActionsBlocked ? undefined : rename}
      checkpointControl={
        checkpoint?.transactions[0]?.operator === 'rename_ubiquitous_term' &&
        onRevertRename && (
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              已同步 {checkpoint.summary}
            </span>
            <Button
              variant="outline"
              size="xs"
              disabled={modelActionsBlocked}
              onClick={onRevertRename}
            >
              撤回术语改名
            </Button>
          </div>
        )
      }
      onReviewLocated={onReviewLocated}
      assumptionStepKeys={assumptionStepKeys}
      reviewJump={
        reviewJump?.workspace === source.rootPath ? reviewJump : undefined
      }
      favorite={favorite}
      onToggleFavorite={onToggleFavorite}
      assumptions={assumptions}
      reviewStrip={
        <div className="flex flex-wrap items-center gap-1">
          {triageCount + reviewedCount + questionCount > 0 && (
            <Button
              size="xs"
              variant="ghost"
              className="tabular-nums"
              onClick={onOpenReviewList}
            >
              {triageCount + reviewedCount > 0 && (
                <>
                  <span
                    aria-hidden="true"
                    className="grid size-4 place-items-center rounded-full"
                    style={{
                      background: `conic-gradient(var(--color-primary) ${(reviewedCount / (triageCount + reviewedCount)) * 100}%, var(--color-border) 0)`,
                    }}
                  >
                    <span className="size-3 rounded-full bg-surface" />
                  </span>
                  已审阅 {reviewedCount}/{triageCount + reviewedCount} ·
                  本故事待确认 {triageCount} 项
                </>
              )}
              {questionCount > 0 && (
                <span>
                  {triageCount + reviewedCount > 0 && ' · '}业务问题{' '}
                  {questionCount} 项
                </span>
              )}
            </Button>
          )}
          {nextTriage && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => onSelectTriageItem(nextTriage)}
            >
              下一项（第 {nextTriage.sequence} 步）
              <ArrowDown aria-hidden="true" />
            </Button>
          )}
          {!nextTriage && otherTriageCount > 0 && (
            <span className="text-muted-foreground tabular-nums">
              其余类别 {otherTriageCount} 项
            </span>
          )}
        </div>
      }
      onQuestion={onQuestion}
      reviewRevision={revision}
      onDiscussReview={
        story.stale || story.loading ? undefined : onDiscussReview
      }
      onAdoptAssumption={
        story.stale || story.loading ? undefined : onAdoptAssumption
      }
      onDeferAssumption={onDeferAssumption}
      applyingAssumption={applyingAssumption}
      onDiscussDispute={
        story.stale || story.loading ? undefined : onDiscussDispute
      }
      onResolveAssumption={
        story.stale || story.loading
          ? undefined
          : (resolution) => resolveLocally([resolution])
      }
      onReviewRequest={onReviewRequest}
      disputes={disputes}
      onDisputeSource={onDisputeSource}
      onReviewDispute={
        story.loading || story.stale ? undefined : onReviewDispute
      }
      onSupplementDispute={
        story.loading || story.stale ? undefined : onSupplementDispute
      }
      disputeFeedback={disputeFeedback}
      disputeDrafts={disputeDrafts}
      reviewComments={reviewComments}
      commentFlowLabels={commentFlowLabels}
      onStageComments={
        onStageComments &&
        ((batch) =>
          story.loading || story.stale || batch.focus.flowId !== selectedFlowId
            ? {
                accepted: false,
                reason: '故事投影已变化，请重新核对后生成草稿。',
              }
            : onStageComments(batch))
      }
      onLocateComment={
        onLocateComment &&
        ((item, position) => {
          if (story.loading || story.stale || item.flowId !== selectedFlowId)
            return false;
          const { focus } = validateComments(
            { flowId: item.flowId, comments: [item.comment] },
            [item],
          );
          const comment = focus?.comments[0];
          return !!comment && onLocateComment({ ...item, comment }, position);
        })
      }
      validateComments={validateComments}
      onReview={
        aiConfigured === false
          ? undefined
          : (storyReviewFocus) => {
              return dispatchIntent({
                focus: { kind: 'canvas', storyReviewFocus },
                prompt: '请根据这条修改意见修订所选字段。',
                sketch: false,
              });
            }
      }
      aiConfigured={aiConfigured}
      onConfigureAi={onConfigureAi}
      flowTitle={
        story.flows.find(({ flowId }) => flowId === selectedFlowId)?.flowTitle
      }
      focusWhatIf={focusWhatIf}
      onWhatIfFocused={clearWhatIfFocus}
      onOpenWhatIf={openWhatIf}
      onOpenBranchEntity={revealOnGraph}
      onOpenPrerequisite={onOpenPrerequisite}
      onGapSlot={
        !readinessActionsAvailable
          ? undefined
          : (slot) => {
              if (
                !selectedFlowId ||
                story.projection?.flowId !== selectedFlowId
              )
                return;
              const range = rehearsalRangeOf(story.projection.prefixProgress);
              const isExample = slot.category === 'example';
              if (
                isExample &&
                (!range ||
                  slot.stepSequence < range.fromStep ||
                  slot.stepSequence > range.toStep)
              )
                return;
              onGapReview(slot, {
                focus: { kind: 'entities', nodeIds: [slot.entityId] },
                prompt:
                  isExample && range && range.fromStep < slot.stepSequence
                    ? rehearsalPrefixPrompt(
                        selectedFlowId,
                        range.fromStep,
                        slot.stepSequence,
                      )
                    : gapSlotPrompt(selectedFlowId, slot),
                readOnly: !isExample,
                rehearsal:
                  isExample && range
                    ? {
                        flowId: selectedFlowId,
                        fromStep: range.fromStep,
                        toStep: slot.stepSequence,
                      }
                    : undefined,
                sketch: false,
              });
            }
      }
      onRehearsalPrefix={
        readinessActionsAvailable ? onRehearsalPrefix : undefined
      }
      onDiscussWhatIf={modelActionsBlocked ? undefined : onDiscussWhatIf}
      playback={story}
    />
  );
};
