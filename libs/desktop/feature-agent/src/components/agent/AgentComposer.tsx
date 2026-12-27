import { ChevronUp, MessageSquare, Pencil, Sparkles, X } from 'lucide-react';
import {
  Button,
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from '@evidence/desktop-ui-kit';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  DraftRestore,
  ExternalThreadProvider,
  MessageNotSentError,
  ThreadComposer,
  ThreadFollowupSuggestions,
  type ThreadMessageLike,
  useAui,
} from '@evidence/desktop-ui-chat';
import {
  guidedConfirmationText,
  type GuidedProposal,
} from '../../state/guidedProposal';
import { agentReplayBlock } from '../../state/agentReplay';
import {
  requestsModelChange,
  useAgentThreadAdapter,
  type AgentThreadOptions,
} from '../../state/useAgentThreadAdapter';
import type { useTurnCheckpoints } from '../../state/useTurnCheckpoints';
import {
  EvidenceAgentThread,
  type EvidenceAgentThreadProps,
} from './EvidenceAgentThread';
import { InlinePatchCard, type InlinePatchCardProps } from './InlinePatchCard';
import {
  ModelingProgressView,
  type ModelingContext,
} from './ModelingProgressView';
import {
  projectModelingProgress,
  type ModelingProgress,
} from '../../state/modelingProgress';

/** Seed the runtime once, then start only if the original text is still in the composer. */
function ImportedSketch({
  prompt,
  ready,
  autoStart,
  suspended,
  showComposer,
  start,
  materialRejected,
}: {
  prompt: string;
  ready: boolean;
  autoStart: boolean;
  suspended: boolean;
  showComposer: () => void;
  start: (prompt: string) => Promise<boolean>;
  materialRejected: boolean;
}) {
  const aui = useAui();
  const pending = useRef(true);
  const seeded = useRef(false);
  const draftGeneration = useRef(0);
  useLayoutEffect(() => {
    draftGeneration.current++;
    if (!suspended && materialRejected) pending.current = false;
  }, [suspended, materialRejected]);
  useEffect(() => {
    if (suspended || seeded.current) return;
    seeded.current = true;
    const composer = aui.composer();
    if (!composer.getState().text) composer.setText(prompt);
    else pending.current = false;
    if (!autoStart) showComposer();
  }, [aui, prompt, autoStart, suspended, showComposer]);
  useLayoutEffect(() => {
    if (suspended || !autoStart || !ready || !pending.current) return;
    // The live-model bridge subscribes in the parent editor's mount effect.
    const timer = setTimeout(async () => {
      pending.current = false;
      const composer = aui.composer();
      if (composer.getState().text !== prompt) return;
      const generation = draftGeneration.current;
      if (
        (await start(prompt)) &&
        draftGeneration.current === generation &&
        composer.getState().text === prompt
      )
        composer.setText('');
    }, 0);
    return () => clearTimeout(timer);
  }, [aui, prompt, ready, autoStart, suspended, materialRejected, start]);
  return null;
}

type ComposerPrefill = { text: string; onPreserveEdits?: () => void };

function useComposerDraft(
  draft?: ComposerPrefill,
  preserveExisting = false,
  onApply?: (text: string) => void,
  scope?: string,
) {
  const aui = useAui();
  const applied = useRef<typeof draft>(undefined);
  const suggestedText = useRef<Map<string | undefined, string>>(undefined);
  useLayoutEffect(() => {
    if (!draft || applied.current === draft) return;
    applied.current = draft;
    const composer = aui.composer();
    const previous = composer.getState().text;
    if (draft.onPreserveEdits) {
      const seeds = (suggestedText.current ??= new Map());
      if (previous.trim() && previous !== seeds.get(scope)) {
        if (previous !== draft.text) draft.onPreserveEdits();
        return;
      }
      seeds.set(scope, draft.text);
      if (previous !== draft.text) composer.setText(draft.text);
      return;
    }
    if (
      (preserveExisting && previous.trim()) ||
      previous === draft.text ||
      previous.endsWith(`\n\n${draft.text}`)
    )
      return;
    const text = previous.trim() ? `${previous}\n\n${draft.text}` : draft.text;
    composer.setText(text);
    onApply?.(text);
  }, [aui, draft, preserveExisting, onApply, scope]);
}

