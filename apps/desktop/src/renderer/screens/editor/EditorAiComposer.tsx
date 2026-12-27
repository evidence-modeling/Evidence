import { Button } from '@evidence/desktop-ui-kit';
import type { TriageItem } from '@evidence/desktop-feature-story';
import { AgentComposer } from '@evidence/desktop-feature-agent';
import { AiModelStatusPill } from '../../components/settings/AiModelStatusPill';
import { useAgentSession } from '../../state/AgentSessionState';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorModeling } from './useEditorModeling';
import type { CanvasNavigation } from './useCanvasNavigation';
import type { ReviewSource } from './EditorReviewProposal';
import { reviewCharacterLimit, type EditorReview } from './useEditorReview';
import type { EditorPlayback } from './useEditorPlayback';
import { useStoryConversation } from './useStoryConversation';
import type { GlossaryQuestions } from './useGlossaryQuestion';
import { useEditorComposerFocus, canvasFocus } from './useEditorComposerFocus';
import {
  useEditorComposerConversation,
  useEditorComposerReadOnlyScopes,
  type EditorComposerBusinessDiscussion,
} from './useEditorComposerConversation';
import { useEditorComposerNavigation } from './useEditorComposerNavigation';
import {
  EditorComposerDock,
  EditorComposerModelingMenu,
  modelingModeLabels,
} from './EditorComposerDock';
import { EditorComposerDiscussion } from './EditorComposerDiscussion';
import { editorComposerAnswerFooter } from './EditorComposerAnswers';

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
  discussion?: EditorComposerBusinessDiscussion;
}) => {
  const {
    ai,
    agent,
    checkpoints,
    dock,
    threadOpen,
    modelActionsBlocked,
    closeCanvasAi,
  } = modeling;
  const { sessionState, reconnecting, reconnectSession } = useAgentSession(
    state.rootPath,
    agent.running,
  );
  const glossary = glossaryQuestion?.active;
  const reviewSubject = glossary ? undefined : review.subject;
  const discussionItem =
    !glossary && !reviewSubject ? discussion?.active : undefined;
  const focus = useEditorComposerFocus({
    state,
    surfaces,
    modeling,
    story: playback.story,
    localFlows: playback.localFlows,
    glossary,
    reviewSubject,
    discussionItem,
  });
  const {
    activeFocus,
    explicitFocus,
    composerDraft,
    storyCommentDraft,
    variationDraft,
    whatIfFocus,
    receiptId,
    selection,
    label,
    actions,
    referenceLabel,
    clearPin,
  } = focus;
  const modeSelection = useEditorComposerReadOnlyScopes();
  const { setReadOnly } = modeSelection;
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
  const reviewBlocked =
    !!reviewSubject &&
    (state.persistence.kind === 'conflict' || !!state.reloadError);
  const blocked =
    modelActionsBlocked ||
    reviewBlocked ||
    state.persistence.kind === 'conflict' ||
    !!state.reloadError;
  const engineering = surfaces.canvasLens === 'engineering';
  const conversation = useEditorComposerConversation({
    modeling,
    review,
    glossaryQuestion,
    discussion,
    discussionItem,
    storyConversation,
    focus,
    modeSelection,
    revision: state.persistenceRevision,
    currentRevision: () => state.session.revision(),
    selection: state.selection,
    blocked,
    engineering,
    hasContract,
  });
  const {
    scope,
    canChooseMode,
    guided,
    readOnlyMode,
    readOnlyStory,
    modeScope,
    proposal,
  } = conversation;
  const {
    receipt,
    modelingContext,
    glossaryTurns,
    canLocate,
    locate,
    resolveLabel,
    previewHandlers,
    selectFocus,
  } = useEditorComposerNavigation({
    state,
    modeling,
    playback,
    navigation,
    inbox,
    receiptStatus,
    onOpenReview,
    setFocused,
    current: conversation.current,
    glossaryActive: !!glossary,
  });

  return (
    <AgentComposer
      agent={agent}
      receipt={receipt}
      modelingContext={modelingContext}
      activeFocus={reviewSubject ? canvasFocus : activeFocus}
      readOnlyQuestion={conversation.readOnlyQuestion}
      label={label}
      emptyModel={!state.document.entities.length}
      readOnlyMode={readOnlyMode}
      readOnlyStoryScope={readOnlyStory ? scope : undefined}
      guided={
        guided || proposal
          ? {
              proposal,
              onConfirm: (prompt) => void conversation.confirmProposal(prompt),
              onDecline: conversation.declineProposal,
            }
          : undefined
      }
      mode={
        canChooseMode && !guided
          ? {
              setReadOnly: (enabled) => setReadOnly(modeScope, enabled),
              writeDraftScope: conversation.conversationDraftScope,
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
      sendLabel={conversation.sendLabel}
      suggestions={conversation.questions}
      onQuestion={
        glossary || discussionItem ? undefined : conversation.onQuestion
      }
      renderModeling={(hasDraft, prefill) =>
        !review.subject &&
        !discussionItem &&
        !readOnlyMode &&
        !composerDraft?.intent &&
        !variationDraft &&
        (canChooseMode || actions.length > 0) && (
          <EditorComposerModelingMenu
            key={scope ?? label}
            actions={actions}
            hasDraft={hasDraft}
            prefill={prefill}
            mode={modeling.mode}
            showModes={canChooseMode && !storyCommentDraft}
            disabled={blocked || ai?.aiConfigured === false}
            onChooseAction={conversation.chooseModelingAction}
            onChooseMode={conversation.chooseMode}
          />
        )
      }
      dispatchIntent={conversation.submitIntent}
      retryLastTurn={modeling.retryLastTurn}
      error={dock.error}
      modelActionsBlocked={
        modelActionsBlocked ||
        reviewBlocked ||
        (!!discussionItem && !!discussion?.blocked) ||
        ((!!storyCommentDraft || !!discussionItem || guided) && blocked)
      }
      commandBarRef={surfaces.commandBarRef}
      threadOpen={threadOpen}
      openCanvasAi={modeling.openCanvasAi}
      onEditingChange={focus.trackDraft}
      referenceAction={
        referenceLabel !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title={`切换到${referenceLabel}的草稿，保留当前草稿`}
            onClick={clearPin}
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
                ? () => modeling.dismissWhatIfFocus(whatIfFocus)
                : variationDraft
                  ? modeling.dismissComposerDraft
                  : composerDraft?.intent
                    ? modeling.dismissComposerDraft
                    : selection.kind !== 'none'
                      ? () => {
                          clearPin();
                          state.session.clearSelection();
                        }
                      : undefined
      }
      checkpoints={checkpoints}
      onOpenStory={surfaces.enterStoryReview}
      initialPrompt={initialPrompt}
      composerDraft={conversation.prefill}
      transientDraftScope={modeling.composerDraft?.scope}
      draftScope={conversation.draftScope}
      reviewDraft={glossary ? undefined : review.restoreDraft}
      reviewScope={glossary ? undefined : review.scope}
      reviewCharacterLimit={reviewCharacterLimit}
      sendReview={reviewSubject ? review.send : undefined}
      onReviewDraftEdit={reviewSubject ? review.editDraft : undefined}
      renderAssistantMessageFooter={editorComposerAnswerFooter({
        glossaryTurns,
        glossaryActive: !!glossary,
        glossaryAnswer: glossaryQuestion?.answer,
        answerSource: storyConversation.answerSource,
        locate: playback.locate,
        setFocused,
        clearPreview: () => navigation.previewInquiry(null),
        showDelivery: () => {
          closeCanvasAi(false);
          surfaces.showDelivery();
        },
        previewHandlers,
        review,
        blocked: modelActionsBlocked || reviewBlocked,
        revision: state.persistenceRevision,
        locateReviewSource,
      })}
      startAiDraft={startAiDraft}
      ready={ai?.status !== null}
      startImportedSketch={modeling.startImportedSketch}
      engineeringLens={engineering}
      canLocateMessage={glossary ? undefined : canLocate}
      onLocateMessage={glossary ? undefined : locate}
      resolveFocusLabel={resolveLabel}
      onSelectFocus={glossary ? undefined : selectFocus}
      previewHandlers={glossary ? undefined : previewHandlers}
      aiConfigured={reviewSubject ? review.aiAvailable : ai?.aiConfigured}
      onConfigureAi={ai?.openSettings}
      discussion={
        <EditorComposerDiscussion
          discussion={discussion}
          visibleDiscussion={conversation.visibleDiscussion}
          discussionItem={discussionItem}
          hasDiscussionDraft={!!conversation.discussionDraft}
          blocked={blocked}
          focusComposer={modeling.focusComposer}
          glossaryActive={!!glossary}
          glossaryUnavailable={conversation.glossaryUnavailable}
          review={reviewSubject ? review : undefined}
          hasStoryContext={!!storyConversation.context}
          label={label}
        />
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
      renderDock={(id, content, composer) => (
        <EditorComposerDock
          id={id}
          content={content}
          composer={composer}
          storyConversation={storyConversation}
          scope={scope}
          readOnlyStory={readOnlyStory}
          hasMessages={agent.messages.length > 0}
          closeCanvasAi={closeCanvasAi}
          clearConversation={() => {
            storyConversation.clear();
            glossaryQuestion?.clear();
            discussion?.onDismiss();
            modeSelection.clearReadOnly();
            modeling.dismissComposerDraft();
            review.clear();
            agent.reset();
          }}
          label={label}
          glossaryActive={!!glossary}
          discussing={!!discussionItem}
          whatIf={!reviewSubject && activeFocus.kind === 'what_if'}
          busy={agent.running}
          focused={focused}
          onToggleFocus={() => setFocused(!focused)}
        />
      )}
    />
  );
};
