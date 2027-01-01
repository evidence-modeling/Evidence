import {
  useId,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
  type SetStateAction,
} from 'react';
import { Paperclip, Sparkles } from 'lucide-react';
import {
  ariaShortcuts,
  Badge,
  Button,
  Card,
  commandKeys,
  Kbd,
  shortcutLabel,
  Textarea,
} from '@evidence/desktop-ui-kit';
import type {
  EvidenceProjectSummary,
  IntakeAction,
} from '@evidence/desktop-contracts/projects';
import { businessPresets } from '@evidence/model-core';
import { BusinessMatchPreview } from './BusinessMatchPreview';
import { ingestionFileAccept, readIngestionFile } from './readIngestionFile';
import { DEFAULT_PROJECT_NAME } from './projectLocation';
import { sourceLimitError } from '../../../businessSource';
import { LocalSourceStatus } from '../LocalSourceStatus';
import { SourceReplacement } from '../SourceReplacement';
import { useAiConfiguration } from '../../state/AiConfiguration';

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

function useDraftAction() {
  const ai = useAiConfiguration();
  const online = useSyncExternalStore(subscribeToConnection, isOnline);
  if (ai?.readError) return { kind: 'failed', retry: ai.retry } as const;
  if (!ai?.status) return { kind: 'loading' } as const;
  if (!online) return { kind: 'offline' } as const;
  if (ai.aiConfigured) return { kind: 'send' } as const;
  return {
    kind: 'configure',
    label: ai.status.notice ? '模型不可用' : '未配置 AI',
    open: ai.openSettings,
  } as const;
}

