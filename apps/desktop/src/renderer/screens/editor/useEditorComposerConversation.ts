import { toast } from '@evidence/desktop-ui-kit';
import { getGuidedProposal } from '@evidence/desktop-feature-agent';
import type { CanvasAiIntent } from '@evidence/desktop-contracts/canvas';
import type { BusinessQuestion } from '@evidence/model-core';
import { useMemo, useRef, useState } from 'react';
import { submitEditorComposerIntent } from './editorComposerSubmission';
import type {
  EditorComposerDraftFocus,
  ComposerModelingAction,
} from './useEditorComposerFocus';
import type { EditorSessionState } from '../../state/useEditorSession';
import { useConversationQuestions } from './useConversationQuestions';
import type { EditorModeling } from './useEditorModeling';
import type { EditorReview } from './useEditorReview';
import type { GlossaryQuestions } from './useGlossaryQuestion';
import { storyQuestionDraftScope } from './useStoryConversation';

export interface EditorComposerBusinessDiscussion {
  active?: BusinessQuestion;
  recommended?: BusinessQuestion;
  answerDraft?: { text: string };
  blocked: boolean;
  isReplyCurrent: (item: BusinessQuestion) => boolean;
  onStart: (item: BusinessQuestion, answerId?: string) => void;
  onLater: (item: BusinessQuestion) => void;
  onAnswer: (item: BusinessQuestion) => void;
  onDismiss: () => void;
}

export function useEditorComposerConversation({
  modeling,
  review,
  glossaryQuestion,
  discussion,
  discussionItem,
  storyConversation,
  focus,
  modeSelection,
  revision,
  currentRevision,
  selection,
  blocked,
  engineering,
  hasContract,
}: {
  modeling: Pick<
    EditorModeling,
    | 'ai'
    | 'agent'
    | 'threadOpen'
    | 'mode'
    | 'setMode'
    | 'submitGuided'
    | 'dispatchIntent'
    | 'submitModelingIntent'
    | 'submitStoryComments'
    | 'dismissComposerDraft'
    | 'completeComposerDraft'
  >;
  review: EditorReview;
  glossaryQuestion?: GlossaryQuestions;
  discussion?: EditorComposerBusinessDiscussion;
  discussionItem?: BusinessQuestion;
  storyConversation: Parameters<
    typeof useConversationQuestions
  >[0]['conversation'];
  focus: EditorComposerDraftFocus;
  modeSelection: {
    readOnlyScopes: ReadonlySet<string>;
    setReadOnly: (scope: string, enabled: boolean) => void;
  };
  revision: number;
  currentRevision: () => number;
  selection: EditorSessionState['selection'];
  blocked: boolean;
  engineering: boolean;
  hasContract: boolean;
}) {
  const { ai, agent, dispatchIntent, threadOpen } = modeling;
  const {
    activeFocus,
    discussionFocus,
    composerDraft,
    canvasDraftScope,
    variationDraft,
    whatIfDraft,
    whatIfFocus,
    storyCommentDraft,
    receiptId,
  } = focus;
  const { readOnlyScopes, setReadOnly } = modeSelection;
  const glossary = glossaryQuestion?.active;
  const reviewSubject = glossary ? undefined : review.subject;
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
  const storyQuestion =
    glossary || discussionItem ? undefined : storyConversation.question;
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
  const current = () =>
    !blocked && currentRevision() === revision && !agent.running;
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
    engineering,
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
  const readOnlyQuestion = glossary && {
    focus: glossary.focus,
    enabled: !glossaryUnavailable && !blocked,
    send: async (prompt: string) => {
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
  };
  const submitIntent = (intent: CanvasAiIntent) => {
    if (glossary) return Promise.resolve(false);
    return submitEditorComposerIntent(intent, {
      modeling,
      current,
      revision,
      currentRevision,
      conversationDraftScope,
      selection,
      receiptId,
      draft:
        !review.subject &&
        composerDraft?.intent &&
        activeFocus === composerDraft.focus
          ? composerDraft
          : undefined,
      discussionReply: discussionItem &&
        discussionFocus && {
          focus: discussionFocus,
          scope: discussionScope,
          canReply: () =>
            !discussion?.blocked &&
            !!discussion?.isReplyCurrent(discussionItem),
        },
      modelingMode: canChooseMode && !readOnlyMode && !storyCommentDraft,
      questionMode: readOnlyMode
        ? {
            focus: storyFocus,
            scope: readOnlyStory
              ? conversationDraftScope
              : storyQuestionDraftScope(modeScope),
            ready: !readOnlyStory || storyConversation.resolved,
          }
        : undefined,
    });
  };
  const chooseModelingAction = (action: ComposerModelingAction) => {
    if (!current() || selecting.current) return;
    selecting.current = true;
    void dispatchIntent({
      ...action,
      focus: action.focus ?? activeFocus,
    }).finally(() => {
      selecting.current = false;
    });
  };
  const chooseMode = (value: EditorModeling['mode']) => {
    setReadOnly(modeScope, false);
    modeling.setMode(value);
  };
  const sendLabel = reviewSubject
    ? '发送审阅问题'
    : discussionItem
      ? '发送讨论回复'
      : guided
        ? '发送引导消息'
        : glossary || readOnlyMode || composerDraft?.intent?.readOnly
          ? '发送问题'
          : whatIfFocus
            ? '发送推演请求'
            : '发送建模请求';
  const prefill = glossary
    ? glossary.draft
    : discussionItem
      ? discussionDraft
      : review.subject ||
          composerDraft?.prefillSent ||
          (whatIfDraft && !whatIfFocus) ||
          (variationDraft && activeFocus !== variationDraft)
        ? undefined
        : composerDraft;
  const draftScope =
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
          : conversationDraftScope);
  return {
    current,
    scope,
    discussionDraft,
    glossaryUnavailable,
    readOnlyQuestion,
    conversationDraftScope,
    canChooseMode,
    guided,
    modeScope,
    readOnlyMode,
    readOnlyStory,
    visibleDiscussion,
    questions,
    proposal,
    confirmProposal,
    declineProposal: setDeclined,
    onQuestion,
    submitIntent,
    chooseModelingAction,
    chooseMode,
    sendLabel,
    prefill,
    draftScope,
  };
}

export function useEditorComposerReadOnlyScopes() {
  const [readOnlyScopes, setReadOnlyScopes] = useState(new Set<string>());
  const setReadOnly = (scope: string, enabled: boolean) =>
    setReadOnlyScopes((prev) => {
      if (prev.has(scope) === enabled) return prev;
      const next = new Set(prev);
      if (enabled) next.add(scope);
      else next.delete(scope);
      return next;
    });
  return {
    readOnlyScopes,
    setReadOnly,
    clearReadOnly: () => setReadOnlyScopes(new Set()),
  };
}
