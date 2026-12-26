import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from 'react';
import { Paperclip, Sparkles } from 'lucide-react';
import {
  Button,
  Card,
  Input,
  Kbd,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
} from '@evidence/desktop-ui-kit';
import type {
  EvidenceProjectSummary,
  ModelingMode,
} from '@evidence/desktop-contracts/projects';
import { businessPresets } from '@evidence/model-core';
import { BusinessMatchPreview } from './BusinessMatchPreview';
import { ingestionFileAccept, readIngestionFile } from './readIngestionFile';
import { DEFAULT_PROJECT_NAME } from './projectLocation';

export interface ComposerHandle {
  focus: () => void;
  suggest: (text: string) => void;
  loadFiles: (files: readonly File[]) => void;
}

const modeLabels = {
  automatic: { title: '自动建模', submit: '开始建模' },
  rapid: { title: '快速起草', submit: '开始 AI 起草' },
  guided: { title: '引导式建模', submit: '开始引导' },
} satisfies Record<ModelingMode, { title: string; submit: string }>;

export function DashboardAiComposer({
  ref,
  canCollapse,
  disabled,
  aiConfigured,
  shortcut,
  onCreated,
  onBusyChange,
}: {
  ref: Ref<ComposerHandle>;
  canCollapse: boolean;
  disabled: boolean;
  aiConfigured: boolean;
  shortcut: string;
  onCreated: (project: EvidenceProjectSummary) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [collapsed, setCollapsed] = useState(true);
  const [content, setContent] = useState('');
  const [mode, setMode] = useState<ModelingMode>('automatic');
  const [suggestion, setSuggestion] = useState<string>();
  const [file, setFile] = useState<{ name: string; content: string }>();
  const [busy, setBusy] = useState<'reading' | 'creating'>();
  const [error, setError] = useState<string>();
  const pending = useRef(false);
  const requestFocus = useRef<'source' | 'expand'>(null);
  const source = useRef<HTMLTextAreaElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const sourceHintId = useId();
  const expanded = !canCollapse || !collapsed;
  const blocked = disabled || Boolean(busy);
  const canSubmit = !blocked && Boolean(content.trim());
  const focus = () => {
    if (expanded) source.current?.focus();
    else {
      requestFocus.current = 'source';
      setCollapsed(false);
    }
  };
  useLayoutEffect(() => {
    if (requestFocus.current === (expanded ? 'source' : 'expand')) {
      (expanded ? source : expandButton).current?.focus();
      requestFocus.current = null;
    }
  }, [expanded]);

  const updateSource = (text: string, origin?: typeof file) => {
    setContent(text);
    setSuggestion(undefined);
    setFile(origin);
    setError(undefined);
  };
  const loadFiles = async (files: readonly File[]) => {
    if (blocked || pending.current) return;
    focus();
    pending.current = true;
    setBusy('reading');
    setError(undefined);
    try {
      const imported = await readIngestionFile(files);
      updateSource(imported.content, imported);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法读取业务原文。');
    } finally {
      pending.current = false;
      setBusy(undefined);
      source.current?.focus();
    }
  };
  useImperativeHandle(ref, () => ({
    focus,
    suggest(text) {
      if (blocked || pending.current) return;
      if (!content.trim()) updateSource(text);
      else setSuggestion(text !== content ? text : undefined);
      focus();
    },
    loadFiles: (files) => void loadFiles(files),
  }));

  const submit = async () => {
    if (!canSubmit || pending.current) return;
    pending.current = true;
    onBusyChange(true);
    setBusy('creating');
    setCollapsed(false);
    setError(undefined);
    const api = window.evidenceAPI.projects;
    try {
      const result = await api.startDraft({
        name: DEFAULT_PROJECT_NAME,
        initialPrompt: content,
        startAiDraft: aiConfigured,
        modeling: {
          mode,
          ...(file &&
            content.trim() === file.content.trim() && { source: 'file' }),
        },
      });
      if (!result.success) throw new Error(result.error);
      onCreated(result.project);
      updateSource('');
      setMode('automatic');
      setCollapsed(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法创建并打开模型。');
    } finally {
      pending.current = false;
      setBusy(undefined);
      onBusyChange(false);
    }
  };

  const importButton = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={blocked}
      onClick={() => picker.current?.click()}
    >
      <Paperclip
        aria-hidden="true"
        className="size-3.5"
        data-icon="inline-start"
      />
      {expanded ? '选择或拖入文件' : '导入文件'}
    </Button>
  );
  const mark = (
    <span className="grid size-7 shrink-0 place-items-center rounded-md bg-accent text-primary">
      <Sparkles aria-hidden="true" className="size-4" />
    </span>
  );

  return (
    <Card className="gap-0 overflow-hidden rounded-xl p-0" aria-label="AI 建模">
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
      {!expanded ? (
        <div className="flex min-h-[52px] items-center gap-3 px-3 py-2">
          {mark}
          <Input
            readOnly
            disabled={blocked}
            aria-label="快速输入业务原文"
            className="min-w-0 flex-1 cursor-text border-none bg-transparent px-0 shadow-none"
            placeholder="讲一笔实际业务，粘贴合同或凭证，也可以直接提问…"
            onFocus={focus}
          />
          {importButton}
          <Button
            ref={expandButton}
            type="button"
            variant="outline"
            size="sm"
            disabled={blocked}
            onClick={focus}
          >
            展开 <Kbd aria-hidden="true">{shortcut}I</Kbd>
          </Button>
        </div>
      ) : (
        <form
          className="motion-safe:animate-surface-fade"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-col gap-2.5 p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              {mark}
              <h2 className="mr-auto text-sm font-semibold">
                从业务原文开始建模
              </h2>
              <span className="font-mono text-[11px] text-muted-foreground">
                .md / .txt / .docx
              </span>
              {importButton}
              {canCollapse && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={blocked}
                  onClick={() => {
                    requestFocus.current = 'expand';
                    setCollapsed(true);
                  }}
                >
                  收起
                </Button>
              )}
            </div>
            {file && (
              <p
                role="status"
                className="flex items-center gap-1.5 text-xs wrap-anywhere text-secondary-foreground"
              >
                <Paperclip aria-hidden="true" className="size-3.5 shrink-0" />
                已载入原文：{file.name}
              </p>
            )}
            <ToggleGroup
              aria-label="建模方式"
              role="radiogroup"
              type="single"
              value={mode}
              disabled={blocked}
              onValueChange={(value) => {
                if (
                  value === 'automatic' ||
                  value === 'rapid' ||
                  value === 'guided'
                )
                  setMode(value);
              }}
            >
              {Object.entries(modeLabels).map(([value, { title }]) => (
                <ToggleGroupItem key={value} type="button" value={value}>
                  {title}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Textarea
              ref={source}
              aria-label="业务原文"
              aria-describedby={sourceHintId}
              value={content}
              readOnly={Boolean(busy)}
              disabled={disabled}
              className="min-h-24 resize-y bg-surface [@media(min-height:800px)]:min-h-36"
              placeholder={
                '讲一笔实际经历、粘贴合同或凭证，也可以直接提问。\n可以把文件拖到窗口任意位置。'
              }
              onChange={(event) =>
                updateSource(event.currentTarget.value, file)
              }
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  (event.metaKey || event.ctrlKey) &&
                  !event.altKey &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  if (!event.repeat) event.currentTarget.form?.requestSubmit();
                }
              }}
            />
            {suggestion && (
              <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted p-2 text-xs">
                <p className="basis-full whitespace-pre-wrap">{suggestion}</p>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={blocked}
                  onClick={() => {
                    updateSource(suggestion);
                    focus();
                  }}
                >
                  替换原文
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={blocked}
                  onClick={() => {
                    setSuggestion(undefined);
                    focus();
                  }}
                >
                  保留原文
                </Button>
              </div>
            )}
            <BusinessMatchPreview content={content} />
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-muted-foreground">
                快速填入示例
              </span>
              {businessPresets.map((preset) => (
                <Button
                  key={preset.id}
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={blocked}
                  onClick={() => {
                    updateSource(preset.content);
                    source.current?.focus();
                  }}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
            {busy === 'reading' && (
              <p role="status" className="text-xs text-muted-foreground">
                正在载入本地文件…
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
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-3.5 py-2.5">
            <p id={sourceHintId} className="text-xs text-muted-foreground">
              {busy === 'reading'
                ? '正在读取业务材料…'
                : busy === 'creating'
                  ? '正在打开建模工作区…'
                  : !aiConfigured
                    ? '原文会带到画布，不会自动发送给 AI。'
                    : mode === 'guided'
                      ? '从一笔业务出发，逐步核对动作和凭证。'
                      : mode === 'rapid'
                        ? '从业务材料起草履约主线，标出待拍板事项与争议举证。'
                        : '材料直接起草，口述从事实开始，提问只读。'}
            </p>
            <Button
              type="submit"
              variant="default"
              size="md"
              disabled={!canSubmit}
              loading={busy === 'creating'}
              aria-keyshortcuts={
                shortcut === '⌘' ? 'Meta+Enter' : 'Control+Enter'
              }
            >
              <Sparkles
                aria-hidden="true"
                className="size-4"
                data-icon="inline-start"
              />
              {aiConfigured ? modeLabels[mode].submit : '打开草稿'}
              <span aria-hidden="true">{shortcut}↵</span>
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