export function DashboardAiComposer({
  ref,
  disabled,
  shortcut,
  onCreated,
  onBusyChange,
}: {
  ref: Ref<ComposerHandle>;
  disabled: boolean;
  shortcut: string;
  onCreated: (project: EvidenceProjectSummary) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [content, setContent] = useState('');
  const [suggestion, setSuggestion] = useState<string>();
  const [fileName, setFileName] = useState<string>();
  const [example, setExample] = useState(false);
  const [busy, setBusy] = useState<'reading' | 'creating'>();
  const [error, setError] = useState<string>();
  const [examplesOpen, setExamplesOpen] = useState(false);
  const action = useDraftAction();
  const pending = useRef(false);
  const source = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const sourceId = useId();
  const sourceHintId = useId();
  const hasSource = Boolean(content.trim());
  const lengthError = sourceLimitError(content);
  const blocked = disabled || Boolean(busy);
  const loading = action.kind === 'loading';
  const willSend = action.kind === 'send';
  const canSubmit = !loading && !blocked && hasSource && !lengthError;
  const focus = () => source.current?.focus();

  const updateSource = (
    text: SetStateAction<string>,
    originName?: string,
    fromExample = false,
  ) => {
    setContent(text);
    setSuggestion(undefined);
    setFileName(originName);
    setExample(fromExample);
    setError(undefined);
  };
  const suggest = (text: string) => {
    if (blocked || pending.current) return;
    if (!hasSource) updateSource(text, undefined, true);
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
        (current) =>
          current.trim()
            ? `${current}\n\n${imported.content}`
            : imported.content,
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

  const submit = async (intakeAction: IntakeAction) => {
    if (
      !canSubmit ||
      pending.current ||
      (intakeAction !== 'bring' && !willSend)
    )
      return;
    pending.current = true;
    onBusyChange(true);
    setBusy('creating');
    setError(undefined);
    try {
      const result = await window.evidenceAPI.projects.startDraft({
        name: DEFAULT_PROJECT_NAME,
        initialPrompt: content,
        intakeAction,
        ...(fileName
          ? { source: { origin: 'material', material: { name: fileName } } }
          : example
            ? { source: { origin: 'example' } }
            : {}),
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
            void submit(willSend ? 'draft' : 'bring');
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <label
              id={`${sourceId}-label`}
              htmlFor={sourceId}
              className="text-sm font-semibold"
            >
              业务原文
            </label>
            <Kbd aria-hidden="true">
              {shortcutLabel(
                commandKeys.focusDashboardComposer[0],
                shortcut === '⌘',
              ).replace('⌘+', '⌘')}
            </Kbd>
            {action.kind === 'configure' && (
              <>
                <Badge variant="warning">{action.label}</Badge>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={blocked}
                  onClick={action.open}
                >
                  配置 AI
                </Button>
              </>
            )}
          </div>
          <Textarea
            ref={source}
            id={sourceId}
            name="business-source"
            aria-keyshortcuts={ariaShortcuts(
              commandKeys.focusDashboardComposer,
            )}
            aria-describedby={
              lengthError ? `${sourceHintId} ${sourceId}-length` : sourceHintId
            }
            aria-invalid={!!lengthError}
            value={content}
            readOnly={Boolean(busy)}
            disabled={disabled}
            className="min-h-28 resize-y bg-surface [@media(min-height:780px)]:min-h-36"
            placeholder="描述一次业务经历，或粘贴、拖入资料"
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
                if (canSubmit && !event.repeat)
                  event.currentTarget.form?.requestSubmit();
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
          {suggestion && (
            <SourceReplacement
              title="用新内容替换当前原文？"
              text={suggestion}
              disabled={blocked}
              onKeep={() => {
                setSuggestion(undefined);
                focus();
              }}
              onReplace={() => {
                updateSource(suggestion, undefined, true);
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
          <div className="flex flex-wrap items-center gap-2">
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
              aria-describedby={`${sourceId}-file`}
              onClick={() => picker.current?.click()}
            >
              <Paperclip aria-hidden="true" data-icon="inline-start" />
              添加资料
            </Button>
            <span
              id={`${sourceId}-file`}
              className="text-xs text-muted-foreground"
            >
              每次一个文件，≤ 20 MB
            </span>
            <LocalSourceStatus
              root={null}
              text={content}
              restore={updateSource}
            />
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {willSend && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canSubmit}
                  aria-describedby={sourceHintId}
                  onClick={() => void submit('discuss')}
                >
                  先讨论
                </Button>
              )}
              {action.kind === 'failed' && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={blocked}
                  aria-describedby={sourceHintId}
                  onClick={() => {
                    action.retry();
                    focus();
                  }}
                >
                  重新读取 AI 配置
                </Button>
              )}
              <Button
                type="submit"
                size="md"
                disabled={!canSubmit}
                loading={busy === 'creating'}
                aria-describedby={loading ? undefined : sourceHintId}
                aria-keyshortcuts={
                  loading
                    ? undefined
                    : shortcut === '⌘'
                      ? 'Meta+Enter'
                      : 'Control+Enter'
                }
              >
                {willSend && (
                  <Sparkles aria-hidden="true" data-icon="inline-start" />
                )}
                {loading ? (
                  <span id={sourceHintId} role="status">
                    正在读取 AI 配置…
                  </span>
                ) : willSend ? (
                  '整理成业务故事'
                ) : (
                  '带入工作台'
                )}
                {!loading && <span aria-hidden="true">{shortcut}↵</span>}
              </Button>
            </div>
          </div>
          {!loading && (
            <p
              id={sourceHintId}
              role="status"
              className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
            >
              {action.kind === 'failed' && (
                <span className="text-destructive">未能读取 AI 配置。</span>
              )}
              {action.kind === 'offline' && <Badge>当前离线</Badge>}
              {willSend
                ? '两种操作都会将原文发送给 AI 服务商。「先讨论」只读，不修改模型。'
                : '只带入输入框，不会发送给 AI。'}
              {action.kind === 'offline' && '恢复连接后可手动发送。'}
            </p>
          )}
        </form>
      </Card>
      <details onToggle={(event) => setExamplesOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer rounded-sm text-sm font-medium text-secondary-foreground focus-visible:outline-2 focus-visible:outline-ring">
          填入示例原文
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
