import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { NODE_STRATEGY_MANIFEST } from '../index';
import { testNodeProps, TestNodeProviders } from '../testSupport';

it('allows folding contract, channel and domain paper', () => {
  const onFoldContext = vi.fn();
  const types = [
    'context.contract',
    'context.pre_contract',
    'context.domain',
  ] as const;
  render(
    <TestNodeProviders viewMode="standard" interaction={{ onFoldContext }}>
      {types.map((type) => {
        const { component: Strategy } = NODE_STRATEGY_MANIFEST[type];
        return (
          <Strategy
            key={type}
            {...testNodeProps(type)}
            type={type}
            data={{
              contextId: type,
              label: type,
              highlighted: false,
              dimmed: false,
              outOfScope: false,
              removals: { nodes: 1, edges: 2 },
            }}
          />
        );
      })}
    </TestNodeProviders>,
  );
  const contract = within(
    screen.getByRole('group', { name: 'context.contract' }),
  );
  const fold = contract.getByRole('button', { name: /收起合同/ });
  expect(fold).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(fold);
  expect(onFoldContext).toHaveBeenCalledExactlyOnceWith(
    'context.contract',
    true,
  );
  expect(contract.getByText(/已删除 1 个对象 · 2 条关系/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /收起渠道/ }));
  expect(onFoldContext).toHaveBeenLastCalledWith('context.pre_contract', true);
  fireEvent.click(screen.getByRole('button', { name: /收起领域/ }));
  expect(onFoldContext).toHaveBeenLastCalledWith('context.domain', true);
  expect(
    screen.getByRole('group', { name: 'context.domain' }).getAttribute('style'),
  ).toContain('--color-domain-participant-border');
});
