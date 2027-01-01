import {
  History,
  MessageSquare,
  MoreHorizontal,
  Sparkles,
  Square,
  SquarePen,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useImperativeHandle,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ToggleGroup,
  ToggleGroupItem,
  cn,
  toast,
} from '@evidence/desktop-ui-kit';
import { CanvasConversationDock } from '@evidence/desktop-feature-canvas';
import type { StorySentenceFocus } from '@evidence/desktop-feature-story';
import {
  ExternalThreadProvider,
  MessageNotSentError,
  Thread,
  ThreadComposer,
  useAui,
  useAuiState,
  type ExternalThreadAdapter,
  type ThreadMessageLike,
} from '@evidence/desktop-ui-chat';
import { AiModelStatusPill } from '../../components/settings/AiModelStatusPill';
import { LocalSourceStatus } from '../../components/LocalSourceStatus';
import { sourceLimit, sourceLimitError } from '../../../businessSource';
import type { IntakeAction } from '@evidence/desktop-contracts/projects';
import { SourceReplacement } from '../../components/SourceReplacement';
import { useAiConfiguration } from '../../state/AiConfiguration';
import { useModelingHistory } from '../../state/useModelingHistory';
import type { ModelingHistorySession } from '../../state/modelingHistoryTypes';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';
import type {
  EditorModeling,
  RequestModelingPrompt,
} from './useEditorModeling';
import type { EditorReview } from './useEditorReview';
import {
  reviewScopeKey,
  sameReviewSelection,
  type ReviewPromptScope,
  type ReviewPromptRequest,
} from './reviewRouting';

import {
  useModelingConversation,
  type ConversationScope,
} from './useModelingConversation';
import {
  BusinessEditSuggestion,
  TaskStartFailure,
  modelingRenderers,
} from './ModelingConversation';
import { modelingDataNames } from './modelingParts';
import { EmlEditor, ModelingTools } from './ModelingTools';
import {
  ingestionFileAccept,
  readIngestionFile,
} from '../../components/dashboard/readIngestionFile';
import type { ChangeEvent, ReactNode } from 'react';

type Mode = 'R' | 'W';

const historyMessages = (
  sessions: readonly ModelingHistorySession[],
): ThreadMessageLike[] =>
  [...sessions]
    .sort(
      (left, right) =>
        left.updatedAt.localeCompare(right.updatedAt) ||
        left.id.localeCompare(right.id),
    )
    .flatMap((session) =>
      session.messages.map<ThreadMessageLike>((message, index) => ({
        id: `${session.id}:${index}:${message.role}`,
        role: message.role,
        content: message.text,
      })),
    );

type SendIntake = (
  text: string,
  requested: Mode,
  retainSource?: boolean,
) => Promise<boolean>;

