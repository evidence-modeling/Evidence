import { BookOpen, ChevronRight, Star } from 'lucide-react';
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
} from './StoryScriptView';
import type { Assumption } from '@evidence/schema';
import type {
  DisputePlaybackPane,
  ProjectedDispute,
} from './DisputePlaybackPane';
import { StoryCommentList } from './StoryCommentList';
import { ChangeReviewPanel } from './ChangeReviewPanel';
import { useStoryRehearsal } from '../../state/useStoryRehearsal';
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
import { StoryDrawerRehearsalControls } from './StoryDrawerRehearsalControls';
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
  onCorrect?: ComponentProps<typeof StoryScriptView>['onCorrect'];
  retellingReview?: ComponentProps<typeof StoryScriptView>['retellingReview'];
  onSentenceFocus?: ComponentProps<typeof StoryScriptView>['onSentenceFocus'];
  storyMenuItems?: ReactNode;
  storyToolEditor?: ReactNode;
  nextQuestion?: ReactNode;
  viewState?: ReturnType<typeof useStoryDrawerViewState>;
  playback: StoryPlaybackController;
  focusWhatIf?: boolean;
  onWhatIfFocused?: () => void;
  onOpenWhatIf?: () => void;
  flowTitle?: string;
  collapsed?: boolean;
  /** Explicitly opens technical step detail; omitted in business reading. */
  detailsVisible?: boolean;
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
  favorite?: boolean;
  onToggleFavorite?: () => void;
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
  changeReview?: Omit<ComponentProps<typeof ChangeReviewPanel>, 'onOpen'>;
  commentListOpen?: boolean;
  onCommentListClose?: () => void;
  commentListPosition?: StoryCommentListPosition;
  walkControls?: ReactNode;
  walkNotice?: ReactNode;
  structuralSources?: ReactNode;
  storyBadge?: keyof typeof STORY_ROLE_BADGES;
  onOpenEngineering?: () => void;
  onOpenBusiness?: () => void;
  onStartRehearsal?: () => void;
  rehearsalUnavailable?: boolean;
  rehearsalSuspended?: boolean;
  rehearsalInterruption?: number;
  interactionInterruption?: number;
  onGapSlot?: (slot: FlowGapSlot) => void;
  onRehearsalPrefix?: (scope: RehearsalScope) => void;
}

