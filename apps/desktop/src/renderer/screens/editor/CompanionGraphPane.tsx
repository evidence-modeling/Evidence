import type { ReactNode, RefObject } from 'react';
import {
  BookOpen,
  Crosshair,
  Maximize2,
  Minimize2,
  Network,
  ScanSearch,
  X,
} from 'lucide-react';
import {
  ariaShortcuts,
  commandKeys,
  Button,
  CATEGORY_TOKENS,
} from '@evidence/desktop-ui-kit';

const LEGEND = ['context', 'participant', 'role', 'evidence'] as const;

export function CompanionGraphPane({
  open,
  overlay,
  expanded,
  onToggleExpanded,
  blocked,
  closeOverlay,
  following,
  onFollowChange,
  changeLabel,
  onLocateChanges,
  stepIndex,
  stepCount,
  onClose,
  contentRef,
  onOpenGlossary,
  children,
}: {
  open: boolean;
  overlay: boolean;
  expanded?: boolean;
  onToggleExpanded?: () => void;
  blocked?: boolean;
  closeOverlay?: ReactNode;
  following: boolean;
  onFollowChange: (following: boolean) => void;
  changeLabel?: string;
  onLocateChanges?: () => void;
  stepIndex?: number;
  stepCount: number;
  onClose: () => void;
  contentRef: RefObject<HTMLDivElement | null>;
  onOpenGlossary: () => void;
  children: ReactNode;
}) {
  return (
    <aside
      id="workbench-canvas"
      aria-label="伴随四色图"
      data-workbench-pane=""
      data-graph-expanded={expanded || undefined}
      data-state={open ? 'open' : 'closed'}
      inert={!open || blocked}
      aria-hidden={!open || blocked || undefined}
      className={
        expanded
          ? 'absolute inset-0 z-50 min-w-0'
          : overlay
            ? 'absolute inset-y-0 right-0 z-50 w-full pointer-events-none'
            : 'relative col-start-3 row-start-1 min-h-0 min-w-0 overflow-clip'
      }
    >
      <div
        ref={contentRef}
        className="pointer-events-auto absolute inset-y-0 right-0 flex min-h-0 flex-col border-l border-border bg-background @container/companion"
      >
        <div className="flex h-[54px] shrink-0 items-center justify-between gap-2 border-b border-border bg-surface pl-5 pr-4">
          <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
            <Network
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span>伴随四色图</span>
          </h2>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-haspopup="dialog"
              aria-keyshortcuts={ariaShortcuts(commandKeys.glossary)}
              data-workbench-trigger="glossary"
              onClick={onOpenGlossary}
              title="业务概念词典"
              className="text-primary"
            >
              <BookOpen aria-hidden="true" data-icon="inline-start" />
              概念词典
            </Button>
            {onToggleExpanded && (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={expanded ? '还原伴随图' : '放大伴随图'}
                title={expanded ? '还原伴随图' : '放大伴随图'}
                onClick={onToggleExpanded}
              >
                {expanded ? (
                  <Minimize2 aria-hidden="true" />
                ) : (
                  <Maximize2 aria-hidden="true" />
                )}
              </Button>
            )}
            {closeOverlay || (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="关闭伴随图"
                onClick={onClose}
                className="text-muted-foreground"
              >
                <X aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col bg-background">
          {open && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2 @max-[360px]/companion:gap-x-1 @max-[360px]/companion:px-2">
              {stepCount > 0 && (
                <span className="text-xs tabular-nums text-muted-foreground">
                  {stepIndex !== undefined
                    ? `第 ${stepIndex} / ${stepCount} 步`
                    : `共 ${stepCount} 步`}
                </span>
              )}
              <div className="ms-auto flex flex-wrap items-center gap-1">
                {changeLabel && onLocateChanges && (
                  <Button
                    size="xs"
                    variant="ghost"
                    className="text-primary"
                    onClick={onLocateChanges}
                  >
                    <ScanSearch aria-hidden data-icon="inline-start" />
                    {changeLabel}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  title={following ? '暂停自动跟随' : '恢复自动跟随'}
                  aria-pressed={following}
                  onClick={() => onFollowChange(!following)}
                >
                  <Crosshair aria-hidden data-icon="inline-start" />
                  {following ? '自动跟随' : '重新跟随'}
                </Button>
              </div>
            </div>
          )}
          <div className="relative min-h-0 flex-1">{children}</div>
        </div>
        <div
          aria-label="四色图图例"
          className="flex min-h-[53px] shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-1.5 border-t border-border bg-surface px-2 py-2 text-[11px] text-muted-foreground @max-[300px]/companion:gap-x-2"
        >
          {LEGEND.map((category) => {
            const { label, stroke, businessFill } = CATEGORY_TOKENS[category];
            return (
              <span
                key={label}
                className="inline-flex items-center gap-[5px] whitespace-nowrap"
              >
                <span
                  aria-hidden="true"
                  className="size-[9px] rounded-[3px] border"
                  style={{ borderColor: stroke, backgroundColor: businessFill }}
                />
                {label}
              </span>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
