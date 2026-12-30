import { useEffect, useRef, type ReactNode } from 'react';
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetContent,
  SheetTitle,
  SheetDescription,
  TabsList,
  TabsTrigger,
  cn,
} from '@evidence/desktop-ui-kit';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import type { DeliverySheetProps } from './DeliverySheet';
import { DevelopmentProducts } from './DevelopmentProducts';
import { DeliveryStatusDetails } from './DeliveryStatusDetails';

export function DeliverySurface({
  open,
  onOpenChange,
  onCloseAutoFocus,
  children,
}: Pick<DeliverySheetProps, 'open' | 'onOpenChange' | 'onCloseAutoFocus'> & {
  children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const closing = useRef<HTMLDivElement | null>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const node = content.current;
    if (!open) {
      closing.current = node;
      return;
    }
    // Presence reuses the focus scope on reversal; Radix autofocus runs only
    // for a new mount. Do not disturb an already focused descendant.
    const reused = node && node === closing.current;
    closing.current = null;
    if (!reused || node.contains(document.activeElement)) return;
    const previous = lastFocus.current;
    if (
      previous &&
      node.contains(previous) &&
      !previous.matches(':disabled, [aria-disabled=true]')
    ) {
      previous.focus({ preventScroll: true });
    }
    if (!node.contains(document.activeElement)) {
      node
        .querySelector<HTMLElement>(
          '[role="tablist"][aria-label="交付视图"] [role="tab"][aria-selected=true]',
        )
        ?.focus({ preventScroll: true });
    }
    if (!node.contains(document.activeElement))
      node.focus({ preventScroll: true });
  }, [open]);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        ref={content}
        tabIndex={-1}
        inert={!open}
        onFocusCapture={(event) => {
          if (
            open &&
            event.target !== event.currentTarget &&
            event.currentTarget.contains(event.target)
          )
            lastFocus.current = event.target;
        }}
        data-workbench-delivery=""
        side="center"
        className="h-[min(calc(100dvh-3rem),60rem)] max-w-(--spacing-delivery-sheet-max-width) overflow-hidden"
        onCloseAutoFocus={(event) => {
          // FocusScope dispatches after unmount, possibly after a new open.
          if (event.target !== closing.current) {
            event.preventDefault();
            return;
          }
          closing.current = null;
          lastFocus.current = null;
          onCloseAutoFocus?.(event);
        }}
      >
        <SheetDescription className="sr-only">
          查看模型投影的接口契约和验收场景
        </SheetDescription>
        {children}
      </SheetContent>
    </Sheet>
  );
}

export function DeliverySheetHeader({
  returnAction,
  sync,
  acceptance,
  analysis,
  status,
  current,
  allowDebug,
  projection,
  revealEntity,
  onDismissChecks,
}: Pick<DeliverySheetProps, 'returnAction' | 'sync' | 'acceptance'> & {
  analysis: LiveDeliveryPreview | null;
  status: string;
  current: boolean;
  allowDebug: boolean;
  projection: DeliverySheetProps['hub'];
  revealEntity?: (entityRef: string, lens?: 'engineering') => void;
  onDismissChecks: () => void;
}) {
  const projectionStatus =
    allowDebug && sync?.kind === 'synced' ? `${status} · 契约已同步` : status;
  return (
    <header className="shrink-0">
      <SheetTitle className="flex h-[52px] items-center border-b border-border px-5 text-[17px] font-semibold">
        交付中心
      </SheetTitle>
      <div className="flex min-h-12 flex-wrap items-center gap-x-5 gap-y-1 px-3 @lg/delivery-main:px-5">
        {returnAction && (
          <Button
            size="xs"
            type="button"
            variant="ghost"
            onClick={returnAction.run}
          >
            {returnAction.label}
          </Button>
        )}
        <TabsList
          aria-label="交付视图"
          variant="underline"
          className="h-12 max-w-full gap-3 overflow-x-auto border-b-0 @lg/delivery-main:gap-5"
          onClick={onDismissChecks}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') onDismissChecks();
          }}
        >
          <TabsTrigger
            className="h-12 shrink-0 px-0 text-xs @lg/delivery-main:text-sm"
            value="openapi"
          >
            OpenAPI 3.1 契约
          </TabsTrigger>
          <TabsTrigger
            className="h-12 shrink-0 px-0 text-xs @lg/delivery-main:text-sm"
            value="diff"
          >
            会话变更
          </TabsTrigger>
          <TabsTrigger
            className="h-12 shrink-0 px-0 text-xs @lg/delivery-main:text-sm"
            value="bruno"
          >
            Bruno 黑盒验收
          </TabsTrigger>
        </TabsList>
        {sync?.kind === 'synced' && sync.development && (
          <DevelopmentProducts
            publication={sync.development}
            blockedReason={allowDebug ? undefined : status}
            loading={projection.loading}
            projectionError={projection.error}
            onRetry={projection.refresh}
          />
        )}
        <Popover>
          <PopoverTrigger asChild>
            <Button
              size="xs"
              variant={current ? 'ghost' : 'outline'}
              aria-label={`交付状态，${projectionStatus}`}
              className={cn(
                'ms-auto px-0 text-xs text-muted-foreground tabular-nums',
                !current &&
                  'border-warning-border bg-warning-subtle text-warning hover:border-warning hover:bg-warning-subtle aria-expanded:border-warning',
              )}
            >
              {projectionStatus}
            </Button>
          </PopoverTrigger>
          <PopoverContent aria-label="交付状态" align="end" className="w-72">
            <DeliveryStatusDetails
              analysis={analysis}
              stale={!current}
              sync={sync}
              acceptance={acceptance}
              onFocusEntity={revealEntity}
            />
          </PopoverContent>
        </Popover>
      </div>
    </header>
  );
}
