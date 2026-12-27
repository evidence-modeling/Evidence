import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { StoryFirstStage } from './StoryFirstStage';

function TestStory() {
  const [selected, setSelected] = useState(false);
  return (
    <section aria-label="故事阅读区">
      <button
        type="button"
        aria-current={selected ? 'step' : undefined}
        onClick={() => setSelected(true)}
      >
        第二步
      </button>
    </section>
  );
}

describe('StoryFirstStage', () => {
  it('preserves the selected step and scroll position across all three views', () => {
    const stage = (threadOpen: boolean, focused: boolean) => (
      <StoryFirstStage
        threadOpen={threadOpen}
        focused={focused}
        composer={<input aria-label="询问 AI" />}
      >
        <TestStory />
      </StoryFirstStage>
    );
    const { rerender } = render(stage(false, false));
    const reading = screen.getByRole('region', { name: '故事阅读区' });
    fireEvent.click(screen.getByRole('button', { name: '第二步' }));
    reading.scrollTop = 144;
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();

    rerender(stage(true, false));
    expect(reading).toBeVisible();
    expect(reading.scrollTop).toBe(144);
    expect(screen.getByRole('button', { current: 'step' })).toHaveTextContent(
      '第二步',
    );

    fireEvent.keyDown(screen.getByRole('separator'), { key: 'End' });
    rerender(stage(true, true));
    expect(screen.queryByRole('region', { name: '故事阅读区' })).toBeNull();
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '询问 AI' })).toBeVisible();

    rerender(stage(true, false));
    expect(screen.getByRole('region', { name: '故事阅读区' })).toBe(reading);
    expect(reading.scrollTop).toBe(144);
    expect(screen.getByRole('button', { current: 'step' })).toHaveTextContent(
      '第二步',
    );
    expect(screen.getByRole('separator')).toHaveAttribute(
      'aria-valuenow',
      '80',
    );

    rerender(stage(false, false));
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '故事阅读区' })).toBe(reading);
    expect(reading.scrollTop).toBe(144);
    expect(screen.getByRole('textbox', { name: '询问 AI' })).toBeVisible();
  });

  it('resizes proportionally to a short stage using the keyboard or pointer', () => {
    render(
      <StoryFirstStage threadOpen focused={false} composer={<input />}>
        <TestStory />
      </StoryFirstStage>,
    );
    vi.spyOn(screen.getByRole('main'), 'getBoundingClientRect').mockReturnValue(
      new DOMRect(50, 40, 300, 256),
    );
    const handle = screen.getByRole('separator', { name: '调整对话高度' });
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(handle).toHaveAttribute('aria-valuenow', '60');
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(handle).toHaveAttribute('aria-valuenow', '50');

    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientY: 160 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 124 });
    expect(handle).toHaveAttribute('aria-valuenow', '65');
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 0 });
    expect(handle).toHaveAttribute('aria-valuenow', '80');
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 300 });
    expect(handle).toHaveAttribute('aria-valuenow', '40');
    fireEvent.lostPointerCapture(handle, { pointerId: 1 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 124 });
    expect(handle).toHaveAttribute('aria-valuenow', '40');
  });
});
