import {
  Button,
  toast,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
} from '@evidence/desktop-ui-kit';
import { ChevronDown, FileText, History } from 'lucide-react';
import {
  BusinessAnswerChoices,
  type TriageItem,
} from '@evidence/desktop-feature-story';
import type { BusinessQuestion } from '@evidence/model-core';
import { canonicalStepRef } from '@evidence/schema';
import { matchesCanvasFocus } from '@evidence/model-session/view';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AgentComposer,
  getGuidedProposal,
} from '@evidence/desktop-feature-agent';
import { draftRequest } from './guidedIntent';
import {
  type AgentTurnFocus,
  type InquiryFocus,
} from '@evidence/desktop-contracts/agentIpc';
import { AiModelStatusPill } from '../../components/settings/AiModelStatusPill';
import { useAgentSession } from '../../state/AgentSessionState';
import {
  CanvasConversationDock,
  canvasFocusLabel,
  focusOfSelection,
  canvasActionsFor,
} from '@evidence/desktop-feature-canvas';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorModeling } from './useEditorModeling';
import type { CanvasNavigation } from './useCanvasNavigation';
import { DraftRestore, ReviewSources } from '@evidence/desktop-ui-chat';
import {
  EditorReviewProposal,
  type ReviewSource,
} from './EditorReviewProposal';
import { reviewCharacterLimit, type EditorReview } from './useEditorReview';
import type { EditorPlayback } from './useEditorPlayback';
import { StoryConversationMenu } from './StoryConversationMenu';
import { useConversationQuestions } from './useConversationQuestions';
import {
  storyQuestionDraftScope,
  useStoryConversation,
} from './useStoryConversation';
import type { GlossaryQuestions } from './useGlossaryQuestion';

