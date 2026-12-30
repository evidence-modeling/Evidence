import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@evidence/desktop-ui-kit';

export function StoryDrawerFrame({
  className,
  ...props
}: ComponentProps<'section'>) {
  return (
    <section
      aria-label="业务故事"
      lang="zh-CN"
      className={cn(
        'flex h-full min-h-0 min-w-0 flex-col bg-background text-sm text-foreground @container/stage',
        className,
      )}
      {...props}
    />
  );
}

export function StoryDrawerHeader({ children }: { children: ReactNode }) {
  return (
    <header className="shrink-0 border-b border-border bg-surface py-3">
      <div className="mx-auto grid max-w-story-stage-width content-start gap-1.5 px-[clamp(16px,4cqi,24px)]">
        {children}
      </div>
    </header>
  );
}

export function StoryDrawerBody({
  children,
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      tabIndex={0}
      aria-label="故事阅读区"
      data-story-scroll=""
      className={cn(
        'mx-auto flex min-h-0 w-full flex-1 flex-col overflow-y-auto overscroll-contain [scrollbar-width:thin] [overflow-anchor:none]',
        className,
      )}
      {...props}
    >
      <div className="mx-auto flex w-full max-w-story-stage-width flex-col gap-3 ps-[clamp(16px,4cqi,24px)] pe-[max(12px,calc(clamp(16px,4cqi,24px)+100%-100cqi))] pt-4 pb-8">
        {children}
      </div>
    </div>
  );
}

export function StoryTimeline({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-story-timeline=""
      className={cn('grid gap-3', className)}
      {...props}
    />
  );
}
