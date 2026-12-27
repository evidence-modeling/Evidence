import { MessageSquare, Sparkles, X } from 'lucide-react';
import {
  Button,
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from '@evidence/desktop-ui-kit';
import { useId, type ReactNode, type ComponentProps } from 'react';
import { DraftRestore, ThreadComposer } from '@evidence/desktop-ui-chat';
import type {
  AgentComposerInputBindings,
  ComposerMode,
} from './useAgentComposerInput';

interface AgentComposerInputProps {
  threadOpen: boolean;
  engineeringLens?: boolean;
  panelId: string;
  glossaryMode: boolean;
  sendLabel?: string;
  placeholder: string;
  disabled: boolean;
  rejectedFiles: ComponentProps<typeof ThreadComposer>['rejectedFiles'];
  openCanvasAi: () => void;
  expandConversation: () => void;
  focusLabel?: string;
  reviewScope?: string;
  referenceAction?: ReactNode;
  mode?: Pick<ComposerMode, 'label' | 'unavailable'>;
  readOnlyMode?: boolean;
  running: boolean;
  settings?: ReactNode;
  submissionError: string | null;
  input: AgentComposerInputBindings;
}

export function AgentComposerInput({
  threadOpen,
  engineeringLens,
  panelId,
  glossaryMode,
  sendLabel,
  placeholder,
  disabled,
  rejectedFiles,
  openCanvasAi,
  expandConversation,
  focusLabel,
  reviewScope,
  referenceAction,
  mode,
  readOnlyMode,
  running,
  settings,
  submissionError,
  input,
}: AgentComposerInputProps) {
  const hintId = useId();
  const modeHintId = useId();
  const {
    composing,
    needsWriteMode,
    modeHint,
    characterLimit,
    characterCount,
    overLimit,
    savedDraft,
  } = input;
  return (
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
          aria-label={glossaryMode ? '词典提问' : '业务场景'}
          aria-describedby={
            [threadOpen && hintId, modeHint && modeHintId]
              .filter(Boolean)
              .join(' ') || undefined
          }
          sendLabel={sendLabel}
          sendDisabled={needsWriteMode || !!mode?.unavailable}
          characterLimit={characterLimit}
          rejectedFiles={rejectedFiles}
          aria-keyshortcuts="/ Meta+L Control+L"
          data-canvas-composer=""
          placeholder={placeholder}
          disabled={disabled}
          onCompositionStart={() => input.setComposing(true)}
          onCompositionEnd={() => input.setComposing(false)}
          onFocus={openCanvasAi}
          onChange={(event) => input.changeText(event.currentTarget.value)}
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
        {focusLabel !== undefined && (
          <div className="flex min-h-6 max-w-[38%] min-w-0 shrink-0 items-center rounded-full bg-accent text-xs font-medium text-primary">
            <span title={focusLabel} className="max-w-40 truncate px-2">
              {focusLabel}
            </span>
            {input.dismissFocus && (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className={cn('shrink-0', !threadOpen && '-ms-1')}
                aria-label={
                  reviewScope
                    ? '退出审阅讨论'
                    : glossaryMode
                      ? '取消词典提问'
                      : '移除对话对象'
                }
                onClick={input.dismissFocus}
              >
                <X size={12} aria-hidden="true" />
              </Button>
            )}
          </div>
        )}

        {referenceAction}
        <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1 empty:hidden">
          {mode && (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <ToggleGroup
                className="shrink-0"
                aria-label="对话模式"
                role="radiogroup"
                type="single"
                value={readOnlyMode ? 'question' : 'modeling'}
                disabled={running || composing}
                onValueChange={input.changeMode}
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
                  disabled={running}
                  onClick={input.switchToWriteMode}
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
          onRestore={input.restoreSaved}
          onDiscard={input.discardSaved}
        />
      )}
      {submissionError && (
        <p role="alert" className="px-3 pb-2 text-xs text-destructive">
          {submissionError}
        </p>
      )}
    </div>
  );
}
