import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { CompanionGraphPane } from './CompanionGraphPane';

it('opens the glossary from the companion graph and provides a focus return target', () => {
  const onOpenGlossary = vi.fn();
  render(
    <CompanionGraphPane
      open
      overlay={false}
      following
      onFollowChange={vi.fn()}
      stepCount={3}
      stepIndex={2}
      onClose={vi.fn()}
      contentRef={createRef<HTMLDivElement>()}
      onOpenGlossary={onOpenGlossary}
    >
      <div />
    </CompanionGraphPane>,
  );
  expect(screen.getByText('第 2 / 3 步')).toBeVisible();
  expect(screen.getByRole('button', { name: '自动跟随' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const trigger = screen.getByRole('button', { name: '概念词典' });
  expect(trigger).toHaveAttribute('data-workbench-trigger', 'glossary');
  expect(trigger).toHaveAttribute('aria-keyshortcuts', 'Meta+1 Control+1');

  fireEvent.click(trigger);

  expect(onOpenGlossary).toHaveBeenCalledOnce();
});