const canvasFocus = { kind: 'canvas' } as const;
const modelingModeLabels = {
  automatic: '自动建模',
  rapid: '快速起草',
  guided: '引导式建模',
} as const;
const modelingModes = ['automatic', 'rapid', 'guided'] as const;
export const EditorAiComposer = ({
  focused,
  setFocused,
  state,
  surfaces,
  modeling,
  review,
  triage,
  inbox,
  receiptStatus,
  onOpenReview,
  locateReviewSource,
  navigation,
  playback,
  initialPrompt,
  hasContract,
  startAiDraft = true,
  glossaryQuestion,
  discussion,
}: {
  focused: boolean;
  setFocused: (focused: boolean) => void;
  state: EditorSessionState;
  surfaces: EditorSurfaces;
  modeling: EditorModeling;
  review: EditorReview;
  triage?: readonly TriageItem[];
  inbox: readonly TriageItem[];
  receiptStatus: { save: string; check: string };
  onOpenReview: (item: TriageItem) => boolean;
  locateReviewSource: (source: ReviewSource) => void;
  navigation: CanvasNavigation;
  playback: EditorPlayback;
  initialPrompt?: string;
  hasContract: boolean;
  startAiDraft?: boolean;
  glossaryQuestion?: GlossaryQuestions;
  discussion?: {
    active?: BusinessQuestion;
    recommended?: BusinessQuestion;
    answerDraft?: { text: string };
    blocked: boolean;
    isReplyCurrent: (item: BusinessQuestion) => boolean;
    onStart: (item: BusinessQuestion, answerId?: string) => void;
    onLater: (item: BusinessQuestion) => void;
    onAnswer: (item: BusinessQuestion) => void;
    onDismiss: () => void;
  };
}) => {
  const dockRef = useRef<HTMLElement>(null);
  const contextId = useId();
  const discussionQuestionId = useId();
  const [readOnlyScopes, setReadOnlyScopes] = useState(new Set<string>());
  const setReadOnly = (scope: string, enabled: boolean) =>
    setReadOnlyScopes((prev) => {
      if (prev.has(scope) === enabled) return prev;
      const next = new Set(prev);
      if (enabled) next.add(scope);
      else next.delete(scope);
      return next;
    });
  const { focusInquiry } = navigation;
  const { canvasLens } = surfaces;
  const {
    ai,
    agent,
    checkpoints,
    changedTargetsByMessageId,
    dock,
    threadOpen,
    modelActionsBlocked,
    dispatchIntent,
    retryLastTurn,
    openCanvasAi,
    closeCanvasAi,
    dismissedWhatIfFocus,
    dismissWhatIfFocus,
  } = modeling;
  const { activeWhatIfFocus } = playback.story;
  const { sessionState, reconnecting, reconnectSession } = useAgentSession(
    state.rootPath,
    agent.running,
  );
  const glossary = glossaryQuestion?.active;
  const reviewSubject = glossary ? undefined : review.subject;
  const discussionItem =
    !glossary && !reviewSubject ? discussion?.active : undefined;
  const discussionScope =
    discussionItem &&
    JSON.stringify([
      'business_discussion',
      discussionItem.id,
      discussionItem.fingerprint,
    ]);
  const answerDraft = discussionItem ? discussion?.answerDraft : undefined;
  const discussionDraft = useMemo(
    () =>
      answerDraft && {
        ...answerDraft,
        onPreserveEdits: () =>
          toast.info('已保留正在编辑的答复。清空输入后可重新点选。'),
      },
    [answerDraft],
  );
  const glossaryUnavailable =
    glossary &&
    (ai?.status === null
      ? '正在读取 AI 模型设置。'
      : !ai?.aiConfigured
        ? '尚未配置 AI 模型。词典草稿已保留。'
        : !glossaryQuestion?.isValid(glossary)
          ? '模型版本已变化，请从词典重新打开此提问。草稿已保留。'
          : undefined);
  const draftFocus = modeling.composerDraft?.focus;
  const storyCommentDraft =
    !reviewSubject &&
    modeling.composerDraft?.storyCommentBatchId &&
    draftFocus?.kind === 'canvas' &&
    draftFocus.storyReviewFocus?.flowId === surfaces.selectedFlowId
      ? modeling.composerDraft
      : undefined;
  const variationDraft =
    draftFocus?.kind === 'canvas' &&
    draftFocus.reviewRequest?.kind === 'variation' &&
    state.selection.kind === 'none'
      ? draftFocus
      : undefined;
  const whatIfDraft =
    draftFocus?.kind === 'what_if' &&
    activeWhatIfFocus &&
    draftFocus.flowId === activeWhatIfFocus.flowId &&
    draftFocus.storyId === activeWhatIfFocus.storyId &&
    draftFocus.stepId === activeWhatIfFocus.stepId &&
    draftFocus.stepRef === activeWhatIfFocus.stepRef &&
    draftFocus.triggerKind === activeWhatIfFocus.triggerKind &&
    draftFocus.targetedRuleId === activeWhatIfFocus.targetedRuleId
      ? modeling.composerDraft
      : undefined;
  const composerDraft = modeling.composerDraft?.storyCommentBatchId
    ? storyCommentDraft
    : draftFocus?.kind === 'what_if'
      ? whatIfDraft
      : draftFocus && matchesCanvasFocus(draftFocus, state.selection)
        ? modeling.composerDraft
        : undefined;
  const whatIfFocus =
    !storyCommentDraft &&
    state.selection.kind === 'none' &&
    activeWhatIfFocus !== dismissedWhatIfFocus
      ? activeWhatIfFocus
      : null;
  const flow = state.flows.find(
    ({ flowId }) => flowId === surfaces.selectedFlowId,
  );
  const step =
    flow?.source === 'authored'
      ? flow.steps.find(({ sequence }) => sequence === surfaces.activeFlowStep)
      : undefined;
  const receiptId = step?.entityId;
  const discussionFocus = useMemo(() => {
    if (!discussionItem) return;
    const activeStoryStep = playback.localFlows
      .find(({ flowId }) => flowId === surfaces.selectedFlowId)
      ?.steps.find(({ sequence }) => sequence === surfaces.activeFlowStep);
    const activeAuthorRef =
      activeStoryStep &&
      canonicalStepRef(activeStoryStep.storyId, activeStoryStep.stepId);
    const stepRef =
      discussionItem.steps.find(
        (location) => location.stepRef === activeAuthorRef,
      )?.stepRef ?? discussionItem.steps[0]?.stepRef;
    return {
      kind: 'entities' as const,
      guidedModeling: 'write' as const,
      nodeIds: [discussionItem.entityId, ...discussionItem.relatedEntityIds],
      businessQuestion: {
        id: discussionItem.id,
        fingerprint: discussionItem.fingerprint,
        stepRef,
      },
    };
  }, [
    discussionItem,
    playback.localFlows,
    surfaces.selectedFlowId,
    surfaces.activeFlowStep,
  ]);
  // Merely inspecting another graph node must not retarget an unfinished message.
  const [pin, setPin] = useState<{
    selection: EditorSessionState['selection'];
    flowId: typeof surfaces.selectedFlowId;
    step: typeof surfaces.activeFlowStep;
  }>();
  const canPin =
    !glossary &&
    !reviewSubject &&
    !discussionItem &&
    !composerDraft &&
    !whatIfFocus &&
    !variationDraft;
  const pinned =
    canPin &&
    pin?.flowId === surfaces.selectedFlowId &&
    pin?.step === surfaces.activeFlowStep
      ? pin
      : undefined;
  const selection = pinned?.selection ?? state.selection;
  const trackDraft = useCallback(
    (editing: boolean) => {
      if (!editing || !canPin) {
        setPin(undefined);
        return;
      }
      if (!pinned)
        setPin({
          selection,
          flowId: surfaces.selectedFlowId,
          step: surfaces.activeFlowStep,
        });
    },
    [
      canPin,
      pinned,
      selection,
      surfaces.selectedFlowId,
      surfaces.activeFlowStep,
    ],
  );
  const selected = focusOfSelection(state.selection);
  const offerReference =
    pinned && selected && !matchesCanvasFocus(selected, selection);
  const explicitFocus = useMemo(
    () =>
      glossary?.focus ??
      discussionFocus ??
      whatIfFocus ??
      variationDraft ??
      (composerDraft?.intent
        ? composerDraft.focus
        : focusOfSelection(selection)),
    [
      selection,
      glossary,
      discussionFocus,
      variationDraft,
      whatIfFocus,
      composerDraft,
    ],
  );
  const activeFocus = useMemo(
    () =>
      explicitFocus ??
      (receiptId
        ? { kind: 'entities' as const, nodeIds: [receiptId] }
        : canvasFocus),
    [explicitFocus, receiptId],
  );
  const actions = useMemo(
    () =>
      glossary
        ? []
        : canvasActionsFor(
            state.graph,
            explicitFocus ?? canvasFocus,
            canvasLens === 'engineering',
            playback.story.projection,
            playback.story.scene,
          ).map((suggestion) =>
            explicitFocus || !receiptId || suggestion.focus
              ? suggestion
              : { ...suggestion, focus: canvasFocus },
          ),
    [
      glossary,
      state.graph,
      explicitFocus,
      receiptId,
      canvasLens,
      playback.story.projection,
      playback.story.scene,
    ],
  );
  const label = reviewSubject
    ? `${reviewSubject.label}${reviewSubject.sequence ? ` · 第 ${reviewSubject.sequence} 步` : ''}`
    : glossary
      ? glossary.sources.map(({ label }) => label).join(' / ')
      : discussionItem
        ? discussionItem.title
        : storyCommentDraft
          ? '故事修改意见草稿'
          : variationDraft && activeFocus === variationDraft
            ? '双例对照草稿'
            : canvasFocusLabel(state.graph, activeFocus);
  const reviewBlocked =
    !!reviewSubject &&
    (state.persistence.kind === 'conflict' || !!state.reloadError);
  const storyConversation = useStoryConversation({
    state,
    surfaces,
    modeling,
    playback,
    review,
    triage,
    otherLabel: label,
    setReadOnly,
    ordinary:
      !glossary &&
      !discussionItem &&
      (!explicitFocus ||
        (!composerDraft?.intent &&
          explicitFocus.kind === 'entities' &&
          explicitFocus.nodeIds.length === 1 &&
          explicitFocus.nodeIds[0] === receiptId)),
  });
  const storyQuestion =
    glossary || discussionItem ? undefined : storyConversation.question;
  const canvasDraftScope = useMemo(() => {
    if (selection.kind === 'entities')
      return JSON.stringify([
        'canvas',
        'entities',
        selection.nodeIds.toSorted(),
      ]);
    if (selection.kind === 'relationship')
      return JSON.stringify(['canvas', 'relationship', selection.edgeId]);
    return undefined;
  }, [selection]);
  const conversationDraftScope =
    discussionScope ?? storyConversation.currentScope ?? canvasDraftScope;
  const scope =
    review.scope ?? discussionScope ?? storyConversation.currentScope;
  const toolDraft = !!(
    discussionItem ||
    composerDraft?.intent ||
    variationDraft ||
    whatIfFocus
  );
  const canChooseMode = !glossary && !reviewSubject && !toolDraft;
  const guided =
    canChooseMode && !storyCommentDraft && modeling.mode === 'guided';
  const modeScope = conversationDraftScope ?? 'canvas';
  const readOnlyMode =
    !guided && canChooseMode && readOnlyScopes.has(modeScope);
  const readOnlyStory = readOnlyMode && !!storyQuestion;
  const blocked =
    modelActionsBlocked ||
    reviewBlocked ||
    state.persistence.kind === 'conflict' ||
    !!state.reloadError;
  const revision = state.persistenceRevision;
  const current = () =>
    !blocked && state.session.revision() === revision && !agent.running;
  const suggestedDiscussion =
    !glossary && !reviewSubject && !toolDraft && !readOnlyMode && !storyQuestion
      ? discussion?.recommended
      : undefined;
  const visibleDiscussion = discussionItem ?? suggestedDiscussion;
  const { questions, resolve, previousStoryTurnId } = useConversationQuestions({
    agent,
    conversation: storyConversation,
    review,
    scope,
    revision,
    enabled:
      !glossary &&
      !suggestedDiscussion &&
      !guided &&
      current() &&
      threadOpen &&
      (review.subject
        ? review.aiAvailable
        : !toolDraft && ai?.aiConfigured !== false),
    engineering: canvasLens === 'engineering',
    contract: hasContract,
  });
  const storyFocus = storyQuestion
    ? {
        kind: 'canvas' as const,
        readOnly: true as const,
        storyQuestion,
        ...(previousStoryTurnId && { previousStoryTurnId }),
      }
    : undefined;
  const selecting = useRef(false);
  const [declined, setDeclined] = useState<string>();
  const pendingProposal =
    discussionItem || (canChooseMode && !readOnlyMode && !storyCommentDraft)
      ? getGuidedProposal(agent, revision, conversationDraftScope)
      : undefined;
  const proposal =
    pendingProposal?.messageId !== declined ? pendingProposal : undefined;
  const latest = checkpoints.canRevert ? checkpoints.latest : undefined;
  const receiptSource = useMemo(() => {
    if (!latest) return;
    const ids = new Set(latest.changes.affectedIds);
    const stories = new Set([
      ...latest.changes.addedStoryIds,
      ...latest.changes.modifiedStoryIds,
    ]);
    let fallback;
    for (const flow of state.flows) {
      for (const step of flow.steps) {
        if (!step.entityId) continue;
        if (ids.has(step.entityId))
          return { flowId: flow.flowId, stepKey: step.ref };
        if (!fallback && stories.has(step.storyId))
          fallback = { flowId: flow.flowId, stepKey: step.ref };
      }
    }
    return fallback;
  }, [latest, state.flows]);
  const reviewItem =
    latest &&
    (inbox.find((item) =>
      item.kind === 'assumption'
        ? latest.changes.assumptionDelta.some(({ id }) => id === item.id)
        : !latest.beforeDocument.disputes?.some(({ id }) => id === item.id),
    ) ??
      inbox.find((item) => item.flowId === receiptSource?.flowId) ??
      inbox[0]);
  const confirmProposal = async (prompt: string) => {
    if (!proposal || !current() || selecting.current) return false;
    selecting.current = true;
    try {
      return await modeling.submitGuided(
        { focus: activeFocus, prompt },
        'write',
        conversationDraftScope,
      );
    } finally {
      selecting.current = false;
    }
  };
  const onQuestion = (id: string) => {
    const item = resolve(id);
    if (!item || !scope || selecting.current || !current()) return;
    if (review.subject) return { scope, text: item.question };
    if (!storyFocus || toolDraft || guided || !storyConversation.resolved)
      return;
    setReadOnly(scope, true);
    return { scope: storyQuestionDraftScope(scope), text: item.question };
  };
  const glossaryTurns = useMemo(() => {
    return new Map(
      agent.messages.flatMap((message) =>
        message.role === 'assistant' &&
        message.id &&
        typeof message.metadata?.custom?.readOnlyContextId === 'string'
          ? [[message.id, message] as const]
          : [],
      ),
    );
  }, [agent.messages]);
  const focusForMessage = useCallback(
    (messageId: string): InquiryFocus | undefined => {
      if (glossaryTurns.has(messageId)) return;
      const targets = changedTargetsByMessageId.get(messageId);
      if (!targets) return;
      const nodeIds = targets.nodeIds.filter((id) => state.graph.getEntity(id));
      if (nodeIds.length > 0) return { kind: 'entities', nodeIds };
      const edgeId = targets.edgeIds.find((id) =>
        state.graph.getRelationship(id),
      );
      return edgeId ? { kind: 'relationship', edgeId } : undefined;
    },
    [changedTargetsByMessageId, glossaryTurns, state.graph],
  );
  const canLocate = useCallback(
    (id: string) => focusForMessage(id) !== undefined,
    [focusForMessage],
  );
  const locate = useCallback(
    (id: string) => {
      const focus = focusForMessage(id);
      if (focus) focusInquiry(focus);
    },
    [focusForMessage, focusInquiry],
  );
  const resolveLabel = useCallback(
    (focus: AgentTurnFocus) => {
      if (focus.kind === 'canvas' && focus.storyQuestion) {
        const { flowId, origin } = focus.storyQuestion;
        const flow = playback.localFlows.find(
          (entry) => entry.flowId === flowId,
        );
        const step = flow?.steps.find(
          ({ sequence, storyId, stepId }) =>
            sequence === origin.sequence &&
            storyId === origin.storyId &&
            stepId === origin.stepId,
        );
        return [
          flow?.flowTitle,
          '第 ' + origin.sequence + ' 步',
          step?.entityLabel,
        ]
          .filter(Boolean)
          .join(' · ');
      }
      const discussion = focus.kind === 'canvas' && focus.reviewDiscussion;
      if (!discussion) return canvasFocusLabel(state.graph, focus);
      const { target, sequence } = discussion;
      const label =
        target.kind === 'assumption'
          ? state.document.assumptions?.find(({ id }) => id === target.id)
              ?.summary
          : target.kind === 'dispute'
            ? state.document.disputes?.find(({ id }) => id === target.id)?.title
            : '业务步骤';
      return `${label ?? '业务审阅'}${sequence ? ` · 第 ${sequence} 步` : ''}`;
    },
    [state.document, state.graph, playback.localFlows],
  );
  const resolveModelingLabel = useCallback(
    (kind: 'story' | 'object', ref: string) =>
      kind === 'story'
        ? state.flows.find((flow) => flow.flowId === ref)?.flowTitle
        : state.graph.getEntity(ref)?.label,
    [state.flows, state.graph],
  );
  const { previewInquiry } = navigation;
  useLayoutEffect(() => {
    if (!threadOpen) return;
    return () => previewInquiry(null);
  }, [threadOpen, previewInquiry, revision]);
  const previewHandlers = useCallback(
    (focus: InquiryFocus) => {
      const show = () => previewInquiry(focus);
      const hide = () => previewInquiry(null);
      return {
        onMouseEnter: show,
        onMouseLeave: hide,
        onFocus: show,
        onBlur: hide,
      };
    },
    [previewInquiry],
  );
  const selectFocus = useCallback(
    (focus: AgentTurnFocus) => {
      if (focus.kind === 'what_if')
        focusInquiry({ kind: 'entities', nodeIds: [focus.entityId] });
      else if (focus.kind !== 'canvas') focusInquiry(focus);
    },
    [focusInquiry],
  );
  return (
    <AgentComposer
      agent={agent}
      receipt={
        latest && {
          ...receiptStatus,
          pending: inbox.length,
          review: reviewItem && {
            label: reviewItem.title,
            open: () => {
              if (current() && onOpenReview(reviewItem)) closeCanvasAi(false);
            },
          },
          locate:
            receiptSource &&
            (() => {
              if (
                playback.locate({ ...receiptSource, source: 'receipt' }, false)
              )
                setFocused(false);
              else toast.info('凭证已变化，请从故事导航重新选择。');
            }),
        }
      }
      modelingContext={
        glossary
          ? undefined
          : {
              revision: state.persistenceRevision,
              resolveLabel: resolveModelingLabel,
              onLocate: ({ flowId, stepKey }) => {
                if (
                  !playback.locate(
                    { flowId, stepKey, source: 'receipt' },
                    stepKey === undefined,
                  )
                ) {
                  toast.info('故事或步骤已变化，请从故事导航重新选择。');
                  return;
                }
                setFocused(false);
              },
              onReview: ({ kind, id }) => {
                const item = inbox.find(
                  (entry) => entry.kind === kind && entry.id === id,
                );
                if (!item || !onOpenReview(item)) {
                  toast.info(
                    '未找到可审阅的步骤，请核对当前模型的待确认收件箱。',
                  );
                  return;
                }
                closeCanvasAi(false);
              },
            }
      }
      activeFocus={reviewSubject ? canvasFocus : activeFocus}
      readOnlyQuestion={
        glossary && {
          focus: glossary.focus,
          enabled: !glossaryUnavailable && !blocked,
          send: async (prompt) => {
            if (
              activeFocus !== glossary.focus ||
              reviewSubject ||
              !current() ||
              glossaryUnavailable ||
              ai?.status === null ||
              !glossaryQuestion?.beginSend(glossary)
            )
              return false;
            const result = await agent.submit(
              prompt,
              glossary.focus,
              glossary.prefix,
              {
                composerScope: glossary.scope,
                revision: glossary.revision,
                readOnlyContextId: glossary.id,
              },
            );
            return result.success && !result.cancelled;
          },
        }
      }
      label={label}
      emptyModel={!state.document.entities.length}
      readOnlyMode={readOnlyMode}
      readOnlyStoryScope={readOnlyStory ? scope : undefined}
      guided={
        guided || proposal
          ? {
              proposal,
              onConfirm: (prompt) => void confirmProposal(prompt),
              onDecline: setDeclined,
            }
          : undefined
      }
      mode={
        canChooseMode && !guided
          ? {
              setReadOnly: (enabled) => setReadOnly(modeScope, enabled),
              writeDraftScope: conversationDraftScope,
              label:
                modeling.mode === 'automatic'
                  ? '自动'
                  : modelingModeLabels[modeling.mode],
              unavailable:
                readOnlyStory && !storyConversation.resolved
                  ? '本步凭证尚未就绪，草稿已保留。'
                  : undefined,
            }
          : undefined
      }
      sendLabel={
        reviewSubject
          ? '发送审阅问题'
          : discussionItem
            ? '发送讨论回复'
            : guided
              ? '发送引导消息'
              : glossary || readOnlyMode || composerDraft?.intent?.readOnly
                ? '发送问题'
                : whatIfFocus
                  ? '发送推演请求'
                  : '发送建模请求'
      }
      suggestions={questions}
      onQuestion={glossary || discussionItem ? undefined : onQuestion}
      renderModeling={(hasDraft, prefill) =>
        !review.subject &&
        !discussionItem &&
        !readOnlyMode &&
        !composerDraft?.intent &&
        !variationDraft &&
        (canChooseMode || actions.length > 0) && (
          <DropdownMenu key={scope ?? label} modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={blocked || ai?.aiConfigured === false}
              >
                建模操作
                <ChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent aria-label="建模操作" align="start">
              {hasDraft && (
                <DropdownMenuLabel>保留当前草稿并执行</DropdownMenuLabel>
              )}
              <DropdownMenuGroup>
                {actions.map((action) => (
                  <DropdownMenuItem
                    key={action.title}
                    onSelect={() => {
                      if (!current() || selecting.current) return;
                      selecting.current = true;
                      void dispatchIntent({
                        ...action,
                        focus: action.focus ?? activeFocus,
                      }).finally(() => {
                        selecting.current = false;
                      });
                    }}
                  >
                    {action.title}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
              {canChooseMode && !storyCommentDraft && (
                <DropdownMenuGroup>
                  <DropdownMenuLabel>
                    {modelingModeLabels[modeling.mode]}
                  </DropdownMenuLabel>
                  {modeling.mode !== 'rapid' && (
                    <DropdownMenuItem
                      disabled={hasDraft}
                      onSelect={() => prefill(draftRequest)}
                    >
                      让 AI 起草…
                    </DropdownMenuItem>
                  )}
                  {modelingModes.map((value) =>
                    value === modeling.mode ? null : (
                      <DropdownMenuItem
                        key={value}
                        onSelect={() => {
                          setReadOnly(modeScope, false);
                          modeling.setMode(value);
                        }}
                      >
                        {`切换到${modelingModeLabels[value]}`}
                      </DropdownMenuItem>
                    ),
                  )}
                </DropdownMenuGroup>
              )}
              {hasDraft && <DropdownMenuItem>取消</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        )
      }
      dispatchIntent={(intent) => {
        if (glossary) return Promise.resolve(false);
        if (discussionItem && discussionFocus) {
          if (
            !current() ||
            !intent.prompt?.trim() ||
            discussion?.blocked ||
            !discussion?.isReplyCurrent(discussionItem)
          )
            return Promise.resolve(false);
          return dispatchIntent(
            { ...intent, focus: discussionFocus, sketch: false },
            '',
            discussionScope,
            { revision },
          );
        }
        if (
          canChooseMode &&
          !readOnlyMode &&
          !storyCommentDraft &&
          intent.prompt
        ) {
          if (!current()) return Promise.resolve(false);
          if (intent.prompt.trim() === draftRequest) {
            toast.info('请补充要起草的业务范围。');
            return Promise.resolve(false);
          }
          return modeling.submitModelingIntent(intent, conversationDraftScope);
        }
        const draft =
          composerDraft?.intent && activeFocus === composerDraft.focus
            ? composerDraft
            : undefined;
        if (readOnlyMode) {
          if (
            !current() ||
            (readOnlyStory && !storyConversation.resolved) ||
            intent.focus.kind === 'what_if'
          )
            return Promise.resolve(false);
          return dispatchIntent(
            {
              prompt: intent.prompt,
              sketch: false,
              focus: storyFocus ?? intent.focus,
              readOnly: true,
            },
            '',
            readOnlyStory
              ? conversationDraftScope
              : storyQuestionDraftScope(modeScope),
            { revision },
          );
        }
        if (!draft || review.subject)
          return dispatchIntent(intent, '', conversationDraftScope);
        if (draft.storyCommentBatchId && intent.prompt?.trim() !== draft.text) {
          const focus =
            focusOfSelection(state.selection) ??
            (receiptId
              ? { kind: 'entities' as const, nodeIds: [receiptId] }
              : canvasFocus);
          return dispatchIntent(
            { ...intent, focus },
            '',
            conversationDraftScope,
          ).then((sent) => {
            if (sent) modeling.dismissComposerDraft(draft);
            return sent;
          });
        }
        if (draft.storyCommentBatchId)
          return modeling
            .submitStoryComments(draft.storyCommentBatchId, {
              ...intent,
              focus: draft.focus,
            })
            .then((result) => {
              if (result === 'stale')
                toast.info('故事或修改意见已更新，请重新核对后生成草稿。');
              return result === 'committed';
            });
        if (draft.revision !== state.session.revision()) {
          modeling.dismissComposerDraft(draft);
          toast.info('模型已更新，请重新检查后准备修复草稿。');
          return Promise.resolve(false);
        }
        return dispatchIntent({ ...intent, ...draft.intent }, '', draft.scope, {
          revision: draft.revision,
        }).then((sent) => {
          if (sent) modeling.completeComposerDraft(draft);
          return sent;
        });
      }}
      retryLastTurn={retryLastTurn}
      error={dock.error}
      modelActionsBlocked={
        modelActionsBlocked ||
        reviewBlocked ||
        (!!discussionItem && !!discussion?.blocked) ||
        ((!!storyCommentDraft || !!discussionItem || guided) && blocked)
      }
      commandBarRef={surfaces.commandBarRef}
      threadOpen={threadOpen}
      openCanvasAi={openCanvasAi}
      onEditingChange={trackDraft}
      referenceAction={
        offerReference && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title={`切换到${canvasFocusLabel(state.graph, selected)}的草稿，保留当前草稿`}
            onClick={() => setPin(undefined)}
          >
            切换到所选
          </Button>
        )
      }
      expandConversation={modeling.expandConversation}
      focusComposer={modeling.focusComposer}
      onDismissFocus={
        reviewSubject
          ? () => review.exit(true)
          : glossary
            ? glossaryQuestion?.dismiss
            : discussionItem
              ? discussion?.onDismiss
              : whatIfFocus
                ? () => dismissWhatIfFocus(whatIfFocus)
                : variationDraft
                  ? modeling.dismissComposerDraft
                  : composerDraft?.intent
                    ? modeling.dismissComposerDraft
                    : selection.kind !== 'none'
                      ? () => {
                          setPin(undefined);
                          state.session.clearSelection();
                        }
                      : undefined
      }
      checkpoints={checkpoints}
      onOpenStory={surfaces.enterStoryReview}
      initialPrompt={initialPrompt}
      composerDraft={
        glossary
          ? glossary.draft
          : discussionItem
            ? discussionDraft
            : review.subject ||
                composerDraft?.prefillSent ||
                (whatIfDraft && !whatIfFocus) ||
                (variationDraft && activeFocus !== variationDraft)
              ? undefined
              : composerDraft
      }
      transientDraftScope={modeling.composerDraft?.scope}
      draftScope={
        glossary?.scope ??
        discussionScope ??
        composerDraft?.scope ??
        (whatIfFocus
          ? JSON.stringify([
              'what_if',
              whatIfFocus.flowId,
              whatIfFocus.storyId,
              whatIfFocus.stepId,
              whatIfFocus.stepRef,
              whatIfFocus.triggerKind,
              whatIfFocus.targetedRuleId,
            ])
          : variationDraft
            ? JSON.stringify(variationDraft.reviewRequest)
            : readOnlyMode
              ? storyQuestionDraftScope(modeScope)
              : conversationDraftScope)
      }
      reviewDraft={glossary ? undefined : review.restoreDraft}
      reviewScope={glossary ? undefined : review.scope}
      reviewCharacterLimit={reviewCharacterLimit}
      sendReview={reviewSubject ? review.send : undefined}
      onReviewDraftEdit={reviewSubject ? review.editDraft : undefined}
      renderAssistantMessageFooter={(messageId) => {
        const message = glossaryTurns.get(messageId);
        if (message) {
          const content = message.content;
          const text =
            message.status?.type !== 'complete'
              ? ''
              : typeof content === 'string'
                ? content
                : (content ?? [])
                    .flatMap((part) =>
                      part.type === 'text' ? [part.text] : [],
                    )
                    .join('');
          const answer = glossaryQuestion?.answer(
            message.metadata?.custom?.readOnlyContextId,
            text,
          );
          if (!answer) return null;
          return (
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              <p>
                AI 解读 · 模型版本 {answer.revision}
                {answer.stale ? ' · 已过期' : ''}
              </p>
              {!answer.stale &&
                message.status?.type === 'complete' &&
                !answer.sources.length && <p>回答未提供可核实的词条引用。</p>}
              <ReviewSources count={answer.sources.length}>
                {answer.sources.map((source) => (
                  <li key={source.number}>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={source.open}
                    >
                      <FileText aria-hidden /> 〔{source.number}〕{' '}
                      {source.label}
                    </Button>
                  </li>
                ))}
              </ReviewSources>
            </div>
          );
        }
        if (glossary) return null;
        const receipt = review.receipts.get(messageId);
        const source = storyConversation.answerSource(messageId);
        if (source) {
          const go = (destination: 'receipt' | 'contract' | 'delivery') => {
            if (!storyConversation.answerSource(messageId)) return;
            if (
              !playback.locate({
                flowId: source.flowId,
                stepKey: source.stepKey,
                source: source.source,
                engineering: destination === 'contract',
                fieldName:
                  destination === 'receipt' ? source.fieldName : undefined,
              })
            )
              return;
            setFocused(false);
            previewInquiry(null);

            if (destination === 'delivery') {
              closeCanvasAi(false);
              surfaces.showDelivery();
            }
          };
          return (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="outline"
                title={source.label}
                className="min-w-0 max-w-full"
                {...previewHandlers({
                  kind: 'entities',
                  nodeIds: [source.entityId],
                })}
                onClick={() => go('receipt')}
              >
                <FileText aria-hidden />{' '}
                <span className="truncate">{source.label}</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => go('contract')}
              >
                查看契约
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => go('delivery')}
              >
                交付检查
              </Button>
            </div>
          );
        }
        return (
          receipt && (
            <EditorReviewProposal
              receipt={receipt}
              onApprove={review.approve}
              onDeny={review.deny}
              blocked={
                modelActionsBlocked ||
                reviewBlocked ||
                (!!receipt.proposal.preview && !review.aiAvailable)
              }
              revision={state.persistenceRevision}
              onLocate={locateReviewSource}
            />
          )
        );
      }}
      startAiDraft={startAiDraft}
      ready={ai?.status !== null}
      startImportedSketch={modeling.startImportedSketch}
      engineeringLens={canvasLens === 'engineering'}
      canLocateMessage={glossary ? undefined : canLocate}
      onLocateMessage={glossary ? undefined : locate}
      resolveFocusLabel={resolveLabel}
      onSelectFocus={glossary ? undefined : selectFocus}
      previewHandlers={glossary ? undefined : previewHandlers}
      aiConfigured={reviewSubject ? review.aiAvailable : ai?.aiConfigured}
      onConfigureAi={ai?.openSettings}
      discussion={
        <>
          {discussion && visibleDiscussion && (
            <div className="flex w-full min-w-0 flex-col gap-2 py-2 text-sm">
              <p id={discussionQuestionId} className="wrap-anywhere">
                {visibleDiscussion.question}
              </p>
              <BusinessAnswerChoices
                item={visibleDiscussion}
                questionId={discussionQuestionId}
                blocked={blocked || discussion.blocked}
                onChoose={discussion.onStart}
              />
              {discussionItem && discussionDraft && (
                <p className="text-muted-foreground">
                  可补充具体约定，再发送讨论回复。
                </p>
              )}
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="touch-target"
                  disabled={blocked || discussion.blocked}
                  onClick={() => {
                    if (discussionItem) {
                      discussion.onAnswer(discussionItem);
                      modeling.focusComposer();
                    } else discussion.onStart(visibleDiscussion);
                  }}
                >
                  {discussionItem ? '标为已回答' : '自己回答'}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="touch-target"
                  onClick={() => {
                    discussion.onLater(visibleDiscussion);
                    modeling.focusComposer();
                  }}
                >
                  稍后讨论
                </Button>
              </div>
            </div>
          )}
          {glossary && (
            <p role="status" className="w-full text-xs text-muted-foreground">
              {glossaryUnavailable ??
                '词典只读提问。修改业务定义时，请使用字段审阅或建模操作。'}
            </p>
          )}
          {reviewSubject && (
            <div className="w-full min-w-0 space-y-1 wrap-anywhere text-xs">
              {!storyConversation.context && (
                <p className="font-medium">{label}</p>
              )}
              <p className="text-muted-foreground">
                关闭工作区会丢弃本次讨论的原话和未发草稿。
              </p>
              {review.questionText && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={review.recordQuestion}
                >
                  记录为待核实问题
                </Button>
              )}
              {review.notice && <p role="status">{review.notice}</p>}
              {review.recentInput && (
                <DraftRestore
                  draft={review.recentInput}
                  onRestore={() => review.restore(review.recentInput!)}
                  onDiscard={review.discardRecentInput}
                />
              )}
            </div>
          )}
        </>
      }
      settings={
        <>
          {ai && <AiModelStatusPill size="xs" />}
          {ai?.aiConfigured && sessionState?.phase === 'error' && (
            <div className="flex w-full flex-wrap items-center gap-2 text-xs">
              <p role="alert">{sessionState.error ?? '无法启动 Pi 会话。'}</p>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={agent.running || reconnecting}
                onClick={() => void reconnectSession()}
              >
                重新连接 Pi 会话
              </Button>
            </div>
          )}
          {ai?.aiConfigured &&
            (sessionState?.phase === 'warming' || reconnecting) && (
              <p className="text-xs text-muted-foreground">正在连接 Pi…</p>
            )}
        </>
      }
      renderDock={(
        id,
        content,
        { drafts, clearDrafts, modeling: commands, activity },
      ) => (
        <CanvasConversationDock
          inline
          ref={dockRef}
          id={id}
          session={{
            hasMessages: agent.messages.length > 0,
            hasDrafts: [...drafts.values()].some(({ text }) => !!text.trim()),
            onClose: closeCanvasAi,
            onClear: () => {
              clearDrafts();
              storyConversation.clear();
              glossaryQuestion?.clear();
              discussion?.onDismiss();
              setReadOnlyScopes(new Set());
              modeling.dismissComposerDraft();
              review.clear();
              agent.reset();
            },
            content,
          }}
          focusLabel={
            !glossary && storyConversation.context ? undefined : label
          }
          headerActions={
            !glossary && (
              <StoryConversationMenu
                label="最近对话"
                trigger={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    title="最近对话"
                    aria-label="最近对话"
                  >
                    <History aria-hidden />
                  </Button>
                }
                rows={storyConversation.recent(drafts)}
                currentScope={
                  readOnlyStory && scope
                    ? storyQuestionDraftScope(scope)
                    : storyConversation.currentScope
                }
                onSelect={storyConversation.selectRecent}
              />
            )
          }
          context={
            !glossary &&
            !discussionItem &&
            (storyConversation.context || commands) && (
              <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-border px-2 py-1">
                {storyConversation.context && (
                  <StoryConversationMenu
                    label="选择讨论对象"
                    trigger={
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label="选择讨论对象"
                        aria-describedby={contextId}
                        title={storyConversation.context}
                        className="min-w-0 flex-[1_1_10rem] justify-between"
                      >
                        <span id={contextId} className="min-w-0 truncate">
                          {storyConversation.context}
                        </span>
                        <ChevronDown aria-hidden className="shrink-0" />
                      </Button>
                    }
                    rows={storyConversation.choices}
                    status={storyConversation.fieldNotice}
                    currentScope={storyConversation.currentScope}
                    onSelect={storyConversation.selectChoice}
                  />
                )}
                {commands}
              </div>
            )
          }
          whatIf={!reviewSubject && activeFocus.kind === 'what_if'}
          busy={agent.running}
          activity={activity}
          focused={focused}
          onToggleFocus={() => setFocused(!focused)}
        />
      )}
    />
  );
};
