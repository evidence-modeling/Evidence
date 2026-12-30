import {
  useId,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from 'react';
import { Paperclip, Sparkles } from 'lucide-react';
import { Button, Card, Textarea } from '@evidence/desktop-ui-kit';
import type { EvidenceProjectSummary } from '@evidence/desktop-contracts/projects';
import { businessPresets } from '@evidence/model-core';
import { BusinessMatchPreview } from './BusinessMatchPreview';
import { ingestionFileAccept, readIngestionFile } from './readIngestionFile';
import { DEFAULT_PROJECT_NAME } from './projectLocation';
import { sourceLimitError } from '../../../businessSource';
import { LocalSourceStatus } from '../LocalSourceStatus';
import { SourceReplacement } from '../SourceReplacement';

export interface ComposerHandle {
  focus: () => void;
  hasSource: () => boolean;
  suggest: (text: string) => void;
  loadFiles: (files: readonly File[]) => void;
}

const subscribeToConnection = (update: () => void) => {
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
};
const isOnline = () => navigator.onLine;

export function DashboardAiComposer({
  ref,
  disabled,
  aiConfigured,
  configureAi,
  shortcut,
  onCreated,
  onBusyChange,
}: {
  ref: Ref<ComposerHandle>;
  disabled: boolean;
  aiConfigured: boolean;
  configureAi?: { notice: string; open: () => void };
  shortcut: string;
  onCreated: (project: EvidenceProjectSummary) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [content, setContent] = useState('');
  const [suggestion, setSuggestion] = useState<string>();
  const [fileName, setFileName] = useState<string>();
  const [busy, setBusy] = useState<'reading' | 'creating'>();
  const [error, setError] = useState<string>();
  const [examplesOpen, setExamplesOpen] = useState(false);
  const online = useSyncExternalStore(subscribeToConnection, isOnline);
  const pending = useRef(false);
  const source = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const sourceId = useId();
  const sourceHintId = useId();
  const hasSource = Boolean(content.trim());
  const lengthError = sourceLimitError(content);
  const blocked = disabled || Boolean(busy);
  const willSend = online && aiConfigured;
  const localNotice = online ? (configureAi?.notice ?? '') : '当前离线。';
  const focus = () => source.current?.focus();

  const updateSource = (text: string, originName?: string) => {
    setContent(text);
    setSuggestion(undefined);
    setFileName(originName);
    setError(undefined);
  };
  const suggest = (text: string) => {
    if (blocked || pending.current) return;
    if (!hasSource) updateSource(text);
    else setSuggestion(text === content ? undefined : text);
    focus();
  };
  const loadFiles = async (files: readonly File[]) => {
    if (blocked || pending.current) return;
    pending.current = true;
    setBusy('reading');
    onBusyChange(true);
    setError(undefined);
    try {
      const imported = await readIngestionFile(files);
      updateSource(
        hasSource ? `${content}\n\n${imported.content}` : imported.content,
        imported.name,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法读取业务原文。');
    } finally {
      pending.current = false;
      setBusy(undefined);
      onBusyChange(false);
      focus();
    }
  };
  useImperativeHandle(ref, () => ({
    focus,
    hasSource: () => hasSource,
    suggest,
    loadFiles: (files) => void loadFiles(files),
  }));

  const submit = async () => {
    if (blocked || !hasSource || lengthError || pending.current) return;
    pending.current = true;
    onBusyChange(true);
    setBusy('creating');
    setError(undefined);
    try {
      const result = await window.evidenceAPI.projects.startDraft({
        name: DEFAULT_PROJECT_NAME,
        initialPrompt: content,
        startAiDraft: willSend,
      });
      if (!result.success) throw new Error(result.error);
      onCreated(result.project);
      updateSource('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法打开工作台。');
      focus();
    } finally {
      pending.current = false;
      setBusy(undefined);
      onBusyChange(false);
    }
  };

  return (
    <>
      <Card className="gap-0 rounded-xl p-0">
        <form
          aria-labelledby={`${sourceId}-label`}
          className="flex flex-col gap-3 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label
            id={`${sourceId}-label`}
            htmlFor={sourceId}
            className="text-sm font-semibold"
          >
            业务原文
          </label>
          <Textarea
            ref={source}
            id={sourceId}
            name="business-source"
            aria-describedby={
              lengthError ? `${sourceHintId} ${sourceId}-length` : sourceHintId
            }
            aria-invalid={!!lengthError}
            value={content}
            readOnly={Boolean(busy)}
            disabled={disabled}
            className="min-h-28 resize-y bg-surface [@media(min-height:780px)]:min-h-36"
            placeholder="用自己的话讲，也可以粘贴或拖入一份资料。"
            onChange={(event) =>
              updateSource(
                event.currentTarget.value,
                fileName && event.currentTarget.value.trim()
                  ? fileName
                  : undefined,
              )
            }
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                (event.metaKey || event.ctrlKey) &&
                !event.altKey &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                if (!event.repeat) event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          {fileName && (
            <p
              role="status"
              className="flex items-center gap-1.5 text-xs wrap-anywhere text-secondary-foreground"
            >
              <Paperclip aria-hidden="true" className="size-3.5 shrink-0" />
              已载入原文：{fileName}
            </p>
          )}
          {lengthError && (
            <p
              id={`${sourceId}-length`}
              role="alert"
              className="text-xs text-destructive"
            >
              {lengthError}
            </p>
          )}
          <LocalSourceStatus
            root={null}
            text={content}
            restore={updateSource}
          />
          {suggestion && (
            <SourceReplacement
              title="用示例替换当前原文？"
              text={suggestion}
              disabled={blocked}
              onKeep={() => {
                setSuggestion(undefined);
                focus();
              }}
              onReplace={() => {
                updateSource(suggestion);
                focus();
              }}
            />
          )}
          {busy && (
            <p role="status" className="text-xs text-muted-foreground">
              {busy === 'reading' ? '正在载入本地文件…' : '正在打开工作台…'}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="text-xs whitespace-pre-wrap wrap-anywhere text-destructive"
            >
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input
              type="file"
              ref={picker}
              accept={ingestionFileAccept}
              hidden
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = '';
                if (files.length) void loadFiles(files);
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={blocked}
              onClick={() => picker.current?.click()}
            >
              <Paperclip aria-hidden="true" data-icon="inline-start" />
              添加资料
            </Button>
            <Button
              type="submit"
              size="md"
              disabled={blocked || !hasSource || !!lengthError}
              loading={busy === 'creating'}
              aria-describedby={sourceHintId}
              aria-keyshortcuts={
                shortcut === '⌘' ? 'Meta+Enter' : 'Control+Enter'
              }
            >
              <Sparkles aria-hidden="true" data-icon="inline-start" />
              帮我整理
              <span aria-hidden="true">{shortcut}↵</span>
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p id={sourceHintId} className="text-xs text-muted-foreground">
              {willSend
                ? '点击「帮我整理」后，输入框中的原文会发送给已配置的 AI。'
                : `${localNotice}原文会带到工作台输入框，不会自动发送给 AI。`}
            </p>
            {configureAi && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={configureAi.open}
              >
                立即配置
              </Button>
            )}
          </div>
        </form>
      </Card>
      <details onToggle={(event) => setExamplesOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer rounded-sm text-sm font-medium text-secondary-foreground focus-visible:outline-2 focus-visible:outline-ring">
          看看例子
        </summary>
        <div className="flex flex-col gap-2 pt-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {businessPresets.map((preset) => (
              <Button
                key={preset.id}
                type="button"
                variant="outline"
                size="xs"
                disabled={blocked}
                onClick={() => suggest(preset.content)}
              >
                {preset.label}
              </Button>
            ))}
          </div>
          {examplesOpen && !lengthError && (
            <BusinessMatchPreview content={content} />
          )}
        </div>
      </details>
    </>
  );
}
