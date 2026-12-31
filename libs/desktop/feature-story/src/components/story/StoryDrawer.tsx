import { BookOpen, ChevronRight } from 'lucide-react';
import type { StoryLocationRequest } from '../../model/storyLocation';
import type { RenameSemanticTerm } from './SemanticTermChip';
import {
  rehearsalRangeOf,
  type FlowGapSlot,
  type StoryProjectionDiff,
  type StoryScene,
} from '@evidence/model-core';
import type {
  RehearsalScope,
  StoryReviewFocus,
  WhatIfFocus,
} from '@evidence/desktop-contracts/agentIpc';
import {
  useCallback,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  ACCEPTANCE_STATUS_LABELS,
  Badge,
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  FLOW_SECTION_LABELS,
  STORY_ROLE_BADGES,
} from '@evidence/desktop-ui-kit';
import type { StoryPlaybackController } from '../../state/useStoryPlayback';
import { StorySandboxPane } from './StorySandboxPane';
import {
  StoryScriptView,
  type StoryEngineeringNavigation,
  type AuthoredTimeline,
} from './StoryScriptView';
import type { Assumption } from '@evidence/schema';
import type {
  DisputePlaybackPane,
  ProjectedDispute,
} from './DisputePlaybackPane';
import { StoryCommentList } from './StoryCommentList';
import { ChangeReviewPanel } from './ChangeReviewPanel';
import {
  type QueuedComment,
  type StageStoryComments,
  type StoryCommentListPosition,
  type StoryReviewComments,
  type ValidateComments,
} from '../../state/useStoryReviewComments';
import { useStoryDrawerReadingPosition } from './useStoryDrawerReadingPosition';
import {
  StoryDrawerCommentEditor,
  useStoryDrawerComments,
} from './StoryDrawerComments';
import {
  StoryDrawerBody,
  StoryDrawerFrame,
  StoryDrawerHeader,
} from './StoryDrawerFrame';
import { useStoryDrawerDisputes } from './useStoryDrawerDisputes';

/** Presentation state can outlive the drawer without keeping its DOM mounted. */
export function useStoryDrawerViewState() {
  const scrollPositions = useRef(new Map<string, number>());
  const [prerequisites, setPrerequisites] = useState<{
    flowId?: string;
    open: boolean;
  }>();
  const [systemFields, setSystemFields] = useState<
    ReadonlyMap<string, boolean>
  >(new Map());
  const setSystemFieldOpen = useCallback(
    ({ sceneKey, open }: { sceneKey: string; open: boolean }) => {
      setSystemFields((current) => new Map(current).set(sceneKey, open));
    },
    [],
  );
  return {
    scrollPositions,
    prerequisites,
    setPrerequisites,
    systemFields,
    setSystemFields: setSystemFieldOpen,
  };
}

