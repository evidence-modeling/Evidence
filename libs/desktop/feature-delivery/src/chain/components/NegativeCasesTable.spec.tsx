import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { CallReceipt } from '@evidence/desktop-contracts/chainDebug';
import type { RouteNegativeCase } from '@evidence/desktop-contracts/delivery';
import { forbiddenRoleDefense } from '@evidence/desktop-testing/liveDelivery';
import { NegativeCasesTable } from './NegativeCasesTable';

const derived = forbiddenRoleDefense;
const missing = { ...derived, id: 'missing', status: 404, title: '找不到资源' };
const rule: RouteNegativeCase = {
  ...derived,
  origin: 'rule_counterexample',
  id: 'counterexample',
  status: 422,
  title: '数量越界',
  counterexample: {
    sourceFlowId: 'purchase',
    sourceStepRef: 'purchase#ship',
    ruleRef: 'rule.quantity',
    counterexampleId: 'counterexample',
    title: '数量越界',
  },
};
const cases = [derived, missing, rule];

function Runner({ sent, unknown }: { sent?: string[][]; unknown?: string }) {
  const [receipts, setReceipts] = useState<Record<string, CallReceipt>>({});
  return (
    <NegativeCasesTable
      cases={cases}
      contextLabel={(ref) => ref}
      target={{ mode: 'stub' }}
      receipts={receipts}
      busy={false}
      onRun={(ids, onResult) => {
        sent?.push([...ids]);
        for (const id of ids) {
          const item = cases.find((candidate) => candidate.id === id)!;
          const receipt: CallReceipt = {
            id,
            flow: id,
            name:
              id === missing.id
                ? item.reusedSteps[0]!.ref
                : item.occurrence!.occurrenceId,
            tier:
              item.origin === 'derived'
                ? 'derived_negative'
                : 'rule_counterexample',
            method: 'POST',
            url: 'http://stub.evidence.invalid/ship',
            passed: id === derived.id,
            expectedStatus: item.status,
            status: id === derived.id ? item.status : 500,
            skipped: false,
            errored: id === unknown,
            ...(id === unknown && {
              resultUnknown: true as const,
              status: undefined,
            }),
            durationMs: 2,
            assertions: [],
            captures: {},
            navigation: [],
            body: {},
          };
          setReceipts((previous) => ({ ...previous, [id]: receipt }));
          onResult(id, receipt);
        }
      }}
      renderReceipt={(_, item) => <p>回执：{item.title}</p>}
    />
  );
}

it('counts outcomes and opens only the first failing receipt in a batch', () => {
  render(<Runner />);
  const statistics = screen.getByRole('status', { name: '负向用例统计' });
  expect(statistics).toHaveTextContent('未运行 3');
  fireEvent.click(screen.getByRole('button', { name: '运行筛选结果 (3)' }));
  expect(statistics).toHaveTextContent('通过 1');
  expect(statistics).toHaveTextContent('失败 2');
  expect(statistics).toHaveTextContent('未运行 0');
  expect(
    screen.getByRole('button', { name: /找不到资源.*前置失败/ }),
  ).toBeVisible();
  expect(
    screen.getByRole('button', { name: /数量越界.*断言失败/ }),
  ).toBeVisible();
  expect(screen.getByText('回执：找不到资源')).toBeVisible();
  expect(screen.queryByText('回执：数量越界')).toBeNull();
  expect(screen.queryByText(`回执：${derived.title}`)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^找不到资源/ }));
  expect(screen.queryByText('回执：找不到资源')).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: new RegExp(`^${derived.title}`) }),
  );
  expect(screen.getByText(`回执：${derived.title}`)).toBeVisible();
});

it('runs only the visible cases in display order and disables empty filters', () => {
  const sent: string[][] = [];
  render(<Runner sent={sent} />);
  fireEvent.click(screen.getByRole('radio', { name: '仅失败' }));
  const empty = screen.getByRole('button', { name: '运行筛选结果 (0)' });
  expect(empty).toBeDisabled();
  fireEvent.click(empty);
  expect(sent).toEqual([]);
  fireEvent.click(screen.getByRole('radio', { name: '自动派生' }));
  fireEvent.click(screen.getByRole('button', { name: '运行筛选结果 (2)' }));
  fireEvent.click(screen.getByRole('radio', { name: '未运行 (1)' }));
  fireEvent.click(screen.getByRole('button', { name: '运行筛选结果 (1)' }));
  expect(
    screen.getByRole('button', { name: '运行筛选结果 (0)' }),
  ).toBeDisabled();
  expect(screen.getByRole('radio', { name: '未运行 (0)' })).toBeChecked();
  fireEvent.click(screen.getByRole('radio', { name: '仅失败' }));
  fireEvent.click(screen.getByRole('button', { name: '运行筛选结果 (2)' }));
  expect(sent).toEqual([
    [derived.id, missing.id],
    [rule.id],
    [missing.id, rule.id],
  ]);
});

it('keeps unknown separate from failures and blocks reruns even with that row hidden', () => {
  const sent: string[][] = [];
  render(<Runner sent={sent} unknown={rule.id} />);
  fireEvent.click(screen.getByRole('button', { name: '运行筛选结果 (3)' }));
  expect(screen.getByText('回执：数量越界')).toBeVisible();
  expect(screen.getByRole('button', { name: '重跑：数量越界' })).toBeDisabled();
  expect(screen.getByText('结果未知 1')).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: '仅失败' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(
    screen.getByRole('button', { name: '运行筛选结果 (1)' }),
  ).toBeDisabled();
  expect(
    screen.getByRole('button', { name: '重跑：找不到资源' }),
  ).toBeDisabled();
  expect(sent).toEqual([[derived.id, missing.id, rule.id]]);
});

it('shows the effective check and every replay destination before a single or batch run', () => {
  const item = {
    ...derived,
    contextRef: 'orders',
    reusedSteps: [
      { ...derived.reusedSteps[0]!, contextRef: 'contracts' },
      { ...derived.reusedSteps[1]!, contextRef: 'shipping' },
    ],
  };
  render(
    <NegativeCasesTable
      cases={[item, { ...rule, reusedSteps: [] }]}
      target={{
        mode: 'backend',
        baseUrl: 'https://default.example/api/',
        stubMap: { orders: 'https://orders.example/v1/', contracts: null },
      }}
      contextLabel={(ref) => ref}
      busy={false}
      onRun={() => {
        throw Error('unexpected request');
      }}
      renderReceipt={() => null}
    />,
  );
  const visible = screen.getByRole('list', { name: '负向用例列表' });
  expect(visible).toHaveTextContent(
    'orders → POST https://orders.example/v1/ship',
  );
  expect(visible).toHaveTextContent('contracts → POST 内置 Stub /agreement');
  expect(visible).toHaveTextContent(
    'shipping → POST https://default.example/api/ship',
  );
  expect(visible).toHaveTextContent('无前置步骤');
  fireEvent.click(screen.getByRole('radio', { name: '规则反例' }));
  expect(screen.queryByText(/orders.example/)).toBeNull();
  expect(screen.getByText(/^实际目标/)).toHaveTextContent(
    'https://default.example/api/ship',
  );
});

it('filters by outcome and origin and opens a single failure', () => {
  render(<Runner />);
  fireEvent.click(screen.getByRole('radio', { name: '仅失败' }));
  expect(screen.getByText('没有匹配的负向用例。')).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: '规则反例' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '运行：数量越界' }));
  expect(screen.getByText('回执：数量越界')).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: '自动派生' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.queryByText('回执：数量越界')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: '仅失败' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByText('回执：数量越界')).toBeVisible();
});