export type ScopedComposerDrafts = ReadonlyMap<
  string | undefined,
  { text: string; updatedAt: number }
>;

interface AgentComposerProps
  extends AgentThreadOptions,
    Omit<
      EvidenceAgentThreadProps,
      | 'conversation'
      | 'renderQuestionAction'
      | 'compactToolGroup'
      | 'replayDisabled'
      | 'guided'
    > {
  modelingContext?: ModelingContext;
  receipt?: InlinePatchCardProps['receipt'];
  commandBarRef: RefObject<HTMLDivElement | null>;
  renderDock: (
    id: string,
    content: ReactNode,
    composer: {
      modeling: ReactNode;
      activity?: string;
      drafts: ScopedComposerDrafts;
      clearDrafts: () => void;
    },
  ) => ReactNode;
  settings?: ReactNode;
  discussion?: ReactNode;
  onEditingChange?: (editing: boolean) => void;
  referenceAction?: ReactNode;
  sendLabel?: string;
  guided?: {
    onConfirm: (prompt: string) => void;
    onDecline: (messageId: string) => void;
    proposal?: GuidedProposal;
  };
  mode?: {
    setReadOnly: (enabled: boolean) => void;
    writeDraftScope: string | undefined;
    label: string;
    unavailable?: string;
  };
  readOnlyStoryScope?: string;
  onQuestion?: (id: string) => { scope: string; text: string } | undefined;
  renderModeling?: (
    hasDraft: boolean,
    prefill: (text: string) => void,
  ) => ReactNode;
  label: string;
  emptyModel: boolean;
  threadOpen: boolean;
  openCanvasAi: () => void;
  expandConversation: () => void;
  focusComposer: () => void;
  onDismissFocus?: () => void;
  reviewScope?: string;
  reviewCharacterLimit?: number;
  reviewDraft?: { text: string };
  onReviewDraftEdit?: (text: string) => void;
  error: string | null;
  checkpoints: ReturnType<typeof useTurnCheckpoints>;
  onOpenStory: (flowId: string) => void;
  initialPrompt?: string;
  composerDraft?: ComposerPrefill;
  draftScope?: string;
  transientDraftScope?: string;
  startAiDraft?: boolean;
  ready: boolean;
  startImportedSketch: (prompt: string) => Promise<boolean>;
}

export function AgentComposer(props: AgentComposerProps) {
  const scope = props.reviewScope ?? props.draftScope;
  const currentScope = useRef(scope);
  const cleared = useRef(0);
  const transientScope = useRef(props.transientDraftScope);
  const drafts = useRef<ScopedComposerDrafts>(new Map());
  const rejectedScopes = useRef(new Set<string | undefined>());
  const [visibleDrafts, setDrafts] = useState(drafts.current);
  const [visibleRejectedScopes, setRejectedScopes] = useState(
    rejectedScopes.current,
  );
  const updateRejectedScope = useCallback(
    (key: string | undefined, rejected: boolean) => {
      if (rejectedScopes.current.has(key) === rejected) return;
      const next = new Set(rejectedScopes.current);
      if (rejected) next.add(key);
      else next.delete(key);
      rejectedScopes.current = next;
      setRejectedScopes(next);
    },
    [],
  );
  const updateDraft = useCallback((key: string | undefined, text: string) => {
    if ((drafts.current.get(key)?.text ?? '') === text) return;
    const next = new Map(drafts.current);
    if (text) next.set(key, { text, updatedAt: Date.now() });
    else next.delete(key);
    drafts.current = next;
    setDrafts(next);
  }, []);
  useLayoutEffect(() => {
    const previous = transientScope.current;
    transientScope.current = props.transientDraftScope;
    if (previous && previous !== props.transientDraftScope) {
      updateDraft(previous, '');
      updateRejectedScope(previous, false);
    }
  }, [props.transientDraftScope, updateDraft, updateRejectedScope]);
  const adapter = useAgentThreadAdapter(props);
  return (
    <ExternalThreadProvider
      adapter={{
        ...adapter,
        onNew: async (message) => {
          const generation = cleared.current;
          try {
            if (rejectedScopes.current.has(scope))
              throw new MessageNotSentError();
            await adapter.onNew?.(message);
          } catch (error) {
            if (!(error instanceof MessageNotSentError)) throw error;
            if (cleared.current !== generation) return;
            if (
              scope !== undefined &&
              scope === props.transientDraftScope &&
              scope !== transientScope.current
            )
              return;
            if (currentScope.current === scope) throw error;
            // A late failure belongs to the composer that sent the message.
            const text = message.content
              .filter((part) => part.type === 'text')
              .map((part) => part.text)
              .join('\n');
            updateDraft(
              scope,
              [text, drafts.current.get(scope)?.text]
                .filter(Boolean)
                .join('\n'),
            );
          }
        },
      }}
    >
      <ScopedAgentComposer
        {...props}
        drafts={visibleDrafts}
        materialRejected={visibleRejectedScopes.has(scope)}
        isMaterialRejected={() => rejectedScopes.current.has(scope)}
        onMaterialRejectionChange={(rejected) =>
          updateRejectedScope(scope, rejected)
        }
        currentScope={currentScope}
        updateDraft={updateDraft}
        clearDrafts={() => {
          cleared.current++;
          drafts.current = new Map();
          rejectedScopes.current = new Set();
          setDrafts(drafts.current);
          setRejectedScopes(rejectedScopes.current);
        }}
      />
    </ExternalThreadProvider>
  );
}

