import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import type { ComponentProps } from 'react';

import { cn } from '../../utils';
import { KbdChord } from '../badge/Kbd';

export const TooltipProvider = ({
  delayDuration = 200,
  skipDelayDuration = 300,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Provider>) => (
  <TooltipPrimitive.Provider
    delayDuration={delayDuration}
    skipDelayDuration={skipDelayDuration}
    {...props}
  />
);

export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export interface TooltipContentProps
  extends ComponentProps<typeof TooltipPrimitive.Content> {
  shortcut?: string;
}

export const TooltipContent = ({
  className,
  sideOffset = 6,
  shortcut,
  children,
  ...props
}: TooltipContentProps) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      data-slot="tooltip-content"
      data-surface-motion="anchor"
      sideOffset={sideOffset}
      className={cn(
        'z-50 flex max-w-xs items-center gap-2 rounded border border-foreground/10 bg-foreground px-1.5 py-1 text-[11px] text-white shadow-hud',
        className,
      )}
      {...props}
    >
      <span>{children}</span>
      {shortcut === undefined ? null : (
        <KbdChord
          chord={shortcut}
          className="[&>kbd]:border-white/20 [&>kbd]:bg-surface/10 [&>kbd]:text-white/80"
        />
      )}
    </TooltipPrimitive.Content>
  </TooltipPrimitive.Portal>
);