interface StoryDrawerProps {
  authored?: AuthoredTimeline;
  onSentenceFocus?: ComponentProps<typeof StoryScriptView>['onSentenceFocus'];
  nextQuestion?: ReactNode;
  viewState?: ReturnType<typeof useStoryDrawerViewState>;
  playback: StoryPlaybackController;
  focusWhatIf?: boolean;
  onWhatIfFocused?: () => void;
  onOpenWhatIf?: () => void;
  flowTitle?: string;
  collapsed?: boolean;
  aiConfigured?: boolean;
  onConfigureAi?: () => void;
  onOpenPrerequisite?: (storyId: string, stepId: string) => void;
  onOpenBranchEntity?: (nodeId: string) => void;
  onDiscussWhatIf?: (focus: WhatIfFocus) => void;
  activeReviewStep?: number;
  sourceStepRefs?: ReadonlySet<string>;
  stepFocusVersion?: number;
  onReviewStep?: (flowId: string, stepRef: string) => boolean;
  diff?: StoryProjectionDiff;
  assumptions?: readonly Assumption[];
  onResolveAssumption?: ComponentProps<
    typeof StoryScriptView
  >['onResolveAssumption'];
  onDiscussReview?: ComponentProps<typeof StoryScriptView>['onDiscussReview'];
  onAdoptAssumption?: ComponentProps<
    typeof StoryScriptView
  >['onAdoptAssumption'];
  onDeferAssumption?: ComponentProps<
    typeof StoryScriptView
  >['onDeferAssumption'];
  applyingAssumption?: string;
  reviewRevision?: number;
  onDiscussDispute?: (
    item: { id: string; title: string },
    scene: StoryScene,
  ) => void;
  disputes?: NonNullable<StoryPlaybackController['projection']>['disputes'];
  onReviewDispute?: (id: string, status: ProjectedDispute['status']) => void;
  onDisputeSource?: (
    id: string,
    scene: StoryScene,
    source: { storyId: string; stepId: string; fieldName: string },
  ) => void;
  onSupplementDispute?: (id: string, scene: StoryScene, facts: string) => void;
  disputeFeedback?: React.ComponentProps<
    typeof DisputePlaybackPane
  >['feedback'];
  disputeDrafts?: React.ComponentProps<typeof DisputePlaybackPane>['drafts'];
  onQuestion?: (scene: StoryScene, fieldName: string) => void;
  onReviewRequest?: (
    request: {
      kind: 'dispute';
      targetStepRef: { storyId: string; stepId: string };
      fieldName: string;
    },
    scene: StoryScene,
  ) => void | Promise<boolean>;
  onRename?: RenameSemanticTerm;
  checkpointControl?: ReactNode;
  reviewJump?: StoryLocationRequest;
  onReviewLocated?: (nonce: number) => void;
  assumptionStepKeys?: ReadonlyMap<string, string>;
  onReview?: (focus: StoryReviewFocus) => Promise<boolean>;
  reviewComments: StoryReviewComments;
  commentFlowLabels?: ReadonlyMap<string, string>;
  onStageComments?: StageStoryComments;
  onLocateComment?: (
    item: QueuedComment,
    position: StoryCommentListPosition,
  ) => boolean;
  validateComments: ValidateComments;
  fieldReviewRequest?: number;
  onActiveFieldChange?: (fieldName?: string) => void;
  onVisitField?: (fieldName: string) => void;
  onTraceHop?: ComponentProps<typeof StoryScriptView>['onTraceHop'];
  onViewConcept?: React.ComponentProps<typeof StoryScriptView>['onViewConcept'];
  hasConceptField?: React.ComponentProps<
    typeof StoryScriptView
  >['hasConceptField'];
  glossaryOpen?: boolean;
  busy?: boolean;
  engineering?: boolean;
  renderEngineering?: (
    scene: StoryScene,
    navigation: StoryEngineeringNavigation,
  ) => ReactNode;
  deliveryProgress?: {
    exampleReady?: number;
    compiled?: number;
    total: number;
  };
  stepBlockLabel?: (sequence: number) => string | undefined;
  renderDiagnostics?: (scene: StoryScene, blocking: boolean) => ReactNode;
  reviewStrip?: ReactNode;
  stageActions?: ReactNode;
  changeReview?: ComponentProps<typeof ChangeReviewPanel>;
  commentListOpen?: boolean;
  onCommentListClose?: () => void;
  commentListPosition?: StoryCommentListPosition;
  walkControls?: ReactNode;
  walkNotice?: ReactNode;
  structuralSources?: ReactNode;
  storyBadge?: keyof typeof STORY_ROLE_BADGES;
  onOpenEngineering?: () => void;
  onOpenBusiness?: () => void;
  onGapSlot?: (slot: FlowGapSlot) => void;
  onRehearsalPrefix?: (scope: RehearsalScope) => void;
}