function IntakeSourceSync({
  root,
  prompt,
  action,
  ready,
  request,
  onSent,
  onText,
  cancelAuto,
}: {
  root: string;
  prompt?: string;
  action?: IntakeAction;
  ready: boolean;
  request: SendIntake;
  onSent: () => void;
  onText?: (text: string) => void;
  cancelAuto: boolean;
}) {
  const aui = useAui();
  const text = useAuiState((s) => s.composer.text);
  const [seeded, setSeeded] = useState(false);
  const pending = useRef(true);
  useEffect(() => {
    if (cancelAuto) pending.current = false;
    if (
      !seeded ||
      !prompt ||
      !action ||
      action === 'bring' ||
      !ready ||
      !pending.current
    )
      return;
    const timer = setTimeout(async () => {
      pending.current = false;
      if (!navigator.onLine) return;
      const composer = aui.composer();
      if (composer.getState().text !== prompt) return;
      if (
        (await request(prompt, action === 'draft' ? 'W' : 'R', true)) &&
        composer.getState().text === prompt
      ) {
        composer.setText('');
        onSent();
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [aui, seeded, prompt, action, ready, request, onSent, cancelAuto]);
  useEffect(() => {
    onText?.(text);
  }, [onText, text]);
  return (
    <LocalSourceStatus
      root={root}
      text={text}
      restore={(value) => aui.composer().setText(value)}
      onLoaded={(source) => setSeeded(!!prompt && source.text === prompt)}
    />
  );
}

type DraftInput = { text: string; context?: ReviewPromptScope };

function DraftSync({
  offer,
  applied,
  title,
  onKeep,
  onApply,
  root,
  blocked,
  assumptionKey,
}: {
  offer?: DraftInput;
  applied?: DraftInput;
  title: string;
  onKeep: () => void;
  onApply: () => boolean;
  root: EditorSurfaces['commandBarRef'];
  blocked: boolean;
  assumptionKey?: string;
}) {
  const aui = useAui();
  const previous = useRef(applied);
  const previousAssumption = useRef(assumptionKey);
  const corrections = useRef<Map<string, string>>(undefined);
  const offered = useRef<DraftInput>(undefined);
  const focus = () =>
    root.current?.querySelector<HTMLElement>('[data-canvas-composer]')?.focus();
  function apply(input: DraftInput) {
    if (!onApply()) return;
    const composer = aui.composer();
    if (input.text && composer.getState().text !== input.text)
      composer.setText(input.text);
    focus();
  }
  useLayoutEffect(() => {
    const old = previous.current;
    const oldAssumption = previousAssumption.current;
    if (
      old === applied &&
      oldAssumption === assumptionKey &&
      offered.current === offer
    )
      return;
    const composer = aui.composer();
    const text = composer.getState().text;
    previous.current = applied;
    previousAssumption.current = assumptionKey;
    if (!offer) {
      offered.current = undefined;
      if (oldAssumption && assumptionKey && oldAssumption !== assumptionKey) {
        const saved = (corrections.current ??= new Map());
        if (text && text !== old?.text) saved.set(oldAssumption, text);
        composer.setText(saved.get(assumptionKey) ?? '');
        saved.delete(assumptionKey);
      } else if (!applied && text && old?.text === text) {
        composer.setText('');
        if (old.context?.batchId)
          toast.info('修改意见仍在列表中，请重新核对后生成草稿。');
      }
      return;
    }
    if (offered.current === offer) return;
    offered.current = offer;
    if (!text || !offer.text) apply(offer);
  });
  if (!offer) return null;
  return (
    <SourceReplacement
      title={title}
      text={offer.text}
      disabled={blocked}
      onKeep={() => {
        onKeep();
        focus();
      }}
      onReplace={() => apply(offer)}
    />
  );
}

function useEmlEditor(key: string) {
  const [editor, setEditor] = useState(() => ({
    key,
    program: '',
    restored: false,
    parked: new Map<string, string>(),
  }));
  if (editor.key !== key) {
    const program = editor.parked.get(key) ?? '';
    let parked = editor.parked;
    if (editor.program || program) {
      parked = new Map(parked);
      if (editor.program) parked.set(editor.key, editor.program);
      parked.delete(key);
    }
    setEditor({ key, program, restored: !!program, parked });
  }
  const setProgram = (program: string) =>
    setEditor((current) =>
      current.key === key ? { ...current, program } : current,
    );
  function onCommitted(program: string) {
    setEditor((current) => {
      if (current.key === key)
        return current.program === program
          ? { ...current, program: '', restored: false }
          : current;
      if (current.parked.get(key) !== program) return current;
      const parked = new Map(current.parked);
      parked.delete(key);
      return { ...current, parked };
    });
  }
  return {
    program: editor.program,
    restored: editor.restored,
    setProgram,
    onCommitted,
    restart: () =>
      setEditor((current) => ({ ...current, restored: !!current.program })),
  };
}

type RenderStage = (slots: { composer: ReactNode }) => ReactNode;

function ComposerStage({
  renderStage,
  children,
}: {
  renderStage?: RenderStage;
  children: ReactNode;
}) {
  return renderStage ? renderStage({ composer: children }) : children;
}

export const EditorAiComposer = ({
  focused,
  setFocused,
  state,
  surfaces,
  modeling,
  review,
  sendRef,
  scope,
  sentenceFocus,
  initialPrompt,
  intakeAction,
  prepareIntake,
  intakeReady = true,
  retainQuestion,
  selectedSource,
  onSourceText,
  renderStage,
}: {
  focused: boolean;
  setFocused: (focused: boolean) => void;
  state: EditorSessionState;
  surfaces: EditorSurfaces;
  modeling: EditorModeling;
  review: EditorReview;
  sendRef: RefObject<RequestModelingPrompt | null>;
  scope: ConversationScope;
  sentenceFocus?: StorySentenceFocus & {
    fieldLabel?: string;
    fieldName?: string;
  };
  initialPrompt?: string;
  intakeAction?: IntakeAction;
  prepareIntake?: (
    text: string,
    mode: Mode,
    retainSource?: boolean,
  ) => Promise<
    { text: string; mode: Mode; context?: ReviewPromptRequest } | undefined
  >;
  intakeReady?: boolean;
  retainQuestion?: (
    question: string,
    selection: ConversationScope['selection'],
    field: string | undefined,
  ) => Promise<boolean>;
  selectedSource?: string;
  onSourceText?: (text: string) => void;
  renderStage?: RenderStage;
}) => {
  const ai = useAiConfiguration();
  const showEngineeringControls = surfaces.canvasLens === 'engineering';
  const panelId = useId();
  const permissionId = useId();
  const dockRef = useRef<HTMLElement>(null);
  const { threadOpen } = modeling;
  const [hasOpenedThread, setHasOpenedThread] = useState(threadOpen);
  if (threadOpen && !hasOpenedThread) setHasOpenedThread(true);
  const history = useModelingHistory(
    state.persistenceId,
    state.runtimeConnected,
  );
  const [emlOpen, setEmlOpen] = useState(false);
  const showEml = showEngineeringControls && emlOpen;
  const sourceField = sentenceFocus?.fieldName;
  const emlScope = JSON.stringify([
    scope.selection?.flowId ?? surfaces.selectedFlowId,
    scope.selection ? scope.selection.stepRef : surfaces.activeFlowStep,
    sourceField,
  ]);
  const eml = useEmlEditor(emlScope);
  const { program, setProgram } = eml;
  const [storyFocusCleared, setStoryFocusCleared] = useState(false);
  const [acceptedAnswerId, setAcceptedAnswerId] = useState<string>();
  const draft = modeling.composerDraft;
  const explicitContext = draft ? draft.context : review.prompt;
  const explicitKey = reviewScopeKey(explicitContext);
  const target = modeling.graphReview;
  const graphContext: ReviewPromptScope | undefined = target && {
    selection: scope.selection,
    review: { revision: scope.revision, target },
    label:
      (target.kind === 'entity'
        ? state.graph.getEntity(target.id)
        : state.graph.getRelationship(target.id)
      )?.label ?? target.id,
  };
  const selectionKey = JSON.stringify([
    emlScope,
    explicitContext?.selection?.flowId,
    explicitContext?.selection?.stepRef,
    explicitKey,
    target?.kind,
    target?.id,
  ]);
  const [draftScope, setDraftScope] = useState(selectionKey);
  if (selectionKey !== draftScope) {
    setDraftScope(selectionKey);
    setEmlOpen(false);
    setStoryFocusCleared(false);
  }
  const [showHistory, setShowHistory] = useState(false);
  const graphKey = target && `${target.kind}:${target.id}`;
  const chat = useModelingConversation(
    {
      ...scope,
      graphKey,
      sourceField,
      reviewKey: explicitKey,
      readingSelection: sentenceFocus && {
        flowId: sentenceFocus.flowId,
        stepRef: sentenceFocus.stepRef,
      },
    },
    'R',
    () => {
      closeEml();
      setShowHistory(false);
      modeling.openCanvasAi();
    },
    showEngineeringControls,
    eml,
  );
  const { mode, setMode } = chat;
  const answer = chat.supplementDraft ?? chat.recoveryDraft;
  const acceptedAnswer = answer?.id === acceptedAnswerId ? answer : undefined;
  const offer = modeling.draftOffer ?? (acceptedAnswer ? undefined : answer);
  const continuation = chat.continuation;
  const context = draft
    ? draft.context
    : (explicitContext ?? continuation ?? graphContext);
  const discussion =
    draft?.mode === 'R' ||
    !!context?.readOnly ||
    (!draft &&
      (!!review.subject ||
        (!graphContext && !!continuation && chat.task?.mode === 'R')));
  const assumption = discussion ? review.selectedAssumption : undefined;
  const composerScope =
    (context || draft) &&
    JSON.stringify([
      scope.revision,
      selectionKey,
      context?.selection?.flowId,
      context?.selection?.stepRef,
      reviewScopeKey(context),
    ]);
  const blankModel =
    !scope.sourceTitle &&
    state.document.entities.length === 0 &&
    state.document.stories.length === 0;
  const historyVisible =
    !chat.task || showHistory || (!chat.busy && !chat.messages.length);
  const archive = useMemo(
    () => historyMessages(history.sessions),
    [history.sessions],
  );
  const messages = historyVisible ? archive : chat.messages;
  const aiConfigured = ai?.aiConfigured !== false;
  const online = scope.connected && navigator.onLine;
  const blocked = modeling.modelActionsBlocked || !online;
  const sendDisabled = blocked || !aiConfigured || chat.unavailable || !!offer;
  const firstStory =
    !showEngineeringControls &&
    state.document.stories.length === 0 &&
    !context &&
    !draft;
  const readOnly =
    chat.sourceReadOnly ||
    (!!sourceField && !draft?.context?.review && !context?.batchId) ||
    discussion ||
    context?.review?.target.kind === 'assumption';
  const canPropose =
    !showEngineeringControls &&
    !firstStory &&
    !readOnly &&
    !context?.batchId &&
    !graphContext &&
    !storyFocusCleared &&
    (!sentenceFocus || scope.sourceGraphBacked) &&
    !chat.sentenceSupplement;
  const permissionScope = canPropose
    ? 'business'
    : showEngineeringControls && !readOnly && !context?.batchId
      ? (draft ?? 'engineering')
      : undefined;
  const [editPermission, setEditPermission] =
    useState<typeof permissionScope>();
  if (
    editPermission &&
    (editPermission !== permissionScope ||
      (selectionKey !== draftScope && !draft) ||
      mode === 'R' ||
      (!aiConfigured && !showEngineeringControls) ||
      !online)
  )
    setEditPermission(undefined);
  const sendMode =
    editPermission && editPermission === permissionScope ? mode : 'R';
  const canEditEml =
    showEngineeringControls && !sourceField && sendMode === 'W';
  const discussionOnly =
    readOnly ||
    (!showEngineeringControls &&
      !canPropose &&
      !firstStory &&
      !context?.batchId);
  const showBusinessMode = canPropose && aiConfigured;
  const showFirstStory = firstStory && aiConfigured;
  const hasPermissionHint =
    discussionOnly || context?.batchId || showBusinessMode || showFirstStory;
  const requestModelingPrompt: RequestModelingPrompt = (
    text,
    permission,
    context,
  ) => {
    const prompt = text.trim();
    if (
      permission === 'R' &&
      context?.review?.target.kind === 'field' &&
      context.review.target.engineering
    ) {
      const { entityId, fieldName } = context.review.target;
      context = {
        ...context,
        readOnly: true,
        review: {
          ...context.review,
          target: { kind: 'field', entityId, fieldName },
        },
      };
    }
    const envelope = context?.review;
    const unscoped = storyFocusCleared && !context && permission === 'R';
    const business =
      !unscoped &&
      permission === 'R' &&
      (context?.sentenceDiscussion ||
        context?.intakeContext ||
        (!showEngineeringControls && !context && !review.subject && !graphKey));
    if (
      sendDisabled ||
      !prompt ||
      prompt.length > sourceLimit ||
      (envelope && envelope.revision !== state.session.revision()) ||
      !chat.begin(
        {
          kind: 'prompt',
          text: prompt,
          ...(business ? { business: true } : {}),
          ...(context?.intakeContext && {
            intakeContext: context.intakeContext,
          }),
          ...(envelope && { review: envelope }),
        },
        permission,
        context,
        unscoped,
      )
    )
      return false;
    if (
      review.subject &&
      reviewScopeKey(review.prompt) !== reviewScopeKey(context)
    )
      review.exit();
    return true;
  };
  useImperativeHandle(sendRef, () => requestModelingPrompt);
  const intakePending = useRef(false);
  const liveIntake = useRef<{ key: string; request: RequestModelingPrompt }>(
    undefined,
  );
  const intakeKey = JSON.stringify([
    state.persistenceId,
    scope.revision,
    selectionKey,
    sendDisabled,
    ai?.readError,
  ]);
  useLayoutEffect(() => {
    liveIntake.current = { key: intakeKey, request: requestModelingPrompt };
    return () => {
      liveIntake.current = undefined;
    };
  });
  const sendIntake: SendIntake = async (text, requested, retainSource) => {
    if (sendDisabled || !intakeReady || intakePending.current) return false;
    intakePending.current = true;
    try {
      const prepared = prepareIntake
        ? await prepareIntake(text, requested, retainSource)
        : { text, mode: requested };
      const live = liveIntake.current;
      return (
        !!prepared &&
        live?.key === intakeKey &&
        live.request(prepared.text, prepared.mode, prepared.context)
      );
    } finally {
      intakePending.current = false;
    }
  };
  const readingStep =
    sentenceFocus &&
    sendMode === 'R' &&
    (!showEngineeringControls || !!scope.sourceTitle) &&
    !storyFocusCleared &&
    !draft &&
    !context &&
    !review.subject &&
    !chat.recoveryDraft &&
    !chat.supplementDraft &&
    (sentenceFocus.stepRef
      ? scope.steps.find(({ ref }) => ref === sentenceFocus.stepRef)
      : scope.sourceTitle && { label: scope.sourceTitle, sequence: undefined });
  const fieldLabel = sentenceFocus?.fieldLabel;
  const fieldName = sentenceFocus?.fieldName;
  const field =
    fieldLabel && fieldName && fieldName !== fieldLabel
      ? `${fieldLabel}（${fieldName}）`
      : fieldLabel || fieldName;
  const readingDiscussion =
    sentenceFocus && readingStep
      ? {
          label: [
            readingStep.label,
            readingStep.sequence && `第 ${readingStep.sequence} 步`,
            field,
          ]
            .filter(Boolean)
            .join(' · '),
          selection: {
            flowId: sentenceFocus.flowId,
            stepRef: sentenceFocus.stepRef,
          },
          text: sentenceFocus.text,
          field: field ? { fieldLabel, fieldName } : undefined,
          readOnly: true as const,
          sentenceDiscussion: true as const,
        }
      : undefined;
  const adapterState = {
    readingDiscussion,
    sentenceSupplement: chat.sentenceSupplement,
    sendMode,
    sendDisabled,
    modeling,
    context,
    requestModelingPrompt,
    session: state.session,
    rootPath: state.rootPath,
  };
  const current = useRef(adapterState);
  current.current = adapterState;
  function openEml() {
    modeling.openCanvasAi();
    setShowHistory(false);
    setEmlOpen(true);
  }
  function closeEml() {
    setEmlOpen(false);
  }
  function changeMode(value: Mode) {
    if (modeling.draftOffer) modeling.discardDraftOffer();
    chat.discardBusinessEdit();
    if (value !== sendMode && value === mode) chat.dismissReview();
    setEditPermission(value === 'W' ? permissionScope : undefined);
    setMode(value);
    closeEml();
    setShowHistory(false);
  }
  function clearReview(restoreFocus = false) {
    review.exit(restoreFocus);
    modeling.discardComposerDraft();
    chat.dismissReview();
  }
  function reset() {
    closeEml();
    setShowHistory(false);
    eml.restart();
    if (editPermission !== 'engineering') setEditPermission(undefined);
    clearReview();
    chat.reset();
  }
  const adapter = useMemo<ExternalThreadAdapter>(
    () => ({
      messages,
      convertMessage: (message) => message,
      isRunning: chat.busy && !historyVisible,
      isDisabled: blocked,
      isSendDisabled: sendDisabled,
      onNew: async (message) => {
        if (
          message.attachments?.length ||
          !message.content.every(
            (part): part is Extract<typeof part, { type: 'text' }> =>
              part?.type === 'text' && typeof part.text === 'string',
          )
        )
          throw new MessageNotSentError('当前对话只能发送文字。');
        const text = message.content
          .map((part) => part.text)
          .join('\n')
          .trim();
        if (!text) throw new MessageNotSentError();
        if (!aiConfigured)
          throw new MessageNotSentError('请先配置 AI 模型服务。');
        let send = current.current;
        const draft = send.modeling.composerDraft;
        const { context } = send;
        if (context?.comparisonStories) {
          const holdout = await window.evidenceAPI.projects
            .discussion(send.rootPath, { kind: 'read' })
            .then(({ snapshot }) =>
              snapshot.comparisonCases?.some(
                ({ use, storyId }) =>
                  use === 'holdout' &&
                  context.comparisonStories!.includes(storyId),
              ),
            )
            .catch(() => true);
          const latest = current.current;
          if (
            holdout ||
            latest.sendDisabled ||
            latest.sendMode !== send.sendMode ||
            latest.modeling.composerDraft !== draft ||
            latest.context !== context ||
            latest.session.revision() !== context.review?.revision
          )
            throw new MessageNotSentError(
              '案例、选区或保存版本已变化；保留独立例不用于修订。',
            );
          send = latest;
        }
        if (context?.batchId) {
          let started = false;
          const result = send.modeling.submitStoryComments(
            context.batchId,
            send.session.revision(),
            () => {
              const receipt = Promise.withResolvers<boolean>();
              started = send.requestModelingPrompt(text, 'W', {
                ...context,
                onResult: receipt.resolve,
              });
              return started ? receipt.promise : Promise.resolve(false);
            },
          );
          void result.then((status) => {
            if (status === 'stale') {
              if (draft) send.modeling.completeComposerDraft(draft);
              toast.error('修改意见或故事已变化，请从意见列表重新生成草稿。');
            } else if (status === 'failed' && started) {
              toast.error('本轮未能确认保存，修改意见已保留。');
            }
          });
          if (!started)
            throw new MessageNotSentError('当前无法发送这些修改意见。');
        } else if (send.sentenceSupplement) {
          if (!send.requestModelingPrompt(text, 'R', send.sentenceSupplement))
            throw new MessageNotSentError('当前无法补充这句故事的讨论。');
        } else if (send.readingDiscussion) {
          const { text: sentence, field, ...scope } = send.readingDiscussion;
          const quote = `当前选中的故事原文（仅作上下文）：${JSON.stringify(sentence)}`;
          const focus = field
            ? `\n当前字段（仅作上下文）：${JSON.stringify(field)}`
            : '';
          if (
            !send.requestModelingPrompt(`${quote}${focus}\n\n${text}`, 'R', {
              ...scope,
              originalText: text,
            })
          )
            throw new MessageNotSentError('当前无法讨论这句故事。');
        } else if (
          !send.requestModelingPrompt(text, send.sendMode, send.context)
        )
          throw new MessageNotSentError('当前无法发送建模任务。');
        if (draft) send.modeling.completeComposerDraft(draft);
      },
    }),
    [aiConfigured, blocked, messages, sendDisabled, chat.busy, historyVisible],
  );

  const historyTruncated = history.sessions.some(
    (session) => session.truncated,
  );
  const focusLabel = (() => {
    if (context?.label) return context.label;
    const step =
      scope.selection?.stepRef &&
      scope.steps.find((item) => item.ref === scope.selection?.stepRef);
    if (step)
      return `${step.label} · 第 ${scope.stepNumber || step.sequence} 步`;
    if (scope.sourceTitle) return scope.sourceTitle;
    const entityId =
      state.selection.kind === 'entities'
        ? state.selection.nodeIds[0]
        : state.selection.kind === 'relationship'
          ? state.selection.edgeId
          : undefined;
    if (entityId) return state.graph.getEntity(entityId)?.label;
    const flowId = scope.selection?.flowId;
    if (!flowId) return;
    return state.document.stories.find(({ id }) => id === flowId)?.title;
  })();
  const shownFocusLabel = storyFocusCleared
    ? undefined
    : (chat.sentenceSupplement?.label ??
      readingDiscussion?.label ??
      focusLabel);
  const canDismissStoryFocus =
    !storyFocusCleared &&
    !chat.sentenceSupplement &&
    !context &&
    !graphKey &&
    !review.subject &&
    !!scope.selection &&
    !showEngineeringControls;

  const showFocus =
    shownFocusLabel && (!threadOpen || !showEngineeringControls);
  const canExitReview =
    draft || (context && (discussion || continuation === context));
  const showPermissions =
    (discussionOnly && !showFirstStory) ||
    context?.batchId ||
    showEngineeringControls;
  const showControls =
    showFocus || canDismissStoryFocus || canExitReview || showPermissions;
  return (
    <ExternalThreadProvider
      adapter={adapter}
      dataPartNames={historyVisible ? undefined : modelingDataNames}
    >
      <ComposerStage renderStage={renderStage}>
        <div
          role="region"
          aria-label="AI 指令"
          data-region="editor-ai-composer"
          ref={surfaces.commandBarRef}
          className={cn(
            '@container/composer relative mx-auto flex w-full min-w-0 flex-col',
            threadOpen && 'h-full min-h-0',
          )}
        >
          <div
            className={cn(
              'flex min-w-0 flex-col',
              threadOpen ? 'min-h-36 flex-1' : 'shrink-0',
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
              {hasOpenedThread && (
                <CanvasConversationDock
                  id={`${panelId}-body`}
                  inline
                  ref={dockRef}
                  session={{
                    hasMessages: messages.length > 0,
                    onClose: () => {
                      closeEml();
                      scope.onSourceFilter();
                      modeling.closeCanvasAi();
                    },
                    content: showEml ? (
                      <EmlEditor
                        chat={chat}
                        readOnly={!canEditEml}
                        program={program}
                        setProgram={setProgram}
                        close={closeEml}
                      />
                    ) : (
                      <Thread
                        scrollToBottomOnRunStart
                        components={{
                          canReloadMessage: () => false,
                          canShowAssistantActions: (id) =>
                            historyVisible || !!chat.turns.get(id)?.answer,
                          renderUserMessageAction: () => null,
                          Welcome:
                            blankModel ||
                            history.loading ||
                            history.error ||
                            !scope.connected ||
                            chat.startFailure ||
                            chat.error
                              ? null
                              : ConversationWelcome,
                          ...(!historyVisible &&
                            modelingRenderers(
                              chat,
                              showEngineeringControls,
                              canEditEml && program && chat.sameSelection
                                ? openEml
                                : undefined,
                            )),
                          renderThreadFooter: () => (
                            <>
                              {!historyVisible && chat.businessEdit && (
                                <BusinessEditSuggestion
                                  key={chat.businessEdit.turnId}
                                  chat={chat}
                                  focusLabel={focusLabel}
                                  disabled={
                                    sendDisabled ||
                                    storyFocusCleared ||
                                    (!!readingDiscussion &&
                                      !sameReviewSelection(
                                        readingDiscussion.selection,
                                        chat.businessEdit.selection,
                                      ))
                                  }
                                />
                              )}
                              {!historyVisible &&
                                retainQuestion &&
                                chat.task?.mode === 'R' &&
                                !chat.task.context &&
                                !chat.active?.blocked &&
                                chat.canContinue &&
                                chat.active?.finished?.unresolved?.length ===
                                  1 && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="xs"
                                    onClick={async () => {
                                      const question =
                                        chat.active?.finished?.unresolved?.[0];
                                      if (
                                        question &&
                                        (await retainQuestion(
                                          question,
                                          chat.task?.selection,
                                          chat.task?.sourceField,
                                        ))
                                      )
                                        toast.success('已保留到本机收件箱。');
                                    }}
                                  >
                                    保留为业务线索
                                  </Button>
                                )}
                              {historyVisible && history.loading && (
                                <p className="text-xs text-muted-foreground">
                                  正在读取历史会话…
                                </p>
                              )}
                              {historyVisible && history.error && (
                                <p
                                  role="alert"
                                  className="text-sm text-destructive"
                                >
                                  {history.error}
                                </p>
                              )}
                              {historyVisible && archive.length > 0 && (
                                <p
                                  role="note"
                                  className="px-2 py-2 text-xs text-muted-foreground"
                                >
                                  旧会话仅供查阅，不带入新任务
                                  {historyTruncated ? '（部分内容已截断）' : ''}
                                  。
                                </p>
                              )}
                              {!scope.connected && (
                                <p role="alert">
                                  运行时不可用；不会重发原请求。
                                </p>
                              )}
                              <TaskStartFailure chat={chat} />
                              {chat.error && (
                                <p
                                  role="alert"
                                  className="text-sm text-destructive"
                                >
                                  {chat.error}
                                </p>
                              )}
                            </>
                          ),
                        }}
                      />
                    ),
                  }}
                  headerActions={
                    <>
                      {scope.onReturn && (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setFocused(false);
                            scope.onReturn?.();
                          }}
                        >
                          返回原选区
                        </Button>
                      )}
                      {(chat.busy || chat.proposal) && (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={!online || chat.deciding}
                          onClick={chat.cancel}
                        >
                          {chat.busy && <Square aria-hidden />}
                          {chat.busy ? '停止任务' : '取消任务'}
                        </Button>
                      )}
                      {chat.task && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label="会话菜单"
                              title="会话菜单"
                            >
                              <MoreHorizontal aria-hidden />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {archive.length > 0 && (
                              <DropdownMenuItem
                                disabled={chat.busy || !!chat.proposal}
                                onSelect={() => {
                                  closeEml();
                                  setShowHistory(!showHistory);
                                }}
                              >
                                <History aria-hidden />
                                {showHistory ? '返回当前对话' : '历史会话'}
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              disabled={chat.unavailable}
                              onSelect={reset}
                            >
                              <SquarePen aria-hidden />
                              新对话
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </>
                  }
                  focusLabel={
                    showEngineeringControls ? shownFocusLabel : undefined
                  }
                  whatIf={chat.active?.rehearsals.at(-1)?.mode === 'what_if'}
                  busy={chat.busy}
                  activity={chat.activity ? '' : '正在准备核对…'}
                  focused={focused}
                  onToggleFocus={() => setFocused(!focused)}
                />
              )}
            </div>
          </div>
          <div
            className={cn(
              'w-full min-w-0 shrink-0 rounded-2xl border border-input bg-surface focus-within:border-primary focus-within:ring-1 focus-within:ring-ring',
              surfaces.canvasLens === 'engineering' && 'border-dev-border',
            )}
          >
            {!threadOpen && (chat.busy || chat.proposal) && (
              <Button
                size="xs"
                variant="ghost"
                onClick={modeling.expandConversation}
              >
                {chat.proposal
                  ? '有修改待确认'
                  : (chat.activity ?? '正在准备核对…')}
              </Button>
            )}
            <DraftSync
              root={surfaces.commandBarRef}
              assumptionKey={assumption && composerScope}
              offer={offer}
              applied={draft ?? acceptedAnswer}
              blocked={blocked}
              title={
                modeling.draftOffer
                  ? '输入框已有内容，是否用新草稿替换原文？'
                  : chat.supplementDraft
                    ? '输入框已有内容，是否用候选回答替换原文？'
                    : '输入框已有内容，是否用原请求替换原文？'
              }
              onKeep={() => {
                if (modeling.draftOffer) modeling.discardDraftOffer();
                else chat.discardInputOffer();
              }}
              onApply={() => {
                if (modeling.draftOffer) {
                  if (!modeling.acceptDraftOffer()) {
                    modeling.discardDraftOffer();
                    toast.error('草稿未填入，也未发送。请核对后重新生成。');
                    return false;
                  }
                  chat.discardInputOffer();
                  chat.dismissReview();
                  setEditPermission(
                    showEngineeringControls && modeling.draftOffer.mode === 'W'
                      ? modeling.draftOffer
                      : undefined,
                  );
                  setMode(
                    showEngineeringControls ||
                      modeling.draftOffer.context?.batchId
                      ? modeling.draftOffer.mode
                      : 'R',
                  );
                } else {
                  if (draft) modeling.discardComposerDraft();
                  setAcceptedAnswerId(answer?.id);
                }
                return true;
              }}
            />
            {showBusinessMode && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 px-2 pt-1.5">
                <ToggleGroup
                  aria-label="对话模式"
                  role="radiogroup"
                  type="single"
                  disabled={
                    chat.busy ||
                    chat.deciding ||
                    !!chat.proposal ||
                    !!offer ||
                    blocked
                  }
                  value={sendMode}
                  onValueChange={(value) => {
                    if (value === 'R' || value === 'W') changeMode(value);
                  }}
                >
                  <ToggleGroupItem type="button" value="R">
                    先讨论
                  </ToggleGroupItem>
                  <ToggleGroupItem type="button" value="W">
                    提出修改
                  </ToggleGroupItem>
                </ToggleGroup>
                <span
                  id={permissionId}
                  className="text-xs text-muted-foreground"
                  role="status"
                >
                  {sendMode === 'W' ? '仍需核对变更' : '只读'}
                </span>
              </div>
            )}
            <div
              data-slot="editor-ai-input-row"
              className="flex min-h-11 min-w-0 items-center gap-1.5 py-1.5 pr-1.5 pl-3"
            >
              {!threadOpen && (
                <Sparkles
                  aria-hidden
                  className="size-4 shrink-0 text-primary"
                />
              )}
              <MaterialPicker />
              <BusinessComposer
                compact
                expanded={threadOpen}
                formLabel="AI 指令"
                aria-label="业务场景"
                aria-describedby={hasPermissionHint ? permissionId : undefined}
                sendLabel={discussion ? '仅发送问题' : '发送'}
                sendDisabled={sendDisabled || showEml}
                data-canvas-composer=""
                placeholder={
                  assumption
                    ? '提问，或写下确定的新口径后选择「按此修订」'
                    : '继续讲，或者告诉我哪里不对…'
                }
                disabled={blocked}
                onFocus={() => {
                  closeEml();
                  modeling.openCanvasAi();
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
                    onClick={modeling.expandConversation}
                  >
                    <MessageSquare size={14} aria-hidden="true" />
                  </Button>
                }
              />
            </div>
            {showFirstStory && (
              <div className="flex flex-wrap items-center gap-1.5 px-3 pb-1.5">
                <StartBusinessDraft
                  disabled={sendDisabled || !intakeReady}
                  request={sendIntake}
                  selectedSource={selectedSource}
                />
                <span
                  id={permissionId}
                  className="text-xs text-muted-foreground"
                >
                  先讨论只读。两种操作都会把原文发送给 AI。
                </span>
              </div>
            )}
            <IntakeSourceSync
              root={state.project.rootPath}
              prompt={initialPrompt}
              action={intakeAction}
              ready={!sendDisabled && intakeReady && (!ai || !!ai.status)}
              request={sendIntake}
              onText={onSourceText}
              cancelAuto={
                !navigator.onLine ||
                !!ai?.readError ||
                (!!ai?.status && !aiConfigured)
              }
              onSent={() => modeling.completeComposerDraft()}
            />
            {showControls && (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-2 pb-1.5">
                {canEditEml && !showEml && (
                  <ModelingTools
                    unavailable={chat.unavailable}
                    openEml={openEml}
                  />
                )}
                {showFocus && (
                  <span
                    className="max-w-full rounded-full bg-accent px-2 py-0.5 text-xs font-medium break-words text-primary"
                    role={context ? 'status' : undefined}
                  >
                    {shownFocusLabel}
                  </span>
                )}
                {canDismissStoryFocus && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={chat.busy || chat.deciding || !!chat.proposal}
                    onClick={() => {
                      chat.discardBusinessEdit();
                      setStoryFocusCleared(true);
                    }}
                  >
                    退出故事焦点
                  </Button>
                )}
                {canExitReview && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={chat.busy || chat.deciding || !!chat.proposal}
                    onClick={() => clearReview(true)}
                  >
                    退出审阅
                  </Button>
                )}
                {showPermissions && (
                  <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
                    {assumption && review.subject && (
                      <ApplyAssumptionCorrection
                        key={composerScope}
                        currentChoice={assumption.currentChoice}
                        disabled={sendDisabled}
                        apply={(choice) =>
                          review.subject
                            ? review.applyAssumption(
                                review.subject,
                                assumption,
                                choice,
                              )
                            : Promise.resolve(false)
                        }
                      />
                    )}
                    {discussionOnly || context?.batchId ? (
                      <span
                        id={permissionId}
                        className="text-xs text-muted-foreground"
                      >
                        {discussionOnly
                          ? '仅讨论，不修改模型'
                          : '发送后按原始意见修订'}
                      </span>
                    ) : (
                      <ToggleGroup
                        className="shrink-0"
                        aria-label="对话模式"
                        role="radiogroup"
                        type="single"
                        disabled={chat.busy || chat.deciding || !!chat.proposal}
                        value={sendMode}
                        onValueChange={(value) => {
                          if (value === 'R' || value === 'W') changeMode(value);
                        }}
                      >
                        <ToggleGroupItem
                          type="button"
                          value="R"
                          title="仅讨论，不修改模型"
                        >
                          仅讨论
                        </ToggleGroupItem>
                        <ToggleGroupItem
                          type="button"
                          value="W"
                          title="允许提出模型修改"
                        >
                          编辑模型
                        </ToggleGroupItem>
                      </ToggleGroup>
                    )}
                    {ai && aiConfigured && showEngineeringControls && (
                      <AiModelStatusPill size="xs" />
                    )}
                  </div>
                )}
              </div>
            )}
            {ai && !aiConfigured && (
              <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
                <span role="status">
                  {ai.readError
                    ? '未能读取 AI 配置。'
                    : ai.status
                      ? '配置后可发送消息。'
                      : '正在读取 AI 配置…'}
                  {canEditEml && !chat.unavailable && '仍可编辑 EML 工作稿。'}
                </span>
                {ai.readError && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={ai.retry}
                  >
                    重新读取
                  </Button>
                )}
                {(ai.readError || ai.status) && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={ai.openSettings}
                  >
                    配置 AI
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </ComposerStage>
    </ExternalThreadProvider>
  );
};

function ApplyAssumptionCorrection({
  currentChoice,
  disabled,
  apply,
}: {
  currentChoice: string;
  disabled: boolean;
  apply: (choice: string) => Promise<boolean>;
}) {
  const aui = useAui();
  const [feedback, setFeedback] = useState<'pending' | 'missing' | 'failed'>();
  const pending = useRef(false);
  const submit = async () => {
    if (disabled || pending.current) return;
    const composer = aui.composer();
    const choice = composer.getState().text.trim();
    if (!choice || choice === currentChoice || choice.length > 65000) {
      setFeedback('missing');
      return;
    }
    pending.current = true;
    setFeedback('pending');
    composer.setText('');
    try {
      setFeedback((await apply(choice)) ? undefined : 'failed');
    } catch {
      setFeedback('failed');
    } finally {
      pending.current = false;
    }
  };
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={disabled || feedback === 'pending'}
        onClick={() => void submit()}
      >
        按此修订
      </Button>
      {feedback === 'pending' && (
        <span role="status" className="text-xs text-muted-foreground">
          正在修订，保存后才会更新口径。
        </span>
      )}
      {(feedback === 'missing' || feedback === 'failed') && (
        <span role="alert" className="text-xs text-destructive">
          {feedback === 'missing'
            ? '请先写下确定的新业务口径。'
            : '未能确认保存，请核对模型与对话。'}
        </span>
      )}
    </>
  );
}

function BusinessComposer(props: React.ComponentProps<typeof ThreadComposer>) {
  const text = useAuiState((s) => s.composer.text);
  const error = sourceLimitError(text);
  return (
    <ThreadComposer
      {...props}
      error={error}
      aria-invalid={!!error}
      sendDisabled={props.sendDisabled || !!error}
    />
  );
}

function MaterialPicker() {
  const aui = useAui();
  const inputRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!files.length || reading) return;
    setReading(true);
    try {
      const material = await readIngestionFile(files);
      const current = aui.composer().getState().text;
      aui
        .composer()
        .setText(
          current.trim()
            ? `${current}\n\n${material.content}`
            : material.content,
        );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : '无法读取资料。请确认格式和大小。',
      );
    } finally {
      setReading(false);
    }
  }
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={ingestionFileAccept}
        className="sr-only"
        onChange={(event) => void choose(event)}
      />
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={reading}
        onClick={() => inputRef.current?.click()}
      >
        添加资料
      </Button>
    </>
  );
}

function StartBusinessDraft({
  disabled,
  request,
  selectedSource,
}: {
  disabled: boolean;
  request: SendIntake;
  selectedSource?: string;
}) {
  const aui = useAui();
  const overLimit = useAuiState(
    (s) => s.composer.text.trim().length > sourceLimit,
  );
  async function send(mode: Mode) {
    const composer = aui.composer();
    const text = composer.getState().text;
    if (!text.trim() && !selectedSource) {
      toast.info(
        mode === 'R' ? '请先写下想讨论的问题。' : '请先写下原话或添加资料。',
      );
      return;
    }
    if ((await request(text, mode)) && composer.getState().text === text)
      composer.setText('');
  }
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={disabled || overLimit}
        onClick={() => send('R')}
      >
        先讨论
      </Button>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={disabled || overLimit}
        onClick={() => send('W')}
      >
        生成第一版故事
      </Button>
    </>
  );
}

function ConversationWelcome() {
  return <p className="px-2 text-sm text-muted-foreground">想了解哪一步？</p>;
}
