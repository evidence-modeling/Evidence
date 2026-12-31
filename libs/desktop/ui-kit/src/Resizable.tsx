import type { ComponentProps } from 'react';

import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';

import { cn } from './utils';

export const ResizablePanelGroup = ({
  className,
  ...props
}: ComponentProps<typeof PanelGroup>) => (
  <PanelGroup
    className={cn(
      'flex h-full w-full',
      'data-[panel-group-direction=vertical]:flex-col',
      className,
    )}
    {...props}
  />
);

export const ResizablePanel = Panel;

export interface ResizableHandleProps
  extends ComponentProps<typeof PanelResizeHandle> {
  withHandle?: boolean;
}

export const ResizableHandle = ({
  withHandle = false,
  className,
  ...props
}: ResizableHandleProps) => (
  <PanelResizeHandle
    className={cn(
      'group relative flex shrink-0 items-center justify-center bg-border transition-colors',
      'hover:bg-primary/40 data-[resize-handle-state=drag]:bg-primary',
      'data-[panel-group-direction=horizontal]:w-[3px] data-[panel-group-direction=horizontal]:cursor-col-resize',
      'data-[panel-group-direction=vertical]:h-[3px] data-[panel-group-direction=vertical]:cursor-row-resize',
      className,
    )}
    {...props}
  >
    {withHandle ? (
      <span
        aria-hidden="true"
        className={cn(
          'z-10 flex items-center justify-center rounded-xs border border-border bg-surface shadow-xs',
          'opacity-0 transition-opacity group-hover:opacity-100 group-data-[resize-handle-state=drag]:opacity-100',
          'group-data-[panel-group-direction=horizontal]:h-6 group-data-[panel-group-direction=horizontal]:w-[5px]',
          'group-data-[panel-group-direction=vertical]:h-[5px] group-data-[panel-group-direction=vertical]:w-6',
        )}
      />
    ) : null}
  </PanelResizeHandle>
);
