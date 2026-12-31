import { useId } from 'react';
import { CodeXml, Plus, X } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@evidence/desktop-ui-kit';
import type { ModelingConversationState } from './useModelingConversation';

export function ModelingTools({
  unavailable,
  mode,
  openEml,
}: {
  unavailable: boolean;
  mode: ModelingConversationState['mode'];
  openEml: () => void;
}) {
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
        <DropdownMenuItem disabled={mode !== 'W'} onSelect={openEml}>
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

export function EmlEditor({
  chat,
  program,
  setProgram,
  close,
  readOnly,
}: {
  chat: ModelingConversationState;
  program: string;
  setProgram: (value: string) => void;
  close: () => void;
  readOnly: boolean;
}) {
  const id = useId();
  const disabled = chat.unavailable || readOnly || !program.trim();
  const previewDisabled = disabled || !chat.canPrecheckEml(program);
  const applyDisabled = disabled || !chat.canApplyEml(program);
  const restored = chat.emlRestored && !chat.emlPrechecked;
  function submit(intent: 'preview' | 'apply') {
    if (intent === 'preview' ? previewDisabled : applyDisabled) return;
    chat.begin({ kind: 'eml', program, intent });
  }
  return (
    <section
      aria-label="编辑工作稿"
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2 text-sm"
    >
      <div className="flex items-center justify-between gap-2 font-medium">
        <label htmlFor={id}>EML 工作稿</label>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="关闭工具"
          onClick={close}
        >
          <X aria-hidden />
        </Button>
      </div>
      <textarea
        id={id}
        maxLength={65536}
        spellCheck={false}
        readOnly={readOnly}
        value={program}
        onChange={(e) => setProgram(e.target.value)}
        className="min-h-16 w-full flex-1 resize-none rounded-lg border border-border bg-background p-2 font-mono text-xs"
      />
      {restored && (
        <p role="status" className="text-xs text-muted-foreground">
          {chat.scope.selection?.stepRef
            ? '已恢复这一步的工作稿。请重新预检。'
            : '已恢复未提交的工作稿。请重新预检。'}
        </p>
      )}
      {chat.emlNeedsFacts && (
        <p className="text-xs text-muted-foreground">
          请补齐工作稿中的业务依据，再重新预检。
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={previewDisabled}
          onClick={() => submit('preview')}
        >
          {restored ? '预检工作稿' : '预检（未保存）'}
        </Button>
        <Button
          size="sm"
          disabled={applyDisabled}
          onClick={() => submit('apply')}
        >
          申请提交
        </Button>
      </div>
    </section>
  );
}