export const StoryDrawer = ({
  authored,
  onSentenceFocus,
  nextQuestion,
  viewState,
  playback,
  focusWhatIf = false,
  onWhatIfFocused,
  onOpenWhatIf,
  flowTitle,
  collapsed = false,
  aiConfigured = true,
  onConfigureAi,
  onOpenBranchEntity,
  onOpenPrerequisite,
  onDiscussWhatIf,
  activeReviewStep,
  sourceStepRefs,
  stepFocusVersion,
  onReviewStep,
  diff,
  assumptions,
  onResolveAssumption,
  onDiscussReview,
  onAdoptAssumption,
  onDeferAssumption,
  applyingAssumption,
  reviewRevision,
  onDiscussDispute,
  disputes = playback.projection?.disputes,
  onReviewDispute,
  onSupplementDispute,
  onDisputeSource,
  disputeFeedback,
  disputeDrafts,
  onReviewRequest,
  onQuestion,
  onRename,
  checkpointControl,
  reviewJump,
  onReviewLocated,
  assumptionStepKeys,
  onReview,
  reviewComments: comments,
  commentFlowLabels,
  onStageComments,
  onLocateComment,
  validateComments,
  fieldReviewRequest,
  onActiveFieldChange,
  onVisitField,
  onTraceHop,
  onViewConcept,
  hasConceptField,
  glossaryOpen,
  busy = false,
  engineering = false,
  renderEngineering,
  stepBlockLabel,
  renderDiagnostics,
  deliveryProgress,
  stageActions,
  changeReview,
  commentListOpen: controlledCommentList,
  onCommentListClose,
  commentListPosition,
  walkControls,
  walkNotice,
  structuralSources,
  storyBadge,
  onOpenEngineering,
  onOpenBusiness,
  reviewStrip,
  onGapSlot,
  onRehearsalPrefix,
}: StoryDrawerProps) => {
  const localView = useStoryDrawerViewState();
  const {
    scrollPositions,
    prerequisites,
    setPrerequisites,
    systemFields,
    setSystemFields,
  } = viewState ?? localView;
  const { step, scene: currentScene, activeFlowId, analysis } = playback;
  const graphActive = !authored || authored.id === activeFlowId;
  const projection = graphActive ? playback.projection : undefined;
  const activeStep = activeReviewStep ?? step?.sequence;
  const reading = useStoryDrawerReadingPosition({
    playback,
    authored,
    activeStep,
    collapsed,
    scrollPositions,
    reviewJump,
    onReviewLocated,
    onReviewStep,
    setSystemFields,
    diff,
    assumptions,
    disputes,
  });
  const [localWhatIfStep, setLocalWhatIfStep] = useState<string>();
  const title = authored?.title ?? flowTitle ?? projection?.storyTitle;
  const kind =
    graphActive && storyBadge && storyBadge !== 'composition'
      ? STORY_ROLE_BADGES[storyBadge]
      : undefined;
  const act = graphActive ? playback.activeAct : undefined;
  const contextCrumb = (
    <>
      <BookOpen aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate">
        {projection?.source === 'structural'
          ? FLOW_SECTION_LABELS.structural
          : FLOW_SECTION_LABELS.stories}
      </span>
      {authored?.simulated && <span>· 模拟故事</span>}
      {(act?.contextLabel ?? projection?.primaryContextLabel) && (
        <>
          <ChevronRight aria-hidden="true" className="size-3 shrink-0" />
          <span className="truncate">
            {act?.contextLabel ?? projection?.primaryContextLabel}
          </span>
        </>
      )}
      {act && (
        <>
          <ChevronRight aria-hidden="true" className="size-3 shrink-0" />
          <span className="truncate">
            幕 {(projection?.acts?.indexOf(act) ?? 0) + 1} ·{' '}
            {act.alias ?? act.storyTitle}
          </span>
        </>
      )}
    </>
  );
  const analysisReady = !playback.stale && analysis.kind === 'ready';
  const progress = analysisReady ? projection?.prefixProgress : undefined;
  const frontier = progress?.frontierStepSequence;
  const rehearsal = rehearsalRangeOf(progress);
  const delivery = analysisReady ? deliveryProgress : undefined;
  const compiled =
    progress?.modelingReadyPrefixLength === undefined ? undefined : progress;
  const compiledCount = delivery?.compiled ?? compiled?.compiledCount;
  const compiledTotal =
    delivery?.compiled === undefined ? compiled?.totalCount : delivery.total;
  const examples = delivery?.exampleReady !== undefined ? delivery : undefined;
  const analysisPending = analysis.kind === 'pending';
  const analysisError = analysis.kind === 'error' ? analysis : undefined;
  const gapAction = analysisReady ? onGapSlot : undefined;
  const flowId = projection?.flowId;
  const commentPanel = useStoryDrawerComments({
    comments,
    flowId,
    authored: projection?.source === 'authored',
    onReview,
    controlledListOpen: controlledCommentList,
    onListClose: onCommentListClose,
  });
  const { disputesByStep, onDispute, renderInlineDisputes } =
    useStoryDrawerDisputes({
      scenes: projection?.scenes ?? [],
      flowId,
      authored: projection?.source === 'authored',
      disputes,
      busy,
      onReviewRequest: aiConfigured ? onReviewRequest : undefined,
      onReviewDispute,
      onDiscussDispute: aiConfigured ? onDiscussDispute : undefined,
      onSupplementDispute: aiConfigured ? onSupplementDispute : undefined,
      onConfigureAi: aiConfigured ? undefined : onConfigureAi,
      onDisputeSource,
      disputeFeedback,
      disputeDrafts,
      onOpenPrerequisite,
      jumpToScene: reading.jumpToScene,
    });
  return (
    <StoryDrawerFrame
      aria-busy={graphActive && playback.loading}
      data-story-analysis={analysis.kind}
      inert={collapsed}
    >
      <section
        aria-label="故事时间线"
        data-story-id={authored?.id ?? flowId}
        className="flex min-h-0 flex-1 flex-col"
      >
        {(title || stageActions || changeReview) && (
          <StoryDrawerHeader>
            <div className="flex min-w-0 items-center">
              {graphActive && walkControls ? (
                <Popover key={activeFlowId}>
                  <PopoverTrigger asChild>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="min-w-0 justify-start px-0 text-xs"
                      aria-label="流程上下文与走查历史"
                    >
                      {contextCrumb}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    className="w-auto max-w-[min(90vw,34rem)]"
                  >
                    {walkControls}
                  </PopoverContent>
                </Popover>
              ) : (
                <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  {contextCrumb}
                </div>
              )}
              {authored && <div className="ms-auto">{authored.verify}</div>}
            </div>
            <div className="flex min-h-8 min-w-0 items-center gap-2">
              <h1
                ref={authored?.heading}
                tabIndex={-1}
                className="min-w-0 truncate text-[22px] leading-tight font-bold"
                title={title}
              >
                {title}
              </h1>
              {kind && (
                <Badge
                  variant={kind.variant}
                  className={
                    storyBadge === 'primary'
                      ? 'rounded border-transparent bg-accent text-[11px] text-primary'
                      : undefined
                  }
                >
                  {kind.label}
                </Badge>
              )}
              {authored?.acceptance}
              {!authored &&
                title &&
                (engineering ||
                  analysisPending ||
                  analysisError ||
                  examples) && (
                  <div
                    role="group"
                    aria-label="流程分析"
                    aria-description={
                      examples ? '示例数据齐备不代表规则通过。' : undefined
                    }
                    className="ms-auto flex min-w-0 items-center gap-2 overflow-x-auto text-xs whitespace-nowrap tabular-nums text-muted-foreground"
                  >
                    {analysisPending ? (
                      <span role="progressbar" aria-label="正在分析流程">
                        正在分析流程…
                      </span>
                    ) : analysisError ? (
                      <span
                        role={analysisError.retry ? 'alert' : undefined}
                        title={analysisError.message}
                      >
                        流程分析失败
                      </span>
                    ) : (
                      <>
                        {examples && (
                          <span title="示例数据齐备不代表规则通过。">
                            示例数据齐备{' '}
                            <strong className="font-semibold text-foreground">
                              {examples.exampleReady}/{examples.total}
                            </strong>{' '}
                            步
                          </span>
                        )}
                        {engineering &&
                          (compiledCount !== undefined ? (
                            <span>
                              已编译{' '}
                              <strong className="font-semibold text-foreground">
                                {compiledCount}/{compiledTotal}
                              </strong>{' '}
                              步
                            </span>
                          ) : (
                            <span>编译未核对</span>
                          ))}
                      </>
                    )}
                    {analysisError?.retry && (
                      <Button
                        size="xs"
                        variant="outline"
                        aria-description={analysisError.message}
                        onClick={analysisError.retry}
                      >
                        重试流程分析
                      </Button>
                    )}
                  </div>
                )}
            </div>
            <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-x-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <div
                  role={authored ? 'group' : undefined}
                  aria-label={authored ? '流程分析' : undefined}
                  className="flex flex-wrap items-center gap-x-2 tabular-nums"
                >
                  <span>
                    {authored?.count === 0
                      ? '仅叙述，尚无可验收的操作'
                      : `共 ${authored?.count ?? playback.stepCount} 步`}
                  </span>
                  {authored?.analysis}
                </div>
                {graphActive && reviewStrip}
                {controlledCommentList === undefined &&
                  commentPanel.queue.length > 0 && (
                    <Button
                      size="xs"
                      variant="ghost"
                      className="tabular-nums"
                      onClick={commentPanel.openList}
                    >
                      修改意见 {commentPanel.queue.length}
                    </Button>
                  )}
              </div>
              <div className="ms-auto flex flex-wrap items-center justify-end gap-1">
                {stageActions}
                {changeReview && <ChangeReviewPanel {...changeReview} />}
              </div>
            </div>
            {authored?.verification}
          </StoryDrawerHeader>
        )}
        {graphActive && walkNotice}
        {graphActive &&
          (playback.loading || playback.stepLoading ? (
            <div
              className="px-3 py-1 text-xs text-muted-foreground"
              role="status"
            >
              {playback.loading ? '正在读取故事…' : '正在读取步骤预览…'}
            </div>
          ) : playback.error || playback.stepError ? (
            <div className="flex flex-wrap items-center gap-1 border-b border-warning-border bg-warning-subtle px-4 py-1 text-xs">
              <span role="alert">
                {playback.error ? '故事读取失败：' : '步骤预览读取失败：'}
                <span>{playback.error ?? playback.stepError}</span>
              </span>
              <Button size="xs" variant="outline" onClick={playback.retry}>
                重新读取
              </Button>
            </div>
          ) : null)}
        {reading.anchorLost && (
          <p role="status" className="px-3 py-1 text-xs text-muted-foreground">
            原阅读步骤已删除，请重新选择。
          </p>
        )}
        {reading.locationStatus && (
          <p role="status" className="px-3 py-1 text-xs text-muted-foreground">
            {reading.locationStatus}
          </p>
        )}
        <StoryDrawerBody ref={reading.scrollRoot} onScroll={reading.onScroll}>
          {projection?.source === 'structural' ? (
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">
                {FLOW_SECTION_LABELS.structural}（仅预览）
              </Badge>
              {structuralSources}
            </div>
          ) : (
            (rehearsal ||
              (progress?.frontierCategory === 'modeling' &&
                frontier !== undefined)) && (
              <div className="flex flex-wrap items-center gap-2">
                {progress?.frontierCategory === 'modeling' &&
                  frontier !== undefined && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => reading.jumpToScene(frontier)}
                    >
                      聚焦{ACCEPTANCE_STATUS_LABELS.frontier.label}（第{' '}
                      {frontier} 步）
                    </Button>
                  )}
                {rehearsal && flowId && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={!onRehearsalPrefix}
                      aria-description="将写入模拟示例，不代表真实记录"
                      onClick={() =>
                        onRehearsalPrefix?.({ flowId, ...rehearsal })
                      }
                    >
                      补全前 {rehearsal.toStep} 步示例单据
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      将写入模拟示例，不代表真实记录
                    </span>
                  </div>
                )}
              </div>
            )
          )}
          {projection?.kind === 'breach_branch' && projection.branchContext && (
            <div
              role="note"
              aria-label="违约处置分支说明"
              className="flex items-baseline gap-1.5 rounded-lg border border-warning-border bg-warning-subtle px-2.5 py-1.5 text-[11.5px] text-warning"
            >
              <strong className="shrink-0 font-semibold">
                <span aria-hidden="true">⑂ </span>违约处置分支
              </strong>
              <span className="wrap-anywhere">{projection.branchContext}</span>
            </div>
          )}
          {!projection?.acts?.length &&
          projection?.prerequisiteFacts?.length ? (
            <details
              key={`prerequisites:${activeFlowId}`}
              open={
                prerequisites !== undefined &&
                prerequisites.flowId === activeFlowId &&
                prerequisites.open
              }
              onToggle={(event) => {
                const { open } = event.currentTarget;
                setPrerequisites({ flowId: activeFlowId, open });
              }}
              className="rounded-lg border border-border bg-surface px-2.5 py-1.5"
            >
              <summary className="cursor-pointer font-semibold">
                此前已完成的步骤
              </summary>
              <ul className="mt-1 list-disc space-y-1 ps-4">
                {projection.prerequisiteFacts.map(
                  ({
                    storyId,
                    title,
                    alias,
                    instanceLabel,
                    receipts,
                    steps,
                  }) => (
                    <li key={alias ?? storyId} className="wrap-anywhere">
                      {title}
                      {alias ? `（${alias}）` : ''}
                      {instanceLabel ? ` · ${instanceLabel}` : ''} ·{' '}
                      {steps?.length && onOpenPrerequisite
                        ? steps.map(({ stepId, label }) => (
                            <Button
                              key={stepId}
                              size="xs"
                              variant="ghost"
                              onClick={() =>
                                onOpenPrerequisite(storyId, stepId)
                              }
                            >
                              {label} ↗
                            </Button>
                          ))
                        : receipts.join('、')}
                    </li>
                  ),
                )}
              </ul>
            </details>
          ) : null}
          {(authored || projection) && (
            <StoryScriptView
              key={authored?.id ?? projection?.flowId}
              authored={authored}
              projection={projection}
              sourceStepRefs={sourceStepRefs}
              onSentenceFocus={
                authored || collapsed || playback.stale || playback.loading
                  ? undefined
                  : onSentenceFocus
              }
              activeStep={activeStep}
              stepFocusVersion={stepFocusVersion}
              onOpenEngineering={onOpenEngineering}
              onOpenBusiness={onOpenBusiness}
              disputeCounts={disputesByStep}
              jumpStep={
                reading.jumpSequence ??
                (focusWhatIf ? step?.sequence : undefined)
              }
              location={reading.location}
              revealField={reading.revealField}
              onActiveStep={(sequence) =>
                !playback.blockedScenes.has(sequence) &&
                !!reading.selectStep(sequence)
              }
              fieldReviewRequest={fieldReviewRequest}
              onActiveFieldChange={onActiveFieldChange}
              onVisitField={onVisitField}
              onTraceHop={onTraceHop}
              onViewConcept={onViewConcept}
              hasConceptField={hasConceptField}
              glossaryOpen={glossaryOpen}
              onComment={commentPanel.openComment}
              diff={graphActive ? diff : undefined}
              assumptions={graphActive ? assumptions : undefined}
              assumptionStepKeys={assumptionStepKeys}
              onResolveAssumption={onResolveAssumption}
              onDiscussReview={onDiscussReview}
              onAdoptAssumption={onAdoptAssumption}
              onDeferAssumption={onDeferAssumption}
              applyingAssumption={applyingAssumption}
              reviewRevision={reviewRevision}
              busy={busy}
              engineering={engineering}
              renderEngineering={renderEngineering}
              stepBlockLabel={stepBlockLabel}
              renderDiagnostics={renderDiagnostics}
              onRename={onRename}
              onDispute={onDispute}
              onQuestion={aiConfigured ? onQuestion : undefined}
              renderDisputes={renderInlineDisputes}
              onGapSlot={gapAction}
              exampleGapRange={rehearsal}
              systemFields={systemFields}
              onSystemFieldsChange={setSystemFields}
              renderWhatIf={(scene, actions) =>
                step?.sequence === scene.stepIndex && (
                  <StorySandboxPane
                    key={step.ref}
                    actions={actions}
                    playback={playback}
                    engineering={engineering}
                    focusRequested={focusWhatIf || localWhatIfStep === step.ref}
                    onFocused={() => {
                      setLocalWhatIfStep(undefined);
                      onWhatIfFocused?.();
                    }}
                    aiConfigured={aiConfigured}
                    onConfigureAi={onConfigureAi}
                    onOpenBranchEntity={onOpenBranchEntity}
                    onDiscussWhatIf={onDiscussWhatIf}
                    onPlayBranch={playback.selectFlow}
                    onOpenRequest={(request) => {
                      playback.jumpToStep(request.sequence);
                      if (onOpenWhatIf) onOpenWhatIf();
                      else setLocalWhatIfStep(request.ref);
                    }}
                  />
                )
              }
            />
          )}
          {nextQuestion}
        </StoryDrawerBody>
      </section>
      {checkpointControl && (
        <div className="shrink-0 border-t border-border bg-surface px-3 py-2">
          {checkpointControl}
        </div>
      )}
      <StoryDrawerCommentEditor
        comments={comments}
        flowId={flowId}
        queuedCount={commentPanel.queue.length}
        busy={busy}
        onReview={onReview}
        validateComments={validateComments}
      />
      {flowId && commentPanel.listOpen && (
        <StoryCommentList
          key={flowId}
          comments={comments}
          flowLabels={commentFlowLabels}
          flowId={flowId}
          queue={commentPanel.queue}
          onStageComments={aiConfigured ? onStageComments : undefined}
          onAdd={
            commentPanel.openComment &&
            currentScene &&
            !playback.stale &&
            !playback.loading &&
            (projection?.composed || currentScene.origin === 'local')
              ? () => commentPanel.openComment?.(currentScene)
              : undefined
          }
          position={commentListPosition}
          validate={validateComments}
          onLocate={onLocateComment}
          onClose={commentPanel.closeList}
        />
      )}
    </StoryDrawerFrame>
  );
};
