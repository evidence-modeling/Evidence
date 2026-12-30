import type { LiveChainStatus } from '@evidence/canvas-interaction';

export const chainStatusStyle = {
  locked: ['未到达', 'var(--color-border-strong)'],
  ready: ['可运行', 'var(--color-dev-accent)'],
  passed: ['通过', 'var(--color-success)'],
  async: ['202 Async', 'var(--color-chart-4)'],
  failed: ['未通过', 'var(--color-destructive)'],
  unknown: ['结果未知', 'var(--color-warning)'],
  guard: ['防线命中', 'var(--color-destructive)'],
} satisfies Record<LiveChainStatus, readonly [string, string]>;
