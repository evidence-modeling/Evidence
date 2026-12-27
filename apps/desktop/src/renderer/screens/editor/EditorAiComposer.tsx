import { MessageSquare, Sparkles } from 'lucide-react';
import {
  useEffect,
  useId,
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
  onMode,
}: {
  modeling: EditorModeling;
  onMode: (mode: Mode) => void;
}) {
  const aui = useAui();
  const draft = modeling.composerDraft;
  const applied = useRef<typeof draft>(undefined);
  useLayoutEffect(() => {
    if (!draft || applied.current === draft) return;
    applied.current = draft;
    const composer = aui.composer();
    if (composer.getState().text !== draft.text) composer.setText(draft.text);
    if (draft.mode) onMode(draft.mode);
  }, [aui, draft, onMode]);
  return null;
}

export const EditorAiComposer = ({
  focused,
  setFocused,
  state,
  surfaces,
  modeling,
  requestModelingPrompt,
  initialPrompt,
  startAiDraft = true,
  initialMode = 'R',
}: {
  focused: boolean;
  setFocused: (focused: boolean) => void;
  state: EditorSessionState;
  surfaces: EditorSurfaces;
  modeling: EditorModeling;
  requestModelingPrompt: (text: string, mode: Mode) => boolean;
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
  const messages = useMemo(
    () => historyMessages(history.sessions),
    [history.sessions],
  );
  const [mode, setMode] = useState<Mode>(initialMode);
  const modeRef = useRef<Mode>(initialMode);
  modeRef.current = mode;
  const aiConfigured = ai?.aiConfigured !== false;
  const online =
    state.runtimeConnected &&
    state.persistence.kind !== 'conflict' &&
    !state.reloadError;
  const blocked = modeling.modelActionsBlocked || !online;
  const request = useRef(requestModelingPrompt);
  request.current = requestModelingPrompt;
  const modelingRef = useRef(modeling);
  modelingRef.current = modeling;

  const adapter = useMemo<ExternalThreadAdapter>(
    () => ({
      messages,
      convertMessage: (message) => message,
      isRunning: false,
      isDisabled: blocked,
      isSendDisabled: blocked || !aiConfigured,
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
        if (!request.current(text, modeRef.current))
          throw new MessageNotSentError('当前无法发送建模任务。');
        modelingRef.current.completeComposerDraft();
      },
    }),
    [aiConfigured, blocked, messages],
  );

  const historyTruncated = history.sessions.some(
    (session) => session.truncated,
  );
  const focusLabel = (() => {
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
        ready={online && aiConfigured}
        initialMode={initialMode}
        request={requestModelingPrompt}
        onSent={() => modeling.completeComposerDraft()}
      />
      <DraftSync modeling={modeling} onMode={setMode} />
      <div
        role="region"
        aria-label="AI 指令"
        data-region="editor-ai-composer"
        ref={surfaces.commandBarRef}
        className={cn(
          'relative mx-auto flex w-full min-w-0 flex-col',
          threadOpen && 'h-full min-h-0',
        )}
      >
        {threadOpen && (
          <div className="flex min-h-32 min-w-0 flex-1 flex-col">
            <CanvasConversationDock
              id={panelId}
              inline
              ref={dockRef}
              session={{
                hasMessages: messages.length > 0,
                onClose: () => modeling.closeCanvasAi(),
                content:
                  history.loading && messages.length === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">
                      正在读取历史会话…
                    </p>
                  ) : history.error ? (
                    <p role="alert" className="p-3 text-sm text-destructive">
                      {history.error}
                    </p>
                  ) : messages.length > 0 ? (
                    <div className="flex min-h-0 flex-1 flex-col">
                      <Thread
                        components={{
                          canReloadMessage: () => false,
                          renderUserMessageAction: () => null,
                          renderThreadFooter: () => (
                            <p
                              role="note"
                              className="px-2 py-2 text-xs text-muted-foreground"
                            >
                              旧会话仅供查阅，不会作为新任务上下文
                              {historyTruncated ? '（部分内容已截断）' : ''}
                              。新的建模任务与批准在右侧「建模任务」面板完成。
                            </p>
                          ),
                        }}
                      />
                    </div>
                  ) : (
                    <p className="p-3 text-sm text-muted-foreground">
                      还没有历史会话。输入业务问题后会创建新的建模任务。
                    </p>
                  ),
              }}
              focusLabel={focusLabel}
              whatIf={false}
              busy={false}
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
              sendDisabled={blocked || !aiConfigured}
              data-canvas-composer=""
              placeholder={
                threadOpen
                  ? '询问当前故事、原件或业务规则…'
                  : '输入业务流程、核心单据或角色，例如：采购订单分批收货与对账…'
              }
              disabled={blocked}
              onFocus={modeling.openCanvasAi}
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
            {focusLabel && (
              <span className="max-w-40 truncate rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-primary">
                {focusLabel}
              </span>
            )}
            <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
              <ToggleGroup
                className="shrink-0"
                aria-label="对话模式"
                role="radiogroup"
                type="single"
                value={mode}
                onValueChange={(value) => {
                  if (value === 'R' || value === 'W') setMode(value);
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
                  title="允许通过建模任务修改模型"
                >
                  编辑模型
                </ToggleGroupItem>
              </ToggleGroup>
              {ai && <AiModelStatusPill size="xs" />}
            </div>
          </div>
          {!aiConfigured && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
              <span>配置 AI 模型后即可开始建模任务。</span>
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
