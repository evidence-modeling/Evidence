import type { ComponentProps } from 'react';
import { cn } from '../../utils';

export function Empty({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty"
      className={cn(
        'flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-md border-dashed p-2 text-center text-balance',
        className,
      )}
      {...props}
    />
  );
}

export function EmptyTitle({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty-title"
      className={cn('text-xs font-medium text-muted-foreground', className)}
      {...props}
    />
  );
}
