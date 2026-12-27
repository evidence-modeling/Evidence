import { ChevronUp, Pencil, Sparkles } from 'lucide-react';
import { Button, cn } from '@evidence/desktop-ui-kit';
import { useId, useState, type ReactNode, type RefObject } from 'react';
import {
  ExternalThreadProvider,
  ThreadFollowupSuggestions,
} from '@evidence/desktop-ui-chat';
import {
  useAgentThreadAdapter,
  type AgentThreadOptions,
} from '../../state/useAgentThreadAdapter';
import type { useTurnCheckpoints } from '../../state/useTurnCheckpoints';
import {
  EvidenceAgentThread,
  type EvidenceAgentThreadProps,
} from './EvidenceAgentThread';
import type { InlinePatchCardProps } from './InlinePatchCard';
import type { ModelingContext } from './ModelingProgressView';
import { ImportedSketch } from './AgentComposerImportedSketch';
import { AgentComposerInput } from './AgentComposerInput';
import {
  useAgentComposerReplies,
  type GuidedComposerActions,
} from './AgentComposerReplies';
import {
  useAgentComposerInput,
  type ComposerPrefill,
  type ComposerMode,
  type ComposerQuestion,
} from './useAgentComposerInput';
import { useAgentComposerViewport } from './useAgentComposerViewport';
import {
  useScopedAgentDrafts,
  type ScopedAgentDraftState,
} from './useScopedAgentDrafts';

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
  guided?: GuidedComposerActions;
  mode?: ComposerMode;
  readOnlyStoryScope?: string;
  onQuestion?: (id: string) => ComposerQuestion | undefined;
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
  const adapter = useAgentThreadAdapter(props);
  const { send, ...drafts } = useScopedAgentDrafts(
    scope,
    props.transientDraftScope,
    adapter.onNew,
  );
  return (
    <ExternalThreadProvider adapter={{ ...adapter, onNew: send }}>
      <ScopedAgentComposer {...props} {...drafts} />
    </ExternalThreadProvider>
  );
}

function ScopedAgentComposer(
  props: AgentComposerProps & ScopedAgentDraftState,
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
    startImportedSketch,
    ready,
    materialRejected,
    onMaterialRejectionChange,
    engineeringLens,
    error,
    renderDock,
  } = props;
  const { reviewScope, modelingContext, drafts } = props;
  const scope = reviewScope ?? props.draftScope;
  const glossaryMode = !!props.readOnlyQuestion;
  const panelId = useId();
  const input = useAgentComposerInput({
    scope,
    reviewScope,
    glossaryMode,
    agent,
    drafts,
    currentScope: props.currentScope,
    updateDraft: props.updateDraft,
    isMaterialRejected: props.isMaterialRejected,
    clearDrafts: props.clearDrafts,
    composerDraft: props.composerDraft,
    reviewDraft: props.reviewDraft,
    onReviewDraftEdit: props.onReviewDraftEdit,
    reviewCharacterLimit: props.reviewCharacterLimit,
    readOnlyMode,
    mode,
    readOnlyStoryScope,
    focusComposer,
    onEditingChange: props.onEditingChange,
    onDismissFocus: props.onDismissFocus,
    onQuestion: props.onQuestion,
  });
  const { text, composing, savedDraft, questions } = input;
  const guidedMode = !!guided && !mode;
  const clearViewport = useAgentComposerViewport({
    commandBarRef,
    threadOpen,
    scope,
    guidedMode,
    questions,
  });
  const [opened, setOpened] = useState(threadOpen);
  if (threadOpen && !opened) setOpened(true);
  const empty = emptyModel && !agent.messages.length;
  const placeholder = reviewScope
    ? '补充业务条件或询问依据…'
    : glossaryMode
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
  const {
    patch,
    ownedPatch,
    receipt,
    activity,
    latestProgress,
    compactToolGroup,
    submissionError,
    renderAssistantMessageFooter,
  } = useAgentComposerReplies({
    agent,
    checkpoints,
    modelingContext,
    error,
    glossaryMode,
    modelActionsBlocked,
    onOpenStory,
    guided,
    focusComposer,
    receiptDetails: props.receipt,
    previewHandlers: props.previewHandlers,
    onSelectFocus: props.onSelectFocus,
    renderFooter: props.renderAssistantMessageFooter,
    proposalDisabled:
      !!text ||
      composing ||
      materialRejected ||
      modelActionsBlocked ||
      agent.running ||
      props.aiConfigured === false,
    canConfirmProposal: input.canActOnEmptyDraft,
  });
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
                              onSelect={input.selectQuestion}
                            />
                          )}
                      </>
                    )}
                    renderAssistantMessageFooter={renderAssistantMessageFooter}
                    renderQuestionAction={(id) => {
                      const question = questions.get(id);
                      if (!question) return null;
                      return (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={agent.running || modelActionsBlocked}
                          onClick={() => input.editQuestion(question)}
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
                        input.replaceQuestion,
                      ),
                    clearDrafts: () => {
                      clearViewport();
                      input.clearInput();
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
        <AgentComposerInput
          threadOpen={threadOpen}
          engineeringLens={engineeringLens}
          panelId={panelId}
          glossaryMode={glossaryMode}
          sendLabel={props.sendLabel}
          placeholder={placeholder}
          disabled={modelActionsBlocked && !agent.running}
          rejectedFiles={{
            rejected: materialRejected,
            onChange: onMaterialRejectionChange,
          }}
          openCanvasAi={openCanvasAi}
          expandConversation={expandConversation}
          focusLabel={
            reviewScope || props.draftScope || activeFocus.kind !== 'canvas'
              ? label
              : undefined
          }
          reviewScope={reviewScope}
          referenceAction={props.referenceAction}
          mode={mode}
          readOnlyMode={readOnlyMode}
          running={agent.running}
          settings={settings}
          submissionError={submissionError}
          input={input}
        />
      </div>
    </>
  );
}
