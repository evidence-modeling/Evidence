import { useId, useState } from 'react';
import { CodeXml, FlaskConical, ListChecks, Play, Plus, X } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@evidence/desktop-ui-kit';
import type { ModelingConversationState } from './useModelingConversation';

export type Tool = 'eml' | 'what_if';

export function StoryRehearsalMenuItems({
  chat,
  openWhatIf,
}: {
  chat: ModelingConversationState;
  openWhatIf: () => void;
}) {
  const {
    scope: { selection, steps, readingSelection, sourceTitle },
    rehearsalUnavailable,
    begin,
  } = chat;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={rehearsalUnavailable || !selection || !steps.length}
        onClick={() => begin({ kind: 'replay' }, 'R')}
      >
        <Play aria-hidden />
        回放当前选区
      </Button>
      {(sourceTitle ? readingSelection?.stepRef : selection?.stepRef) && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={rehearsalUnavailable}
          onClick={() => begin({ kind: 'replay', wholeFlow: true }, 'R')}
        >
          <ListChecks aria-hidden />
          回放全流程
        </Button>
      )}
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={
          rehearsalUnavailable ||
          !selection ||
          !steps.some((step) => step.canOmit)
        }
        onClick={openWhatIf}
      >
        <FlaskConical aria-hidden />
        假设推演
      </Button>
      {!selection && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          请先选择有可执行操作的故事。
        </p>
      )}
    </div>
  );
}

export function ModelingTools({
  chat,
  mode,
  openTool,
}: {
  chat: ModelingConversationState;
  mode: ModelingConversationState['mode'];
  openTool: (tool: Tool) => void;
}) {
  const {
    unavailable,
    rehearsalUnavailable,
    scope: { selection, steps, readingSelection, sourceTitle },
    begin,
  } = chat;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={unavailable}
        >
          <Plus aria-hidden />
          工具
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-60">
        <DropdownMenuItem
          disabled={rehearsalUnavailable || !selection || !steps.length}
          onSelect={() => begin({ kind: 'replay' }, mode)}
        >
          <Play aria-hidden />
          回放当前选区
        </DropdownMenuItem>
        {(sourceTitle ? readingSelection?.stepRef : selection?.stepRef) && (
          <DropdownMenuItem
            disabled={rehearsalUnavailable}
            onSelect={() => begin({ kind: 'replay', wholeFlow: true }, mode)}
          >
            <ListChecks aria-hidden />
            回放全流程
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={
            rehearsalUnavailable ||
            !selection ||
            !steps.some((step) => step.canOmit)
          }
          onSelect={() => openTool('what_if')}
        >
          <FlaskConical aria-hidden />
          假设推演
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={mode !== 'W'}
          onSelect={() => openTool('eml')}
        >
          <CodeXml aria-hidden />
          EML 工作稿
          {mode !== 'W' && (
            <span aria-hidden className="ml-auto text-xs">
              需编辑模型
            </span>
          )}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function StoryWhatIfEditor({
  chat,
  close,
}: {
  chat: ModelingConversationState;
  close: () => void;
}) {
  return (
    <ToolEditor
      chat={chat}
      tool="what_if"
      program=""
      setProgram={() => undefined}
      close={close}
      readOnly
    />
  );
}

export function ToolEditor({
  chat,
  tool,
  program,
  setProgram,
  close,
  readOnly = false,
}: {
  chat: ModelingConversationState;
  tool: Tool;
  program: string;
  setProgram: (value: string) => void;
  close: () => void;
  readOnly?: boolean;
}) {
  const id = useId();
  const [omitted, setOmitted] = useState<string[]>([]);
  const {
    scope: { steps },
    unavailable,
    mode,
    begin,
  } = chat;
  const eml = tool === 'eml';
  const disabled =
    unavailable ||
    (eml ? readOnly || mode !== 'W' || !program.trim() : !omitted.length);
  const previewDisabled = disabled || !chat.canPrecheckEml(program);
  const restored = eml && chat.emlRestored && !chat.emlPrechecked;
  const applyDisabled = disabled || (eml && !chat.canApplyEml(program));
  function submit(intent: 'preview' | 'apply') {
    if (intent === 'preview' ? previewDisabled : applyDisabled) return;
    begin(
      eml
        ? { kind: 'eml', program, intent }
        : { kind: 'what_if', omit: omitted },
      readOnly ? 'R' : mode,
    );
  }
  return (
    <section
      aria-label={eml ? '编辑工作稿' : '假设推演'}
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2 text-sm"
    >
      <div className="flex items-center justify-between gap-2 font-medium">
        {eml ? (
          <label htmlFor={id}>EML 工作稿</label>
        ) : (
          <span>假设推演 · 不写回模型</span>
        )}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="关闭工具"
          onClick={close}
        >
          <X aria-hidden />
        </Button>
      </div>
      {eml ? (
        <textarea
          id={id}
          maxLength={65536}
          spellCheck={false}
          value={program}
          onChange={(e) => setProgram(e.target.value)}
          className="min-h-16 w-full flex-1 resize-none rounded-lg border border-border bg-background p-2 font-mono text-xs"
        />
      ) : (
        <fieldset className="min-h-16 flex-1 overflow-y-auto">
          <legend className="mb-1 text-xs text-muted-foreground">
            选择要暂时移除的凭证（最多 32 项）
          </legend>
          {steps
            .filter((step) => step.canOmit)
            .map(({ ref, sequence, label }, i) => (
              <label
                key={ref}
                htmlFor={`${id}-${i}`}
                className="flex items-baseline gap-2 py-1"
              >
                <input
                  id={`${id}-${i}`}
                  type="checkbox"
                  checked={omitted.includes(ref)}
                  disabled={omitted.length >= 32 && !omitted.includes(ref)}
                  onChange={(event) =>
                    setOmitted(
                      event.target.checked
                        ? [...omitted, ref]
                        : omitted.filter((item) => item !== ref),
                    )
                  }
                />
                {sequence}. {label}
              </label>
            ))}
        </fieldset>
      )}
      {restored && (
        <p role="status" className="text-xs text-muted-foreground">
          {chat.scope.selection?.stepRef
            ? '已恢复这一步的工作稿。请重新预检。'
            : '已恢复未提交的工作稿。请重新预检。'}
        </p>
      )}
      {eml && chat.emlNeedsFacts && (
        <p className="text-xs text-muted-foreground">
          请补齐工作稿中的业务依据，再重新预检。
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {eml && (
          <Button
            size="sm"
            variant="outline"
            disabled={previewDisabled}
            onClick={() => submit('preview')}
          >
            {restored ? '预检工作稿' : '预检（未保存）'}
          </Button>
        )}
        <Button
          size="sm"
          disabled={applyDisabled}
          onClick={() => submit('apply')}
        >
          {eml ? '申请提交' : '进行假设推演'}
        </Button>
      </div>
    </section>
  );
}
