import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Assumption } from '@evidence/schema';
import { AssumptionCard } from './AssumptionCard';

const assumption: Assumption = {
  type: 'assumption',
  id: 'delivery-deadline',
  category: 'deadline_and_breach',
  status: 'ai_assumed',
  impact: 'high',
  summary: '确认交付期限',
  rationale: '历史订单通常约定周五交付。',
  currentChoice: '周五交付',
  alternatives: [
    { id: 'friday', label: '周五交付', businessEffect: '周末前完成收货。' },
    { id: 'monday', label: '下周一交付', businessEffect: '增加两个备货日。' },
  ],
  targetRefs: [{ storyId: 'procurement', stepId: 'step-2' }],
};

it('opens discussion or defers without resolving and confirms only the shown choice', async () => {
  const onResolve = vi.fn();
  const onDiscuss = vi.fn();
  const onDefer = vi.fn();
  render(
    <AssumptionCard
      assumption={assumption}
      onResolve={onResolve}
      onDiscuss={onDiscuss}
      onDefer={onDefer}
    />,
  );
  expect(screen.getByText(/业务口径 · 周五交付/)).toBeVisible();
  expect(screen.getByText('周末前完成收货。')).toBeVisible();
  expect(screen.getByText(assumption.rationale)).toBeVisible();
  expect(screen.queryByRole('button', { name: /下周一交付/ })).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '继续讨论' }));
  expect(onDiscuss).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: '稍后处理' }));
  expect(onDefer).toHaveBeenCalledOnce();
  expect(onResolve).not.toHaveBeenCalled();
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: '确认业务口径' })),
  );
  expect(onResolve).toHaveBeenCalledExactlyOnceWith('confirm');
});

it('shows historical decisions and only offers reopening', async () => {
  const onResolve = vi.fn();
  render(
    <AssumptionCard
      assumption={{
        ...assumption,
        status: 'user_overridden',
        currentChoice: '周二交付',
      }}
      onResolve={onResolve}
      onDiscuss={vi.fn()}
    />,
  );
  expect(screen.getByText('已确认 · 周二交付')).toBeVisible();
  expect(screen.queryByRole('button', { name: '继续讨论' })).toBeNull();
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: '重新审阅' })),
  );
  expect(onResolve).toHaveBeenCalledExactlyOnceWith('reopen');
});

it('shows the business effect and keeps the decision pending until the model is saved', async () => {
  let finish!: (saved: boolean) => void;
  const result = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const adopt = vi.fn(() => result);
  const resolve = vi.fn();
  render(
    <AssumptionCard
      assumption={assumption}
      onAdopt={adopt}
      onResolve={resolve}
    />,
  );
  expect(screen.getByText('增加两个备货日。')).toBeVisible();
  const choice = screen.getByRole('button', { name: '采用「下周一交付」' });
  fireEvent.click(choice);
  expect(adopt).toHaveBeenCalledExactlyOnceWith('下周一交付');
  expect(choice).toBeDisabled();
  expect(screen.getByRole('status')).toHaveTextContent('保存后才会更新口径');
  expect(screen.getByText('业务口径 · 周五交付')).toBeVisible();
  await act(async () => finish(false));
  expect(screen.getByRole('alert')).toHaveTextContent('未能确认保存');
  expect(choice).toBeEnabled();
  expect(resolve).not.toHaveBeenCalled();
});