export const StoryDrawer = ({
  onCorrect,
  retellingReview,
  onSentenceFocus,
  storyMenuItems,
  storyToolEditor,
  nextQuestion,
  viewState,
  playback,
  focusWhatIf = false,
  onWhatIfFocused,
  onOpenWhatIf,
  flowTitle,
  collapsed = false,
  detailsVisible = false,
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
  favorite,
  onToggleFavorite,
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
  onStartRehearsal,
  rehearsalUnavailable = false,
  rehearsalSuspended = false,
  rehearsalInterruption,
  interactionInterruption,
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
  const { step, activeFlowId, projection, analysis } = playback;
  const activeStep = activeReviewStep ?? step?.sequence;
  const [revealVersion, setRevealVersion] = useState(0);
  const transport = useStoryRehearsal({
    playback,
    engineering,
    suspended: rehearsalSuspended,
    unavailable: collapsed || busy || rehearsalUnavailable,
    interruption: rehearsalInterruption,
    interactionInterruption,
    cursorVersion: stepFocusVersion,
    onStart: onStartRehearsal,
    reveal: () => setRevealVersion((version) => version + 1),
  });
  const reading = useStoryDrawerReadingPosition({
    playback,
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
  const jumpToScene = (sequence: number) => {
    transport.stop();
    reading.jumpToScene(sequence);
  };
  const [localWhatIfStep, setLocalWhatIfStep] = useState<string>();
  const title = flowTitle ?? projection?.storyTitle;
  const kind =
    storyBadge && storyBadge !== 'journey'
      ? STORY_ROLE_BADGES[storyBadge]
      : undefined;
  const act = playback.activeAct;
  const contextCrumb = (
    <>
      <BookOpen aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate">
        {projection?.source === 'structural'
          ? FLOW_SECTION_LABELS.structural
          : projection?.journey || storyBadge === 'journey'
            ? FLOW_SECTION_LABELS.journeys
            : FLOW_SECTION_LABELS.stories}
      </span>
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
  const compactStory = !engineering;
  const compactStoryActions = compactStory ? (
    <>
      {!detailsVisible && (
        <StoryDrawerRehearsalControls
          playback={playback}
          transport={transport}
        />
      )}
      {storyMenuItems}
      {stageActions}
      {changeReview && (
        <ChangeReviewPanel {...changeReview} onOpen={transport.stop} />
      )}
    </>
  ) : (
    storyMenuItems
  );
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
      jumpToScene,
      onInteraction: transport.stop,
    });
  return (
    <section
      aria-label="业务故事"
      aria-busy={playback.loading}
      data-story-analysis={analysis.kind}
      inert={collapsed}
      lang="zh-CN"
      className="flex h-full min-h-0 min-w-0 flex-col bg-background text-sm text-foreground @container/stage"
    >
      {(title || stageActions || changeReview) && (
        <header className="shrink-0 border-b border-border bg-surface py-3">
          <div className="mx-auto grid max-w-story-stage-width content-start gap-1.5 px-[clamp(16px,4cqi,24px)]">
            <div className="flex min-w-0 items-center justify-between gap-2">
              {walkControls ? (
                <Popover key={activeFlowId}>
                  <PopoverTrigger asChild>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="min-w-0 justify-start px-0 text-xs"
                      aria-label="流程上下文与走查历史"
                      onClick={transport.stop}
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
              {compactStory && title && (
                <h1
                  tabIndex={-1}
                  className="min-w-0 truncate text-[22px] leading-tight font-bold"
                  title={title}
                >
                  {title}
                </h1>
              )}
              {(!compactStory || detailsVisible) && (
                <StoryDrawerRehearsalControls
                  playback={playback}
                  transport={transport}
                />
              )}
              {compactStory &&
                controlledCommentList === undefined &&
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
            {!compactStory && (
              <>
                <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-2">
                  <h1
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
                  {onToggleFavorite && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={favorite ? '取消收藏流程' : '收藏流程'}
                      aria-pressed={!!favorite}
                      title={favorite ? '取消收藏流程' : '收藏流程'}
                      onClick={onToggleFavorite}
                    >
                      <Star
                        aria-hidden="true"
                        className={favorite ? 'size-4 fill-current' : 'size-4'}
                      />
                    </Button>
                  )}
                  {title && (
                    <div
                      role="group"
                      aria-label="流程分析"
                      aria-description={
                        examples ? '示例数据齐备不代表规则通过。' : undefined
                      }
                      className="ms-auto flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums text-muted-foreground"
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
                      ) : compiledCount !== undefined ? (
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
                          <span>
                            已编译{' '}
                            <strong className="font-semibold text-foreground">
                              {compiledCount}/{compiledTotal}
                            </strong>{' '}
                            步
                          </span>
                        </>
                      ) : (
                        <span>编译未核对</span>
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
                    <span className="tabular-nums">
                      共 {playback.stepCount} 步
                    </span>
                    {reviewStrip}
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
                    {changeReview && (
                      <ChangeReviewPanel
                        {...changeReview}
                        onOpen={transport.stop}
                      />
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </header>
      )}
      {walkNotice}
      {playback.loading || playback.stepLoading ? (
        <div className="px-3 py-1 text-xs text-muted-foreground" role="status">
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
      ) : null}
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
      <div
        ref={reading.scrollRoot}
        tabIndex={0}
        aria-label="故事阅读区"
        data-story-scroll=""
        onScroll={reading.onScroll}
        className="mx-auto flex min-h-0 w-full flex-1 flex-col overflow-y-auto overscroll-contain [scrollbar-width:thin] [overflow-anchor:none]"
      >
        <div className="mx-auto flex w-full max-w-story-stage-width flex-col gap-3 ps-[clamp(16px,4cqi,24px)] pe-[max(12px,calc(clamp(16px,4cqi,24px)+100%-100cqi))] pt-4 pb-8">
          {playback.projection?.source === 'structural' ? (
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
                      onClick={() => jumpToScene(frontier)}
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
          {playback.projection?.kind === 'breach_branch' &&
            playback.projection.branchContext && (
              <div
                role="note"
                aria-label="违约处置分支说明"
                className="flex items-baseline gap-1.5 rounded-lg border border-warning-border bg-warning-subtle px-2.5 py-1.5 text-[11.5px] text-warning"
              >
                <strong className="shrink-0 font-semibold">
                  <span aria-hidden="true">⑂ </span>违约处置分支
                </strong>
                <span className="wrap-anywhere">
                  {playback.projection.branchContext}
                </span>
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
          {storyToolEditor}
          {projection && (
            <StoryScriptView
              key={projection.flowId}
              projection={projection}
              sourceStepRefs={sourceStepRefs}
              onCorrect={onCorrect}
              retellingReview={retellingReview}
              onSentenceFocus={onSentenceFocus}
              storyMenuItems={compactStoryActions}
              detailsVisible={engineering || detailsVisible}
              activeStep={activeStep}
              stepFocusVersion={stepFocusVersion}
              revealVersion={revealVersion}
              onInteraction={transport.stop}
              onOpenEngineering={onOpenEngineering}
              onOpenBusiness={onOpenBusiness}
              disputeCounts={disputesByStep}
              jumpStep={
                reading.jumpSequence ??
                (focusWhatIf ? step?.sequence : undefined)
              }
              location={reading.location}
              revealField={reading.revealField}
              onActiveStep={(sequence) => !!reading.selectStep(sequence)}
              fieldReviewRequest={fieldReviewRequest}
              onActiveFieldChange={onActiveFieldChange}
              onVisitField={onVisitField}
              onTraceHop={onTraceHop}
              onViewConcept={
                onViewConcept &&
                ((entityId, attribute, location) => {
                  transport.stop();
                  onViewConcept(entityId, attribute, location);
                })
              }
              hasConceptField={hasConceptField}
              glossaryOpen={glossaryOpen}
              onComment={commentPanel.openComment}
              diff={diff}
              assumptions={assumptions}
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
              onQuestion={
                aiConfigured && onQuestion
                  ? (scene, fieldName) => {
                      transport.stop();
                      onQuestion(scene, fieldName);
                    }
                  : undefined
              }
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
                    onInteraction={transport.stop}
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
                      transport.stop();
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
        </div>
      </div>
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
          onStageComments={onStageComments}
          position={commentListPosition}
          validate={validateComments}
          onLocate={onLocateComment}
          onClose={commentPanel.closeList}
        />
      )}
    </section>
  );
};