// Completed turns keep their message identity while the active turn streams.
// Re-evaluate all receipts only when the document revision changes.
function useProgressByReply(
  agent: AgentThreadOptions['agent'],
  context?: ModelingContext,
) {
  const { revision, resolveLabel } = context ?? {};
  const project = useMemo(() => {
    if (revision === undefined) return;
    const cache = new WeakMap<
      ThreadMessageLike,
      ModelingProgress | undefined
    >();
    return (message: ThreadMessageLike) => {
      if (!cache.has(message))
        cache.set(
          message,
          projectModelingProgress(message, revision, resolveLabel),
        );
      return cache.get(message);
    };
  }, [revision, resolveLabel]);
  const { messages, focusByMessageId } = agent;
  return useMemo(() => {
    const progress = new Map<string, ModelingProgress>();
    if (!project) return progress;
    for (const message of messages) {
      if (!message.id || message.role !== 'assistant') continue;
      const focus = focusByMessageId.get(message.id + ':user');
      if (
        message.metadata?.custom?.readOnlyContextId !== undefined ||
        (focus?.kind === 'canvas' &&
          (focus.reviewDiscussion ||
            focus.reviewRequest ||
            focus.reviewExecution ||
            focus.storyQuestion))
      )
        continue;
      const result = project(message);
      if (result) progress.set(message.id, result);
    }
    return progress;
  }, [messages, focusByMessageId, project]);
}

function GuidedProposalFooter({
  reference,
  proposal,
  disabled,
  onConfirm,
  onDecline,
}: {
  reference?: ReactNode;
  proposal: GuidedProposal;
  disabled: boolean;
  onConfirm: () => void;
  onDecline: () => void;
}) {
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-surface p-3 text-xs wrap-anywhere">
      <p className="font-medium text-warning">需要确认 · 尚未修改</p>
      <ul className="list-disc space-y-1 ps-4 text-sm marker:text-primary">
        {proposal.changes.map((change, index) => (
          <li key={index} className="whitespace-pre-wrap">
            {change}
          </li>
        ))}
      </ul>
      <p className="whitespace-pre-wrap text-muted-foreground">
        <span className="font-medium">影响范围：</span>
        {proposal.impact}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {reference}
        <Button type="button" size="xs" disabled={disabled} onClick={onConfirm}>
          确认并更新
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={onDecline}
        >
          保留原约定
        </Button>
      </div>
    </div>
  );
}

