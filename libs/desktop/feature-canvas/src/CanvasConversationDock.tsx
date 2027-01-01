import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Badge,
  Button,
  KbdChord,
  cn,
} from '@evidence/desktop-ui-kit';
import { Bot, ChevronDown, Maximize2, Minimize2, Trash2 } from 'lucide-react';
import { useRef, type ReactNode, type RefObject } from 'react';

export interface CanvasAiControls {
  hasMessages: boolean;
  hasDrafts?: boolean;
  onClose: () => void;
  onClear?: () => void;
  content: ReactNode;
}

export function CanvasConversationDock({
  id,
  inline = false,
  ref,
  session,
  focusLabel,
  headerActions,
  context,
  whatIf,
  busy,
  activity,
  focused,
  onToggleFocus,
}: {
  id: string;
  inline?: boolean;
  ref: RefObject<HTMLElement | null>;
  session: CanvasAiControls;
  focusLabel?: string;
  headerActions?: ReactNode;
  context?: ReactNode;
  whatIf: boolean;
  busy: boolean;
  activity?: string;
  focused: boolean;
  onToggleFocus: () => void;
}) {
  const clearTriggerRef = useRef<HTMLButtonElement>(null);
  const hasContent = session.hasMessages || session.hasDrafts;
  const canClear = !busy && hasContent;
  const focusAction = focused ? '返回剧本' : '专注对话';
  return (
    <section
      id={id}
      ref={ref}
      aria-label="画布 AI 对话"
      tabIndex={-1}
      data-canvas-ai="dock"
      data-canvas-control=""
      data-evidence-capture-hide=""
      className={cn(
        '@container/dock pointer-events-auto flex min-h-0 flex-col bg-surface',
        inline ? 'flex-1' : 'rounded-xl border border-border shadow-hud',
      )}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border bg-background px-3 py-2">
        <div className="flex min-w-0 flex-[1_1_5rem] items-center gap-2">
          <h2 className="flex shrink-0 items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
            <Bot aria-hidden className="size-4 text-primary" />
            AI 对话
          </h2>
          {focusLabel && (
            <Badge
              variant={whatIf ? 'warning' : 'info'}
              className="min-w-0 shrink @max-sm/dock:sr-only"
              title={focusLabel}
            >
              <span className="truncate">{focusLabel}</span>
            </Badge>
          )}
        </div>
        <span
          role="status"
          title={busy ? activity : undefined}
          className="order-last w-full min-w-0 truncate text-xs text-primary empty:absolute @sm/dock:order-none @sm/dock:w-auto @sm/dock:max-w-40"
        >
          {busy ? (activity ?? '思考中…') : ''}
        </span>
        <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-1">
          {headerActions}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title={focusAction}
            onClick={onToggleFocus}
          >
            {focused ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
            <span className="@max-xs/dock:sr-only">{focusAction}</span>
          </Button>
          {session.onClear && (
            <AlertDialog>
              {hasContent && (
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    title="清空会话"
                    ref={clearTriggerRef}
                    disabled={busy}
                  >
                    <Trash2 aria-hidden />
                    <span className="@max-lg/dock:sr-only">清空会话</span>
                  </Button>
                </AlertDialogTrigger>
              )}
              <AlertDialogContent
                onCloseAutoFocus={(event) => {
                  if (clearTriggerRef.current?.matches(':enabled')) return;
                  event.preventDefault();
                  ref.current?.focus();
                }}
              >
                <AlertDialogHeader>
                  <AlertDialogTitle>清空会话？</AlertDialogTitle>
                  <AlertDialogDescription>
                    对话记录和未发送的草稿将被清空，且无法恢复。
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel asChild>
                    <Button variant="outline">取消</Button>
                  </AlertDialogCancel>
                  <AlertDialogAction asChild>
                    <Button
                      variant="destructive"
                      disabled={!canClear}
                      onClick={session.onClear}
                    >
                      确认清空
                    </Button>
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title="收起"
            aria-label="收起对话"
            className="bg-muted"
            onClick={session.onClose}
          >
            <ChevronDown aria-hidden />
            收起
            <span aria-hidden className="@max-lg/dock:hidden">
              <KbdChord chord="Esc" />
            </span>
          </Button>
        </div>
      </div>
      {context}
      {session.content}
    </section>
  );
}
