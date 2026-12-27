import {
  History,
  MessageSquare,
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
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from '@evidence/desktop-ui-kit';
import { CanvasConversationDock } from '@evidence/desktop-feature-canvas';
import {
  ExternalThreadProvider,
  MessageNotSentError,
  Thread,
  ThreadComposer,
  useAui,
  type ExternalThreadAdapter,
  type ThreadMessageLike,
} from '@evidence/desktop-ui-chat';
import { AiModelStatusPill } from '../../components/settings/AiModelStatusPill';
import { useAiConfiguration } from '../../state/AiConfiguration';
import { useModelingHistory } from '../../state/useModelingHistory';
import type { ModelingHistorySession } from '../../state/modelingHistoryTypes';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorModeling } from './useEditorModeling';

import {
  useModelingConversation,
  type ConversationScope,
} from './useModelingConversation';
import { ModelingConversation, ModelingProgress } from './ModelingConversation';
import { ModelingTools, ToolEditor, type Tool } from './ModelingTools';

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

function InitialPromptSync({
  prompt,
  autoStart,
  ready,
  initialMode,
  request,
  onSent,
}: {
  prompt?: string;
  autoStart: boolean;
  ready: boolean;
  initialMode: Mode;
  request: (text: string, mode: Mode) => boolean;
  onSent: () => void;
}) {
  const aui = useAui();
  const seeded = useRef(false);
  const pending = useRef(true);
  useEffect(() => {
    if (!prompt || seeded.current) return;
    seeded.current = true;
    const composer = aui.composer();
    if (!composer.getState().text) composer.setText(prompt);
    if (!autoStart) pending.current = false;
  }, [aui, prompt, autoStart]);
  useEffect(() => {
    if (!prompt || !autoStart || !ready || !pending.current) return;
    const timer = setTimeout(() => {
      pending.current = false;
      const composer = aui.composer();
      if (composer.getState().text !== prompt) return;
      if (request(prompt, initialMode) && composer.getState().text === prompt) {
        composer.setText('');
        onSent();
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [aui, prompt, autoStart, ready, initialMode, request, onSent]);
  return null;
}

function DraftSync({
  modeling,
  supplement,
  root,
  onMode,
}: {
  modeling: EditorModeling;
  supplement?: { id: string; text: string };
  root: EditorSurfaces['commandBarRef'];
  onMode: (mode: Mode) => void;
}) {
  const aui = useAui();
  const draft = modeling.composerDraft;
  const applied = useRef<typeof draft>(undefined);
  const activeSupplement = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const composer = aui.composer();
    if (draft && applied.current !== draft) {
      applied.current = draft;
      if (composer.getState().text !== draft.text) composer.setText(draft.text);
      if (draft.mode) onMode(draft.mode);
    } else if (
      !supplement &&
      activeSupplement.current &&
      composer.getState().text
    ) {
      // An edited supplement is still bound to the original question.
      composer.setText('');
    }
    if (supplement && activeSupplement.current !== supplement.id) {
      composer.setText(supplement.text);
      root.current
        ?.querySelector<HTMLElement>('[data-canvas-composer]')
        ?.focus({ preventScroll: true });
    }
    activeSupplement.current = supplement?.id;
  }, [aui, draft, onMode, root, supplement]);
  return null;
}

export const EditorAiComposer = ({
  focused,
  setFocused,
  state,
  surfaces,
  modeling,
  sendRef,
  scope,
  initialPrompt,
  startAiDraft = true,
  initialMode = 'R',
}: {
  focused: boolean;
  setFocused: (focused: boolean) => void;
  state: EditorSessionState;
  surfaces: EditorSurfaces;
  modeling: EditorModeling;
  sendRef: RefObject<((text: string, mode: Mode) => boolean) | null>;
  scope: ConversationScope;
  initialPrompt?: string;
  startAiDraft?: boolean;
  initialMode?: Mode;
}) => {
  const ai = useAiConfiguration();
  const panelId = useId();
  const dockRef = useRef<HTMLElement>(null);
  const { threadOpen } = modeling;
  const history = useModelingHistory(
    state.persistenceId,
    state.runtimeConnected,
  );
  const [tool, setTool] = useState<Tool>();
  const [program, setProgram] = useState('');
  const selectionKey = JSON.stringify([
    scope.selection?.flowId,
    scope.selection?.stepRef,
  ]);
  const [draftScope, setDraftScope] = useState(selectionKey);
  if (selectionKey !== draftScope) {
    setDraftScope(selectionKey);
    setTool(undefined);
    setProgram('');
  }
  const [showHistory, setShowHistory] = useState(false);
  const chat = useModelingConversation(scope, initialMode, () => {
    closeTool();
    setShowHistory(false);
    modeling.openCanvasAi();
  });
  const { mode, setMode } = chat;
  const blankModel =
    state.document.entities.length === 0 && state.document.stories.length === 0;
  const historyVisible =
    !chat.task || showHistory || (!chat.busy && !chat.messages.length);
  const archive = useMemo(
    () => historyMessages(history.sessions),
    [history.sessions],
  );
  const messages = historyVisible ? archive : chat.messages;
  const aiConfigured = ai?.aiConfigured !== false;
  const online = scope.connected;
  const blocked = modeling.modelActionsBlocked || !online;
  const sendDisabled = blocked || !aiConfigured || chat.unavailable;
  const requestModelingPrompt = (text: string, permission: Mode) => {
    const prompt = text.trim();
    return (
      !sendDisabled &&
      !!prompt &&
      prompt.length <= 65536 &&
      chat.begin({ kind: 'prompt', text: prompt }, permission)
    );
  };
  useImperativeHandle(sendRef, () => requestModelingPrompt);
  const current = useRef({ mode, modeling, requestModelingPrompt });
  current.current = { mode, modeling, requestModelingPrompt };
  function openTool(next: Tool) {
    modeling.openCanvasAi();
    setShowHistory(false);
    setTool(next);
  }
  function closeTool() {
    setTool(undefined);
  }
  function changeMode(value: Mode) {
    setMode(value);
    closeTool();
    setShowHistory(false);
  }
  function reset() {
    closeTool();
    setShowHistory(false);
    setProgram('');
    chat.reset();
  }
  const adapter = useMemo<ExternalThreadAdapter>(
    () => ({
      messages,
      convertMessage: (message) => message,
      isRunning: false,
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
        if (!current.current.requestModelingPrompt(text, current.current.mode))
          throw new MessageNotSentError('当前无法发送建模任务。');
        current.current.modeling.completeComposerDraft();
      },
    }),
    [aiConfigured, blocked, messages, sendDisabled],
  );

  const historyTruncated = history.sessions.some(
    (session) => session.truncated,
  );
  const focusLabel = (() => {
    const step =
      scope.selection?.stepRef &&
      scope.steps.find((item) => item.ref === scope.selection?.stepRef);
    if (step)
      return `${step.label} · 第 ${scope.stepNumber || step.sequence} 步`;
    const entityId =
      state.selection.kind === 'entities'
        ? state.selection.nodeIds[0]
        : state.selection.kind === 'relationship'
          ? state.selection.edgeId
          : undefined;
    if (entityId) return state.graph.getEntity(entityId)?.label;
    const flow = state.document.stories.find(
      ({ id }) => id === surfaces.selectedFlowId,
    );
    if (flow) return flow.title;
    return state.document.journeys?.find(
      ({ id }) => id === surfaces.selectedFlowId,
    )?.title;
  })();

  return (
    <ExternalThreadProvider adapter={adapter}>
      <InitialPromptSync
        prompt={initialPrompt}
        autoStart={startAiDraft}
        ready={!sendDisabled}
        initialMode={initialMode}
        request={requestModelingPrompt}
        onSent={() => modeling.completeComposerDraft()}
      />
      <DraftSync
        modeling={modeling}
        supplement={chat.supplementDraft}
        root={surfaces.commandBarRef}
        onMode={setMode}
      />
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
        {threadOpen && (
          <div className="flex min-h-36 min-w-0 flex-1 flex-col">
            <CanvasConversationDock
              id={panelId}
              inline
              ref={dockRef}
              session={{
                hasMessages: messages.length > 0,
                onClose: () => {
                  closeTool();
                  scope.onSourceFilter();
                  modeling.closeCanvasAi();
                },
                content: tool ? (
                  <ToolEditor
                    key={tool}
                    chat={chat}
                    tool={tool}
                    program={program}
                    setProgram={setProgram}
                    close={closeTool}
                  />
                ) : (
                  <Thread
                    components={{
                      canReloadMessage: () => false,
                      canShowAssistantActions: (id) =>
                        historyVisible || !!chat.turns.get(id)?.answer,
                      renderUserMessageAction: () => null,
                      Welcome: blankModel
                        ? BlankModelWelcome
                        : ConversationWelcome,
                      renderUserMessageHeader: (id) =>
                        !historyVisible && id === `user:${chat.latest}` ? (
                          <TurnStart key={id} />
                        ) : null,
                      renderAssistantMessageHeader: (id) =>
                        historyVisible ? null : (
                          <ModelingProgress
                            chat={chat}
                            id={id}
                            engineering={surfaces.canvasLens === 'engineering'}
                          />
                        ),
                      renderAssistantMessageFooter: (id) =>
                        historyVisible ? null : (
                          <ModelingConversation
                            engineering={surfaces.canvasLens === 'engineering'}
                            chat={chat}
                            id={id}
                            onEditDraft={
                              program && chat.mode === 'W' && chat.sameSelection
                                ? () => openTool('eml')
                                : undefined
                            }
                          />
                        ),
                      renderThreadFooter: () => (
                        <>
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
                              旧会话仅供查阅，不会作为新任务上下文
                              {historyTruncated ? '（部分内容已截断）' : ''}。
                            </p>
                          )}
                          {!scope.connected && (
                            <p role="alert">运行时不可用；不会重发原请求。</p>
                          )}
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
                  {chat.task && archive.length > 0 && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      disabled={chat.busy || !!chat.proposal}
                      aria-label={showHistory ? '返回当前对话' : '历史会话'}
                      title={showHistory ? '返回当前对话' : '历史会话'}
                      onClick={() => {
                        closeTool();
                        setShowHistory(!showHistory);
                      }}
                    >
                      <History aria-hidden />
                    </Button>
                  )}
                  {chat.task && (
                    <Button
                      aria-label="新对话"
                      title="新对话"
                      variant="ghost"
                      size="xs"
                      disabled={chat.unavailable}
                      onClick={reset}
                    >
                      <SquarePen aria-hidden />
                      <span className="@max-lg/dock:sr-only">新对话</span>
                    </Button>
                  )}
                </>
              }
              focusLabel={focusLabel}
              whatIf={chat.active?.rehearsals.at(-1)?.mode === 'what_if'}
              busy={chat.busy}
              activity={chat.activity ?? '正在准备核对…'}
              focused={focused}
              onToggleFocus={() => setFocused(!focused)}
            />
          </div>
        )}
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
              aria-label="业务场景"
              sendLabel="发送"
              characterLimit={65536}
              sendDisabled={sendDisabled || !!tool}
              data-canvas-composer=""
              placeholder={
                blankModel
                  ? '描述谁参与业务、做了什么、留下什么凭证…'
                  : threadOpen
                    ? '询问当前故事、原件或业务规则…'
                    : '描述业务流程、涉及的对象和希望修改的内容…'
              }
              disabled={blocked}
              onFocus={() => {
                closeTool();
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
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-2 pb-1.5">
            <ModelingTools chat={chat} openTool={openTool} />
            {focusLabel && (
              <span className="max-w-40 truncate @max-md/composer:sr-only rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-primary">
                {focusLabel}
              </span>
            )}
            <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
              <ToggleGroup
                className="shrink-0"
                aria-label="对话模式"
                role="radiogroup"
                type="single"
                disabled={chat.busy || chat.deciding || !!chat.proposal}
                value={mode}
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
              {ai && <AiModelStatusPill size="xs" />}
            </div>
          </div>
          {!aiConfigured && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
              <span>配置 AI 模型后即可提问，工具仍可使用。</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => ai?.openSettings()}
              >
                配置 AI 模型
              </Button>
            </div>
          )}
        </div>
      </div>
    </ExternalThreadProvider>
  );
};

// Reveal a newly submitted question without moving the surrounding canvas.
// The thread viewport handles subsequent content growth and manual scrolling.
function TurnStart() {
  const anchor = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = anchor.current;
    const viewport = element?.closest<HTMLElement>(
      '[data-slot="aui_thread-viewport"]',
    );
    if (!element || !viewport) return;
    // A new submission resumes following the latest turn, even if a previous
    // disclosure scrolled the reader away from the bottom.
    viewport.scrollTop = viewport.scrollHeight;
  }, []);
  return <span aria-hidden ref={anchor} className="block h-0" />;
}

function BlankModelWelcome() {
  return (
    <div className="space-y-1 px-2 text-sm">
      <p className="font-medium">从一件具体的业务开始</p>
      <p className="text-xs text-muted-foreground">
        「仅讨论」可以先梳理业务事实。选择「编辑模型」后，才能创建并保存对象和故事。
      </p>
    </div>
  );
}

function ConversationWelcome() {
  return (
    <div className="space-y-1 px-2 text-sm">
      <p className="font-medium">想核对哪一步？</p>
      <p className="text-xs text-muted-foreground">
        选中故事或凭证后提问，或从「工具」回放流程、推演不同结果。
      </p>
    </div>
  );
}
