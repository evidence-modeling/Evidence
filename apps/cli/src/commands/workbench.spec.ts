import { describe, expect, it } from 'vitest';
import { describeWorkbenchEvent } from './workbench.js';

const finished = (answer: string, unresolved: string[]) => ({
  version: 1 as const,
  taskId: '00000000-0000-4000-8000-000000000001',
  turnId: '00000000-0000-4000-8000-000000000002',
  sequence: 1,
  base: { revision: 1, digest: 'a'.repeat(64) },
  kind: 'task.finished' as const,
  status: 'completed' as const,
  saved: false,
  verified: false,
  answer,
  unresolved,
});

describe('workbench CLI output', () => {
  it('keeps actionable unresolved gaps unless they exactly duplicate the answer', () => {
    expect(
      describeWorkbenchEvent(
        finished('本次核对范围包含付款日期，当前没有可用原件。', ['付款日期']),
      ),
    ).toContain('付款日期');
    expect(
      describeWorkbenchEvent(
        finished('请提供付款日期。', ['请提供付款日期。']),
      ),
    ).toEqual([
      '本轮已结束 · 无新保存 · 未通过正式回放验证',
      '请提供付款日期。',
    ]);
  });
});