function ScopedAgentComposer(
  props: AgentComposerProps & {
    drafts: ScopedComposerDrafts;
    currentScope: RefObject<string | undefined>;
    updateDraft: (scope: string | undefined, text: string) => void;
    materialRejected: boolean;
    isMaterialRejected: () => boolean;
    onMaterialRejectionChange: (rejected: boolean) => void;
    clearDrafts: () => void;
  },
) {
  const {
    agent,
    threadOpen,
    modelActionsBlocked,
    readOnlyStoryScope,
    readOnlyMode,
    mode,
    guided,
    activeFocus,
    label,
    emptyModel,
    initialPrompt,
    startAiDraft = true,
    commandBarRef,
    settings,
    openCanvasAi,
    expandConversation,
    checkpoints,
    onOpenStory,
    focusComposer,
    onDismissFocus,
    startImportedSketch,
    ready,
    materialRejected,
    isMaterialRejected,
    onMaterialRejectionChange,
    engineeringLens,
    error,
    renderDock,
  } = props;
  const { reviewScope, onReviewDraftEdit } = props;
  const aui = useAui();
  const scope = reviewScope ?? props.draftScope;
  const { drafts, currentScope, updateDraft } = props;
  useLayoutEffect(() => {
    if (currentScope.current === scope) return;
    currentScope.current = scope;
    aui.composer().setText(drafts.get(scope)?.text ?? '');
  }, [aui, currentScope, drafts, scope]);
  useLayoutEffect(
    () =>
      aui.subscribe(() => {
        updateDraft(currentScope.current, aui.composer().getState().text);
      }),
    [aui, currentScope, updateDraft],
  );
  // Restore the destination scope before applying a prefill.
  const { composerDraft, readOnlyQuestion } = props;
  const clearedGlossaryDrafts = useRef(new Set<string>());
  const clearedGlossaryDraft =
    !!readOnlyQuestion &&
    scope !== undefined &&
    clearedGlossaryDrafts.current.has(scope);
  useComposerDraft(
    clearedGlossaryDraft ? undefined : composerDraft,
    !!readOnlyQuestion,
    undefined,
    scope,
  );
  useComposerDraft(props.reviewDraft, false, onReviewDraftEdit);
  const [composing, setComposing] = useState(false);
  const { onEditingChange } = props;
  const panelId = useId();
  const hintId = useId();
  const modeHintId = useId();
  const text = drafts.get(scope)?.text ?? '';
  const editing = !!text || composing;
  useLayoutEffect(() => {
    onEditingChange?.(editing);
  }, [editing, onEditingChange, scope]);
  const needsWriteMode =
    !!mode && readOnlyMode && !composing && requestsModelChange(text);
  const writeDraftExists = !!mode && !!drafts.get(mode.writeDraftScope)?.text;
  const modeHint = needsWriteMode
    ? writeDraftExists
      ? '这条草稿请求修改模型。修改模式已有草稿，切换后可继续编辑。'
      : '这条草稿请求修改模型。切换后可继续编辑并发送。'
    : mode?.unavailable;
  const [saved, setSaved] = useState(new Map<string | undefined, string>());
  const savedDraft = saved.get(scope);
  const discardSaved = () =>
    setSaved((previous) => {
      const next = new Map(previous);
      next.delete(scope);
      return next;
    });
  const replaceQuestion = (value: string) => {
    onReviewDraftEdit?.(value);
    aui.composer().setText(value);
    focusComposer();
  };
  const glossaryMode = !!readOnlyQuestion;
  const questions = useMemo(() => {
    const result = new Map<string, string>();
    for (const message of agent.messages) {
      const { role, id, content, metadata } = message;
      const custom = metadata?.custom;
      if (
        role !== 'user' ||
        !id ||
        typeof content !== 'string' ||
        message.attachments?.length ||
        custom?.composerScope !== (readOnlyStoryScope ?? scope)
      )
        continue;
      const focus = agent.focusByMessageId.get(id);
      const glossary = custom?.readOnlyContextId !== undefined;
      const storyQuestion = focus?.kind === 'canvas' && !!focus.storyQuestion;
      const reviewDiscussion =
        focus?.kind === 'canvas' && !!focus.reviewDiscussion;
      if (glossaryMode ? !glossary : glossary) continue;
      if (readOnlyStoryScope ? !storyQuestion : storyQuestion) continue;
      if (reviewDiscussion && !reviewScope) continue;
      if (
        !glossary &&
        !storyQuestion &&
        !reviewDiscussion &&
        agentReplayBlock(message, focus) &&
        !(readOnlyMode && focus && 'readOnly' in focus && focus.readOnly)
      )
        continue;
      result.set(id, content);
    }
    return result;
  }, [
    agent.messages,
    agent.focusByMessageId,
    glossaryMode,
    readOnlyMode,
    readOnlyStoryScope,
    reviewScope,
    scope,
  ]);
  const characterLimit = reviewScope ? props.reviewCharacterLimit : undefined;
  const characterCount = characterLimit === undefined ? 0 : text.trim().length;
  const overLimit =
    characterLimit !== undefined && characterCount > characterLimit;
  // Keep the viewport mounted so collapse preserves scroll and follow state.
  const guidedMode = !!guided && !props.mode;
  const offsets = useRef(
    new Map<
      string | undefined,
      { top: number; last?: string; atBottom?: boolean }
    >(),
  );
  const lastQuestion = Array.from(questions.keys()).at(-1);
  const lastQuestionRef = useRef(lastQuestion);
  useLayoutEffect(() => {
    lastQuestionRef.current = lastQuestion;
  }, [lastQuestion]);
  useLayoutEffect(() => {
    if (!threadOpen) return;
    const viewport = commandBarRef.current?.querySelector<HTMLElement>(
      '[data-slot="aui_thread-viewport"]',
    );
    if (!viewport) return;
    const saved = offsets.current.get(scope);
    const last = lastQuestionRef.current;
    if (guidedMode && saved?.atBottom !== undefined)
      viewport.scrollTop = saved.atBottom ? viewport.scrollHeight : saved.top;
    else if (saved && last === saved.last) viewport.scrollTop = saved.top;
    else if (last) {
      const message = Array.from(
        viewport.querySelectorAll<HTMLElement>('[data-message-id]'),
      ).find((node) => node.dataset.messageId === last);
      if (message)
        viewport.scrollTop +=
          message.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top;
    }
    return () => {
      offsets.current.set(scope, {
        top: viewport.scrollTop,
        last: lastQuestionRef.current,
        atBottom: guidedMode
          ? viewport.scrollHeight -
              viewport.clientHeight -
              viewport.scrollTop <=
            1
          : undefined,
      });
    };
  }, [commandBarRef, threadOpen, scope, guidedMode]);
  const [opened, setOpened] = useState(threadOpen);
  if (threadOpen && !opened) setOpened(true);
  const empty = emptyModel && !agent.messages.length;
  const placeholder = reviewScope
    ? '补充业务条件或询问依据…'
    : props.readOnlyQuestion
      ? '询问词条定义、边界或依据…'
      : readOnlyStoryScope
        ? '询问本步凭证、规则或依据…'
        : guided
          ? '回答问题，或补充业务细节…'
          : readOnlyMode
            ? '询问当前模型的对象、规则或依据…'
            : empty
              ? '输入业务流程、核心单据或角色，例如：采购订单分批收货与对账…'
              : activeFocus.kind === 'what_if'
                ? '讲出接下来的异常故事，或说明为何不算违约…'
                : mode
                  ? '描述要分析或修改的模型内容…'
                  : '询问 AI，或描述修改意见…';

  const patch = checkpoints.latest;
  const ownedPatch = useMemo(
    () =>
      patch &&
      agent.messages.some(
        (message) =>
          message.id === patch.turnId && message.role === 'assistant',
      ),
    [agent.messages, patch],
  );
  const receipt = patch && !props.readOnlyQuestion && (
    <div className="my-1 rounded-lg border border-border bg-background px-3 py-2">
      <InlinePatchCard
        checkpoint={patch}
        receipt={props.receipt}
        history={checkpoints.history}
        busy={modelActionsBlocked}
        canRevert={checkpoints.canRevert}
        onOpenStory={onOpenStory}
        onRevert={checkpoints.revert}
        onRestore={checkpoints.restore}
      />
    </div>
  );
  const latestResponse = agent.messages.findLast(
    ({ role }) => role === 'assistant',
  );
  const status = latestResponse?.status;
  const { modelingContext } = props;
  const progressByReply = useProgressByReply(agent, modelingContext);
  const latestProgress = latestResponse?.id
    ? progressByReply.get(latestResponse.id)
    : undefined;
  const activity = agent.running
    ? (latestProgress?.activity ?? '正在等待 AI 回复…')
    : latestProgress?.summary;
  const compactToolGroup = useCallback(
    (messageId: string, count: number) =>
      progressByReply.has(messageId)
        ? '技术详情 · ' + count + ' 次工具调用'
        : undefined,
    [progressByReply],
  );
  const submissionError =
    status?.type === 'incomplete' &&
    status.reason === 'error' &&
    status.error === error
      ? null
      : error;
  return (
    <>
      {initialPrompt && (
        <ImportedSketch
          key={initialPrompt}
          prompt={initialPrompt}
          autoStart={startAiDraft}
          suspended={
            scope !== undefined ||
            !!props.readOnlyQuestion ||
            readOnlyMode === true ||
            activeFocus.kind !== 'canvas' ||
            activeFocus.readOnly === true
          }
          showComposer={focusComposer}
          ready={ready && !modelActionsBlocked && !reviewScope}
          materialRejected={materialRejected}
          start={startImportedSketch}
        />
      )}
      <div
        role="region"
        aria-label="AI 指令"
        data-region="editor-ai-composer"
        ref={commandBarRef}
        className={cn(
          'relative mx-auto flex w-full min-w-0 flex-col',
          threadOpen && 'h-full min-h-0',
        )}
      >
        <div
          className={cn(
            'flex min-w-0 flex-col',
            threadOpen ? 'min-h-32 flex-1' : 'shrink-0',
          )}
        >
          <div
            id={panelId}
            data-surface-motion="dock"
            data-persistent-surface=""
            data-state={threadOpen ? 'open' : 'closed'}
            inert={!threadOpen}
            aria-hidden={!threadOpen || undefined}
            className={cn(
              'flex min-h-0 flex-1 origin-bottom flex-col overflow-hidden bg-surface',
              !threadOpen &&
                'pointer-events-none absolute inset-x-0 bottom-full h-0',
            )}
          >
            {opened && (
              <>
                {renderDock(
                  `${panelId}-body`,
                  <EvidenceAgentThread
                    conversation={agent}
                    modelRevision={modelingContext?.revision}
                    compactToolGroup={compactToolGroup}
                    replayDisabled={readOnlyMode}
                    guided={guidedMode}
                    previewHandlers={
                      threadOpen ? props.previewHandlers : undefined
                    }
                    renderThreadFooter={() => (
                      <>
                        {threadOpen && !ownedPatch && receipt}
                        {props.discussion}
                        {props.onQuestion &&
                          threadOpen &&
                          !text &&
                          !composing &&
                          !savedDraft &&
                          !materialRejected &&
                          !agent.running &&
                          !modelActionsBlocked &&
                          props.aiConfigured !== false && (
                            <ThreadFollowupSuggestions
                              onSelect={(id) => {
                                if (
                                  currentScope.current !== scope ||
                                  isMaterialRejected() ||
                                  aui.composer().getState().text ||
                                  composing
                                )
                                  return;
                                const question = props.onQuestion?.(id);
                                if (!question) return;
                                if (question.scope === scope)
                                  replaceQuestion(question.text);
                                else {
                                  if (!drafts.get(question.scope)?.text)
                                    updateDraft(question.scope, question.text);
                                  focusComposer();
                                }
                              }}
                            />
                          )}
                      </>
                    )}
                    renderAssistantMessageFooter={(id) => {
                      const progress = progressByReply.get(id);
                      const proposal = guided?.proposal;
                      const reference =
                        proposal?.messageId === id
                          ? agent.focusByMessageId.get(id + ':user')
                          : undefined;
                      return (
                        <>
                          {progress && modelingContext && (
                            <ModelingProgressView
                              hasReceipt={
                                patch?.turnId === id && !!props.receipt
                              }
                              progress={progress}
                              context={modelingContext}
                            />
                          )}
                          {patch?.turnId === id && receipt}
                          {guided &&
                            proposal?.messageId === id &&
                            agent.messages.at(-1)?.id === id &&
                            status?.type === 'complete' && (
                              <GuidedProposalFooter
                                proposal={proposal}
                                reference={
                                  props.onSelectFocus &&
                                  (reference?.kind === 'entities' ||
                                    reference?.kind === 'relationship') && (
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="ghost"
                                      {...props.previewHandlers?.(reference)}
                                      onClick={() =>
                                        props.onSelectFocus?.(reference)
                                      }
                                    >
                                      在图中查看依据
                                    </Button>
                                  )
                                }
                                onDecline={() => {
                                  guided.onDecline(id);
                                  focusComposer();
                                }}
                                disabled={
                                  !!text ||
                                  composing ||
                                  materialRejected ||
                                  modelActionsBlocked ||
                                  agent.running ||
                                  props.aiConfigured === false
                                }
                                onConfirm={() => {
                                  if (
                                    currentScope.current !== scope ||
                                    isMaterialRejected() ||
                                    aui.composer().getState().text
                                  )
                                    return;
                                  focusComposer();
                                  guided.onConfirm(
                                    guidedConfirmationText(proposal),
                                  );
                                }}
                              />
                            )}
                          {props.renderAssistantMessageFooter?.(id)}
                        </>
                      );
                    }}
                    renderQuestionAction={(id) => {
                      const question = questions.get(id);
                      if (!question) return null;
                      return (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={agent.running || modelActionsBlocked}
                          onClick={() => {
                            const draft = aui.composer().getState().text;
                            if (
                              draft.trim() &&
                              draft !== question &&
                              !savedDraft
                            )
                              setSaved((previous) =>
                                new Map(previous).set(scope, draft),
                              );
                            replaceQuestion(question);
                          }}
                        >
                          <Pencil className="size-3.5" aria-hidden />
                          编辑问题
                        </Button>
                      );
                    }}
                    engineeringLens={engineeringLens}
                    canLocateMessage={props.canLocateMessage}
                    onLocateMessage={props.onLocateMessage}
                    resolveFocusLabel={props.resolveFocusLabel}
                    onSelectFocus={props.onSelectFocus}
                    aiConfigured={props.aiConfigured}
                    onConfigureAi={props.onConfigureAi}
                  />,
                  {
                    drafts,
                    activity,
                    modeling:
                      !composing &&
                      props.renderModeling?.(
                        !!text || !!savedDraft,
                        replaceQuestion,
                      ),
                    clearDrafts: () => {
                      offsets.current.clear();
                      clearedGlossaryDrafts.current.clear();
                      setSaved(new Map());
                      aui.composer().setText('');
                      props.clearDrafts();
                    },
                  },
                )}
              </>
            )}
          </div>
          {!threadOpen && !ownedPatch && receipt}
          {!threadOpen && (activity || (ownedPatch && receipt)) && (
            <button
              type="button"
              aria-controls={panelId}
              aria-expanded={false}
              onClick={expandConversation}
              className="pointer-events-auto flex w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs shadow-hud hover:bg-accent focus-visible:outline-ring"
            >
              <Sparkles
                className="size-3.5 shrink-0 text-primary"
                aria-hidden
              />
              <span
                role="status"
                className="min-w-0 flex-1 truncate text-start"
                title={activity}
              >
                {activity ?? patch?.summary}
              </span>
              {!!latestProgress?.pending && (
                <span className="shrink-0 text-warning">
                  {latestProgress.pending} 项待确认
                </span>
              )}
              <ChevronUp className="size-3.5 shrink-0" aria-hidden />
              <span className="sr-only">
                {latestProgress ? '展开建模进展' : '展开对话进展'}
              </span>
            </button>
          )}
        </div>
        <div
          className={cn(
            'w-full min-w-0 shrink-0 rounded-2xl border border-input bg-surface focus-within:border-primary focus-within:ring-1 focus-within:ring-ring',
            engineeringLens && 'border-dev-border',
          )}
        >
          <div
            data-slot="editor-ai-input-row"
            className="flex min-h-11 min-w-0 items-center gap-1.5 py-1.5 pr-1.5 pl-3"
          >
            {!threadOpen && (
              <Sparkles aria-hidden className="size-4 shrink-0 text-primary" />
            )}
            <ThreadComposer
              compact
              expanded={threadOpen}
              formLabel="AI 指令"
              aria-label={props.readOnlyQuestion ? '词典提问' : '业务场景'}
              aria-describedby={
                [threadOpen && hintId, modeHint && modeHintId]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              sendLabel={props.sendLabel}
              sendDisabled={needsWriteMode || !!mode?.unavailable}
              characterLimit={characterLimit}
              rejectedFiles={{
                rejected: materialRejected,
                onChange: onMaterialRejectionChange,
              }}
              aria-keyshortcuts="/ Meta+L Control+L"
              data-canvas-composer=""
              placeholder={placeholder}
              disabled={modelActionsBlocked && !agent.running}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onFocus={openCanvasAi}
              onChange={(event) => {
                const { value } = event.currentTarget;
                if (readOnlyQuestion && scope !== undefined) {
                  if (value) clearedGlossaryDrafts.current.delete(scope);
                  else clearedGlossaryDrafts.current.add(scope);
                }
                onReviewDraftEdit?.(value);
              }}
              beforeSend={
                <Button
                  hidden={threadOpen}
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="展开对话"
                  title="展开对话"
                  aria-controls={panelId}
                  aria-expanded={threadOpen}
                  data-canvas-thread-toggle=""
                  onClick={expandConversation}
                >
                  <MessageSquare size={14} aria-hidden="true" />
                </Button>
              }
            />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-2 pb-1.5 empty:hidden">
            {(reviewScope ||
              props.draftScope ||
              activeFocus.kind !== 'canvas') && (
              <div className="flex min-h-6 max-w-[38%] min-w-0 shrink-0 items-center rounded-full bg-accent text-xs font-medium text-primary">
                <span title={label} className="max-w-40 truncate px-2">
                  {label}
                </span>
                {onDismissFocus && (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    className={cn('shrink-0', !threadOpen && '-ms-1')}
                    aria-label={
                      reviewScope
                        ? '退出审阅讨论'
                        : props.readOnlyQuestion
                          ? '取消词典提问'
                          : '移除对话对象'
                    }
                    onClick={() => {
                      onDismissFocus();
                      if (!reviewScope) focusComposer();
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </Button>
                )}
              </div>
            )}

            {props.referenceAction}
            <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1 empty:hidden">
              {mode && (
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  <ToggleGroup
                    className="shrink-0"
                    aria-label="对话模式"
                    role="radiogroup"
                    type="single"
                    value={readOnlyMode ? 'question' : 'modeling'}
                    disabled={agent.running || composing}
                    onValueChange={(value) => {
                      if (value) mode.setReadOnly(value === 'question');
                    }}
                  >
                    <ToggleGroupItem
                      type="button"
                      value="question"
                      title="仅讨论，不修改模型"
                    >
                      仅讨论
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      type="button"
                      value="modeling"
                      title="根据输入分析或修改模型"
                    >
                      {mode.label}
                    </ToggleGroupItem>
                  </ToggleGroup>
                  <p
                    id={modeHintId}
                    role="status"
                    className="min-w-0 text-xs text-muted-foreground empty:sr-only"
                  >
                    {modeHint}
                  </p>
                  {needsWriteMode && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={agent.running}
                      onClick={() => {
                        if (!writeDraftExists)
                          updateDraft(
                            mode.writeDraftScope,
                            aui.composer().getState().text,
                          );
                        mode.setReadOnly(false);
                        focusComposer();
                      }}
                    >
                      切换到修改模型
                    </Button>
                  )}
                </div>
              )}

              {threadOpen && settings}
            </div>
            <span
              id={hintId}
              className={cn(
                'text-xs text-muted-foreground',
                characterLimit === undefined && 'sr-only',
                overLimit && 'text-destructive',
              )}
            >
              <span className="sr-only">Enter 发送 · Shift + Enter 换行</span>
              {characterLimit !== undefined &&
                characterCount + ' / ' + characterLimit}
            </span>
          </div>
          {savedDraft && (
            <DraftRestore
              draft={savedDraft}
              label="恢复原草稿"
              discardLabel="丢弃原草稿"
              onRestore={() => {
                replaceQuestion(savedDraft);
                discardSaved();
              }}
              onDiscard={discardSaved}
            />
          )}
          {submissionError && (
            <p role="alert" className="px-3 pb-2 text-xs text-destructive">
              {submissionError}
            </p>
          )}
        </div>
      </div>
    </>
  );
}
