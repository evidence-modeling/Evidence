import { createRef, useRef, useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CanvasConversationDock } from './CanvasConversationDock';

describe('CanvasConversationDock', () => {
  it('requires confirmation before clearing an idle conversation or draft', async () => {
    const onClear = vi.fn();
    const ref = createRef<HTMLElement>();
    const renderDock = (busy: boolean, hasDrafts: boolean) => (
      <CanvasConversationDock
        id="ai"
        ref={ref}
        session={{
          hasMessages: false,
          hasDrafts,
          onClose: vi.fn(),
          onClear,
          content: null,
        }}
        whatIf={false}
        busy={busy}
        focused={false}
        onToggleFocus={vi.fn()}
      />
    );
    const { rerender } = render(renderDock(true, true));
    const dock = screen.getByRole('region', { name: '画布 AI 对话' });
    const controls = within(dock);
    expect(controls.getByRole('status')).toHaveTextContent('思考中…');
    const clear = controls.getByRole('button', { name: '清空会话' });
    expect(clear).toBeDisabled();
    fireEvent.click(clear);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    rerender(renderDock(false, true));
    fireEvent.click(clear);
    const dialog = within(
      screen.getByRole('alertdialog', { name: '清空会话？' }),
    );
    const cancel = dialog.getByRole('button', { name: '取消' });
    expect(cancel).toHaveFocus();
    expect(onClear).not.toHaveBeenCalled();
    fireEvent.click(cancel);
    await vi.waitFor(() => expect(clear).toHaveFocus());
    expect(onClear).not.toHaveBeenCalled();

    fireEvent.click(clear);
    fireEvent.click(screen.getByRole('button', { name: '确认清空' }));
    expect(onClear).toHaveBeenCalledOnce();

    rerender(renderDock(false, false));
    expect(controls.queryByRole('button', { name: '清空会话' })).toBeNull();
    await vi.waitFor(() => expect(dock).toHaveFocus());
  });

  it('switches the space without remounting the conversation', () => {
    const onClose = vi.fn();
    function ControlledDock() {
      const [focused, setFocused] = useState(false);
      const ref = useRef<HTMLElement>(null);
      return (
        <CanvasConversationDock
          id="ai"
          inline
          ref={ref}
          session={{
            hasMessages: true,
            onClose,
            content: <input aria-label="草稿" />,
          }}
          headerActions={<button type="button">最近对话</button>}
          whatIf={false}
          busy={false}
          focused={focused}
          onToggleFocus={() => setFocused((previous) => !previous)}
        />
      );
    }

    render(<ControlledDock />);
    const draft = screen.getByRole('textbox', { name: '草稿' });
    fireEvent.change(draft, { target: { value: '未发送的问题' } });
    fireEvent.click(screen.getByRole('button', { name: '专注对话' }));
    expect(screen.getByRole('button', { name: '最近对话' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: '草稿' })).toHaveValue(
      '未发送的问题',
    );

    fireEvent.click(screen.getByRole('button', { name: '返回剧本' }));
    expect(screen.getByRole('button', { name: '专注对话' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '收起对话' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
