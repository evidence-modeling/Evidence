import {
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from '@testing-library/react';
import { assert, describe, expect, it, vi } from 'vitest';
import { useAuiState } from '@assistant-ui/react';
import {
  Thread,
  ThreadComposer,
  ToolCardShell,
  ThreadFollowupSuggestions,
  ExternalThreadProvider,
  type ThreadComponents,
  type ThreadMessageLike,
} from './index';

const mount = (messages: ThreadMessageLike[]) =>
  render(
    <ExternalThreadProvider
      adapter={{
        messages,
        convertMessage: (message: ThreadMessageLike) => message,
        onNew: vi.fn(),
      }}
    >
      <Thread />
    </ExternalThreadProvider>,
  );

function UserDataBoundaryProbe() {
  const hasActivity = useAuiState(({ message }) => {
    if (message.role !== 'user') return false;
    return (
      message.content.some(
        (part) => part.type === 'data' && part.name === 'activity',
      ) ||
      message.attachments.some(({ content }) =>
        content.some(
          (part) => part.type === 'data' && part.name === 'activity',
        ),
      )
    );
  });
  return hasActivity ? <span>未经授权的活动</span> : null;
}

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const pngBytes = Uint8Array.from(
  atob(png.slice(png.indexOf(',') + 1)),
  (byte) => byte.charCodeAt(0),
);

describe('Thread', () => {
  it('copies only the answer and selects its rendered text if the clipboard refuses', async () => {
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error('denied'))
      .mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    try {
      mount([
        { id: 'ask', role: 'user', content: '问题' },
        { id: 'reply', role: 'assistant', content: '**答案**' },
      ]);
      const copy = screen.getByRole('button', { name: '复制' });
      fireEvent.click(copy);
      expect(await screen.findByText('已选中回复，请手动复制。')).toBeVisible();
      expect(window.getSelection()?.toString()).toBe('答案');
      expect(writeText).toHaveBeenCalledExactlyOnceWith('**答案**');
      fireEvent.click(copy);
      expect(
        await screen.findByRole('button', { name: '已复制' }),
      ).toBeVisible();
      expect(screen.queryByText(/请手动复制/)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps mixed activity runs ordered and mounted by their first part', () => {
    const dataPartNames = ['activity', 'summary'];
    const onNew = vi.fn();
    const components: ThreadComponents = {
      renderActivityGroup: (messageId, children) => (
        <div role="group" aria-label={`${messageId} 活动`}>
          {children}
        </div>
      ),
      renderDataPart: (_, name, data) => (
        <span>{`${name}:${String(data)}`}</span>
      ),
      renderToolPart: (messageId, part) => (
        <span>{`${messageId}:${part.toolCallId}`}</span>
      ),
    };
    const content = [
      { type: 'data-activity', id: 'activity-0', data: 0 },
      { type: 'tool-call', toolCallId: 'tool-1', toolName: 'check' },
      {
        type: 'tool-call',
        toolCallId: 'standalone',
        toolName: 'review',
        mcp: { app: { resourceUri: 'ui://review' } },
      },
      { type: 'tool-call', toolCallId: 'tool-2', toolName: 'check' },
      { type: 'data-activity', id: 'activity-1', data: 1 },
      { type: 'data-summary', data: 2 },
      { type: 'data-activity', id: 'activity-3', data: 3 },
    ] as const satisfies ThreadMessageLike['content'];
    const view = (body: ThreadMessageLike['content']) => (
      <ExternalThreadProvider
        adapter={{
          messages: [{ id: 'reply', role: 'assistant', content: body }],
          convertMessage: (message) => message,
          onNew,
        }}
        dataPartNames={dataPartNames}
      >
        <Thread components={components} />
      </ExternalThreadProvider>
    );

    const { rerender } = render(view(content));
    const groups = screen.getAllByRole('group', { name: 'reply 活动' });
    expect(groups.map((group) => group.textContent)).toEqual([
      'activity:0reply:tool-1',
      'reply:tool-2activity:1',
      'activity:3',
    ]);
    expect(groups[0]?.nextElementSibling).toBe(
      screen.getByText('reply:standalone'),
    );
    expect(groups[1]?.nextElementSibling).toBe(screen.getByText('summary:2'));

    rerender(view([{ type: 'text', text: '补充说明' }, ...content]));
    const updated = screen.getAllByRole('group', { name: 'reply 活动' });
    expect(updated[0]).toBe(groups[0]);
    expect(updated[1]).toBe(groups[1]);
  });

  it('allows only opted-in integer references in assistant bodies', () => {
    const allowed = {
      type: 'data-activity',
      id: 'reference',
      data: 0,
    } as const;
    const messages: ThreadMessageLike[] = [
      {
        role: 'user',
        content: [{ ...allowed, data: 10 }],
        attachments: [
          {
            id: 'attachment',
            type: 'document',
            name: '旧附件',
            contentType: 'text/plain',
            status: { type: 'complete' },
            content: [{ ...allowed, data: 11 }],
          },
        ],
      },
      {
        id: 'reply',
        role: 'assistant',
        content: [
          allowed,
          { ...allowed, id: 'last', data: Number.MAX_SAFE_INTEGER },
          { type: 'data-unlisted', data: 12 },
          { type: 'data', name: 'activity', data: 13 },
          { type: 'data-activity', data: -1 },
          { type: 'data-activity', data: 1.5 },
          { type: 'data-activity', data: Number.MAX_SAFE_INTEGER + 1 },
          { type: 'data-activity', data: '14' },
          { type: 'data-activity', data: { private: true } },
        ],
      },
    ];
    const renderDataPart: NonNullable<ThreadComponents['renderDataPart']> = (
      id,
      name,
      data,
    ) => <span>{`${id}:${name}:${String(data)}`}</span>;
    const adapter = {
      messages,
      convertMessage: (message: ThreadMessageLike) => message,
      onNew: vi.fn(),
    };
    const view = (names?: readonly string[]) => (
      <ExternalThreadProvider adapter={adapter} dataPartNames={names}>
        <Thread
          components={{
            renderDataPart,
            renderUserMessageHeader: () => <UserDataBoundaryProbe />,
          }}
        />
      </ExternalThreadProvider>
    );
    const { rerender } = render(view());
    expect(screen.queryByText(/reply:activity:/)).toBeNull();
    const unsupported = '此历史消息包含无法显示的内容。';
    expect(screen.getAllByText(unsupported)).toHaveLength(11);

    rerender(view(['activity']));
    expect(
      screen.getAllByText(/^reply:/).map((part) => part.textContent),
    ).toEqual([
      'reply:activity:0',
      `reply:activity:${Number.MAX_SAFE_INTEGER}`,
    ]);
    expect(screen.getAllByText(unsupported)).toHaveLength(9);
    expect(screen.queryByText('未经授权的活动')).toBeNull();
  });

  it('copies original text without activity or visual Markdown edits', async () => {
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error('denied'))
      .mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const selection = window.getSelection();
    selection?.removeAllRanges();
    try {
      render(
        <ExternalThreadProvider
          adapter={{
            messages: [
              {
                id: 'reply',
                role: 'assistant',
                content: [
                  { type: 'text', text: '**结果**' },
                  { type: 'data-activity', id: 'activity', data: 1 },
                  { type: 'text', text: '已完成。' },
                ],
              },
            ],
            onNew: vi.fn(),
            convertMessage: (message) => message,
          }}
          dataPartNames={['activity']}
        >
          <Thread
            components={{
              preprocessAnswer: (id, text) =>
                id === 'reply' ? text.replace('结果', '核验结果') : text,
              renderDataPart: () => <span>活动详情</span>,
            }}
          />
        </ExternalThreadProvider>,
      );
      expect(
        await screen.findByText('核验结果', { selector: 'strong' }),
      ).toBeVisible();
      expect(screen.getByText('活动详情')).toBeVisible();
      expect(await screen.findByText('已完成。')).toBeVisible();
      const copy = screen.getByRole('button', { name: '复制' });
      fireEvent.click(copy);
      expect(
        await screen.findByText('复制失败，请手动选择回复。'),
      ).toBeVisible();
      expect(selection?.toString()).toBe('');
      fireEvent.click(copy);
      expect(
        await screen.findByRole('button', { name: '已复制' }),
      ).toBeVisible();
      expect(writeText.mock.calls).toEqual([
        ['**结果**\n\n已完成。'],
        ['**结果**\n\n已完成。'],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('discloses tool details independently of their semantic status', () => {
    render(
      <ToolCardShell title="业务一致性检查 · 1 项阻塞" status="error">
        <p>缺少付款方</p>
      </ToolCardShell>,
    );
    const trigger = screen.getByRole('button', {
      name: '业务一致性检查 · 1 项阻塞',
    });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(screen.getByText('缺少付款方')).toBeVisible();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('reveals a zero result without empty arguments or a second disclosure', () => {
    render(
      <ToolCardShell
        title="订单查询"
        status="ok"
        engineeringDetails={{ toolName: 'lookup', args: undefined, result: 0 }}
      />,
    );
    expect(screen.queryByText('lookup')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '订单查询' }));
    expect(screen.getByText('lookup')).toBeVisible();
    expect(screen.getByText('0')).toBeVisible();
    expect(screen.queryByText('入参')).toBeNull();
  });

  it('exposes labeled controls and custom actions on their assistant reply', () => {
    const action = vi.fn();
    render(
      <ExternalThreadProvider
        adapter={{
          messages: [
            { id: 'edited', role: 'assistant', content: '已更新交付请求' },
            { id: 'read-only', role: 'assistant', content: '已完成核对' },
          ],
          convertMessage: (message: ThreadMessageLike) => message,
          onNew: vi.fn(),
        }}
      >
        <Thread
          components={{
            renderAssistantActionBarExtra: (messageId) =>
              messageId === 'edited' ? (
                <button type="button" onClick={() => action(messageId)}>
                  消息操作
                </button>
              ) : null,
          }}
        />
      </ExternalThreadProvider>,
    );
    const button = screen.getByRole('button', { name: '消息操作' });
    const message = button.closest<HTMLElement>('[data-role="assistant"]');
    assert(message);
    expect(message).toHaveTextContent('已更新交付请求');
    expect(within(message).getByRole('button', { name: '复制' })).toBeVisible();
    expect(
      screen.getByRole('button', { name: '回到最新' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新生成' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(button);
    expect(action).toHaveBeenCalledExactlyOnceWith('edited');
  });

  it('puts the host edit action on the matching user question before its reply', () => {
    const edit = vi.fn();
    render(
      <ExternalThreadProvider
        adapter={{
          messages: [
            { id: 'editable', role: 'user', content: '更新哪项交付？' },
            { id: 'reply', role: 'assistant', content: '已更新交付请求' },
            { id: 'read-only', role: 'user', content: '只读问题' },
          ],
          convertMessage: (message: ThreadMessageLike) => message,
          onNew: vi.fn(),
        }}
      >
        <Thread
          components={{
            renderUserMessageAction: (messageId) =>
              messageId === 'editable' ? (
                <button type="button" onClick={() => edit(messageId)}>
                  编辑问题
                </button>
              ) : null,
          }}
        />
      </ExternalThreadProvider>,
    );

    const question = screen.getByText('更新哪项交付？');
    const message = question.closest<HTMLElement>('[data-role="user"]');
    assert(message);
    const action = within(message).getByRole('button', { name: '编辑问题' });
    expect(screen.getAllByRole('button', { name: '编辑问题' })).toEqual([
      action,
    ]);
    expect(question.compareDocumentPosition(action)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    action.focus();
    expect(action).toHaveFocus();
    fireEvent.click(action);
    expect(edit).toHaveBeenCalledExactlyOnceWith('editable');
  });

  it.each([false, true])(
    'puts host footer content in the scroll viewport (with messages: %s)',
    async (hasMessages) => {
      const { container } = render(
        <ExternalThreadProvider
          adapter={{
            messages: hasMessages
              ? [{ id: 'reply', role: 'assistant', content: '核对结果' }]
              : [],
            convertMessage: (message: ThreadMessageLike) => message,
            onNew: vi.fn(),
          }}
        >
          <Thread
            components={{
              renderThreadFooter: () => <button type="button">下一步</button>,
            }}
          />
          <ThreadComposer />
        </ExternalThreadProvider>,
      );
      const viewport = container.querySelector<HTMLElement>(
        '[data-slot="aui_thread-viewport"]',
      );
      assert(viewport);
      const footer = within(viewport).getByRole('button', { name: '下一步' });
      const previous = await within(viewport).findByText(
        hasMessages ? '核对结果' : '有什么想讨论的？',
      );
      expect(previous.compareDocumentPosition(footer)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(within(viewport).queryByRole('textbox')).toBeNull();
    },
  );

  it('keeps the thread footer focused and actionable while a reply streams above it', async () => {
    const onContinue = vi.fn();
    const onNew = vi.fn();
    const view = (content: string, isRunning: boolean) => (
      <ExternalThreadProvider
        adapter={{
          messages: [{ id: 'reply', role: 'assistant', content }],
          convertMessage: (message) => message,
          isRunning,
          onNew,
        }}
      >
        <Thread
          components={{
            renderThreadFooter: () => (
              <button type="button" onClick={onContinue}>
                查看业务记录
              </button>
            ),
          }}
        />
      </ExternalThreadProvider>
    );
    const { rerender } = render(view('正在核对。', true));
    await screen.findByText('正在核对。');
    const footer = screen.getByRole('button', { name: '查看业务记录' });
    footer.focus();
    expect(
      screen.queryByRole('button', { name: '复制' }),
    ).not.toBeInTheDocument();

    rerender(view('已核对交付请求。', true));
    await screen.findByText('已核对交付请求。');
    expect(footer).toHaveFocus();

    rerender(view('已核对交付请求。', false));
    expect(await screen.findByRole('button', { name: '复制' })).toBeVisible();
    expect(screen.getByRole('button', { name: '更多操作' })).toBeVisible();
    expect(footer).toHaveFocus();
    fireEvent.click(footer);
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(onNew).not.toHaveBeenCalled();
  });

  it('keeps a denied retry error visible and leaves recovery available on other replies', () => {
    const onReload = vi.fn(async () => undefined);
    render(
      <ExternalThreadProvider
        adapter={{
          messages: [
            { id: 'inquiry', role: 'user', content: '解释资金规则' },
            {
              id: 'read-only',
              role: 'assistant',
              content: '',
              status: {
                type: 'incomplete',
                reason: 'error',
                error: '词条版本已过期',
              },
            },
            { id: 'ordinary-question', role: 'user', content: '普通问询' },
            {
              id: 'ordinary',
              role: 'assistant',
              content: '',
              status: {
                type: 'incomplete',
                reason: 'error',
                error: '稍后重试',
              },
            },
          ],
          convertMessage: (message) => message,
          onNew: vi.fn(),
          onReload,
        }}
      >
        <Thread components={{ canReloadMessage: (id) => id !== 'read-only' }} />
      </ExternalThreadProvider>,
    );
    const blocked = screen
      .getByText('词条版本已过期')
      .closest<HTMLElement>('[data-role="assistant"]');
    assert(blocked);
    expect(within(blocked).queryByText('继续', { exact: true })).toBeNull();
    expect(within(blocked).queryByText('重试', { exact: true })).toBeNull();
    expect(
      within(blocked).queryByRole('button', { name: '重新生成' }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });

  it('U1 preserves historical files, pictures and readable text without activating media or copying unknown parts', async () => {
    const writeText = vi.fn(async () => undefined);
    const createObjectURL = vi.fn(() => 'blob:evidence-history-image');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = createObjectURL;
        static override revokeObjectURL = revokeObjectURL;
      },
    );
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    try {
      const { container, unmount } = mount([
        {
          id: 'past-user',
          role: 'user',
          content: [
            { type: 'text', text: '请读合同' },
            { type: 'audio', audio: { data: 'private-voice', format: 'mp3' } },
          ],
          attachments: [
            {
              id: 'contract',
              name: '旧合同.pdf',
              type: 'document',
              contentType: 'application/pdf',
              status: { type: 'complete' },
              content: [
                { type: 'file', mimeType: 'application/pdf', data: 'JVBERg==' },
              ],
            },
            {
              id: 'diagram',
              name: '历史附图.png',
              type: 'image',
              contentType: 'image/png',
              status: { type: 'complete' },
              content: [{ type: 'image', image: png }],
            },
            {
              id: 'file-only-image',
              name: '仅文件截图.png',
              type: 'image',
              contentType: 'image/png',
              status: { type: 'complete' },
              file: new File([pngBytes], '仅文件截图.png', {
                type: 'image/png',
              }),
              content: [],
            },
          ],
        },
        {
          id: 'past-reply',
          role: 'assistant',
          content: [
            { type: 'text', text: '核对结果。' },
            { type: 'image', image: png, filename: '手绘草图.png' },
            {
              type: 'image',
              image:
                'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E',
              filename: '无法读取.svg',
            },
            { type: 'source', sourceType: 'url', id: 'missing-url' } as never,
            {
              type: 'file',
              mimeType: 'image/png',
              data: png,
              filename: '合同截图.png',
            },
            {
              type: 'file',
              mimeType: 'text/csv',
              data: 'Y29sdW1u',
              filename: '工作表.csv',
            },
            {
              type: 'file',
              mimeType: 'video/mp4',
              data: 'https://example.test/private.mp4',
              filename: '历史视频.mp4',
            },
            {
              type: 'file',
              mimeType: 'audio/mpeg',
              data: 'AA==',
              filename: '历史音频.mp3',
            },
            {
              type: 'unrecognized-fixture',
              data: 'private-unknown-payload',
            } as unknown as Exclude<
              ThreadMessageLike['content'],
              string
            >[number],
          ],
        },
      ]);
      expect(await screen.findByText('核对结果。')).toBeVisible();
      expect(screen.getByText('请读合同')).toBeVisible();
      expect(
        screen.getAllByText('此历史消息包含无法显示的内容。'),
      ).toHaveLength(4);
      expect(screen.getByLabelText('下载旧合同.pdf')).toHaveAttribute(
        'download',
        '旧合同.pdf',
      );
      expect(
        screen.getByRole('link', { name: '下载工作表.csv' }),
      ).toHaveAttribute('href', 'data:text/csv;base64,Y29sdW1u');
      for (const filename of ['手绘草图.png', '合同截图.png', '历史附图.png']) {
        expect(
          container.querySelector(`img[alt="${filename}"]`),
        ).toHaveAttribute('src', png);
      }
      expect(
        container.querySelector('img[alt="仅文件截图.png"]'),
      ).toHaveAttribute('src', 'blob:evidence-history-image');
      expect(screen.getByText('历史视频.mp4')).toBeVisible();
      expect(screen.getByText('历史音频.mp3')).toBeVisible();
      expect(
        screen.getAllByText('此历史音视频无法在对话中播放。'),
      ).toHaveLength(2);
      expect(
        container.querySelector('audio, video, [href*="private.mp4"]'),
      ).toBeNull();
      expect(container).not.toHaveTextContent('private-unknown-payload');
      fireEvent.click(screen.getByRole('button', { name: '复制' }));
      expect(writeText).toHaveBeenCalledExactlyOnceWith('核对结果。');
      expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(expect.any(File));
      unmount();
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(
        'blob:evidence-history-image',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('U1 preserves percent-encoded user and attachment images through the role-specific history readers', () => {
    const svg =
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
      );
    const { container } = mount([
      {
        role: 'user',
        id: 'original',
        content: [{ type: 'image', image: svg, filename: '用户流程图.svg' }],
        attachments: [
          {
            id: 'diagram',
            type: 'image',
            name: '附件流程图.svg',
            contentType: 'image/svg+xml',
            status: { type: 'complete' },
            content: [{ type: 'image', image: svg }],
          },
        ],
      },
      {
        role: 'assistant',
        id: 'answer',
        content: [
          { type: 'image', image: svg, filename: '非 Base64 的助手图片.svg' },
          { type: 'image', image: png, filename: '助手截图.png' },
        ],
      },
    ]);
    for (const name of ['用户流程图.svg', '附件流程图.svg']) {
      expect(container.querySelector(`img[alt="${name}"]`)).toHaveAttribute(
        'src',
        svg,
      );
    }
    expect(container.querySelector('img[alt="助手截图.png"]')).toHaveAttribute(
      'src',
      png,
    );
    expect(
      container.querySelector('img[alt="非 Base64 的助手图片.svg"]'),
    ).toBeNull();
    expect(screen.getByText('此历史消息包含无法显示的内容。')).toBeVisible();
  });

  it('U1 prefers a local attachment image over remote parts, keeps OCR and releases both preview URLs', () => {
    const first = new File([pngBytes], '原合同.png', { type: 'image/png' });
    const second = new File([pngBytes], '更换合同.png', { type: 'image/png' });
    const createObjectURL = vi.fn((file: Blob) =>
      file === first ? 'blob:original-contract' : 'blob:replacement-contract',
    );
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = createObjectURL;
        static override revokeObjectURL = revokeObjectURL;
      },
    );
    const history = (
      file: File,
      content: NonNullable<ThreadMessageLike['attachments']>[number]['content'],
    ) => (
      <ExternalThreadProvider
        adapter={{
          messages: [
            {
              role: 'user',
              id: 'history',
              content: '请核对合同',
              attachments: [
                {
                  id: 'contract',
                  type: 'image',
                  name: '合同截图.png',
                  contentType: file.type,
                  status: { type: 'complete' },
                  file,
                  content,
                },
              ],
            },
          ],
          convertMessage: (message) => message,
          onNew: vi.fn(),
        }}
      >
        <Thread />
      </ExternalThreadProvider>
    );
    try {
      const text = { type: 'text', text: '合同截图识别文字' } as const;
      const view = render(history(first, [text]));
      const attachment = screen.getByText('合同截图.png', {
        selector: 'summary',
      });
      const details = attachment.closest('details');
      assert(details);
      fireEvent.click(attachment);
      const image = () => details.querySelector('img[alt="合同截图.png"]');
      expect(image()).toHaveAttribute('src', 'blob:original-contract');
      expect(within(details).getByText(text.text)).toBeVisible();
      view.rerender(
        history(second, [
          { type: 'image', image: 'https://example.test/unavailable.png' },
          {
            type: 'file',
            mimeType: 'image/png',
            data: 'https://example.test/unavailable-file.png',
          },
          text,
        ]),
      );
      expect(image()).toHaveAttribute('src', 'blob:replacement-contract');
      expect(within(details).getByText(text.text)).toBeVisible();
      expect(details.querySelectorAll('img')).toHaveLength(1);
      expect(createObjectURL.mock.calls).toEqual([[first], [second]]);
      expect(revokeObjectURL.mock.calls).toEqual([['blob:original-contract']]);
      view.unmount();
      expect(revokeObjectURL.mock.calls).toEqual([
        ['blob:original-contract'],
        ['blob:replacement-contract'],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('selects a question by id without automatic dispatch and hides it while typing', async () => {
    const onNew = vi.fn(async () => undefined);
    const select = vi.fn();
    render(
      <ExternalThreadProvider
        adapter={{
          messages: [],
          convertMessage: (m) => m,
          suggestions: [
            {
              title: '如何核对期限？',
              prompt: '如何核对期限？',
              label: 'token',
            },
          ],
          onNew,
        }}
      >
        <ThreadFollowupSuggestions onSelect={select} />
        <ThreadComposer
          ComposerExtra={() => <button type="button">切换引擎</button>}
          placeholder="继续提问"
          multiline
          data-canvas-composer=""
        />
      </ExternalThreadProvider>,
    );
    const suggestions = screen.getByRole('group', { name: '建议问题' });
    expect(suggestions).toHaveClass('flex-nowrap', 'overflow-x-auto');
    const chip = within(suggestions).getByRole('button', {
      name: '如何核对期限？',
    });
    fireEvent.click(chip);
    expect(select).toHaveBeenCalledExactlyOnceWith('token');
    expect(onNew).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '添加附件' })).toBeNull();
    const input = screen.getByPlaceholderText('继续提问');
    expect(input).toHaveAttribute('data-canvas-composer');
    expect(input).toHaveAttribute('rows', '3');
    expect(screen.getByRole('button', { name: '切换引擎' })).toBeVisible();
    fireEvent.change(input, { target: { value: '我自己的问题' } });
    expect(screen.queryByRole('group', { name: '建议问题' })).toBeNull();
    expect(input).toHaveValue('我自己的问题');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    expect(onNew).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1));
    expect(input).toHaveValue('');
  });

  it('keeps an over-limit draft editable and blocks sending until it fits', async () => {
    const onNew = vi.fn(async () => undefined);
    render(
      <ExternalThreadProvider
        adapter={{ messages: [], convertMessage: (message) => message, onNew }}
      >
        <ThreadComposer compact sendLabel="继续提问" characterLimit={4} />
      </ExternalThreadProvider>,
    );
    const input = screen.getByRole('textbox');
    const send = screen.getByRole('button', { name: '继续提问' });
    expect(send).toHaveAttribute('aria-label', '继续提问');
    fireEvent.change(input, { target: { value: '中文审阅稿' } });
    expect(input).toHaveValue('中文审阅稿');
    expect(send).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNew).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '中文审阅' } });
    expect(send).toBeEnabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onNew).toHaveBeenCalledOnce());
  });

  it('regenerates the selected reply and downloads its Markdown', async () => {
    const onReload = vi.fn(async () => undefined);
    const createObjectURL = vi.fn(() => 'blob:reply');
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.download).toMatch(/\.md$/);
        expect(this.href).toBe('blob:reply');
      });
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = createObjectURL;
        static override revokeObjectURL = vi.fn();
      },
    );
    try {
      render(
        <ExternalThreadProvider
          adapter={{
            messages: [
              { id: 'user', role: 'user', content: '问' },
              { id: 'reply', role: 'assistant', content: '**答**' },
            ],
            convertMessage: (m) => m,
            onNew: vi.fn(),
            onReload,
          }}
        >
          <Thread />
        </ExternalThreadProvider>,
      );
      expect(screen.getByRole('button', { name: '复制' })).toBeVisible();
      const reload = screen.getByRole('button', { name: '重新生成' });
      expect(reload).toBeVisible();
      const more = screen.getByRole('button', { name: '更多操作' });
      expect(screen.queryByText('导出 Markdown')).toBeNull();
      more.focus();
      fireEvent.keyDown(more, { key: 'ArrowDown' });
      const menu = await screen.findByRole('menu', { name: '更多操作' });
      const download = within(menu).getByRole('menuitem', {
        name: '导出 Markdown',
      });
      await waitFor(() => expect(download).toHaveFocus());
      fireEvent.keyDown(download, { key: 'Enter' });
      expect(createObjectURL).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'text/markdown',
          size: new Blob(['**答**']).size,
        }),
      );
      expect(click).toHaveBeenCalledOnce();
      await waitFor(() => expect(more).toHaveFocus());
      fireEvent.click(reload);
      await waitFor(() =>
        expect(onReload).toHaveBeenCalledWith('user', expect.anything()),
      );
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('renders Markdown and official reasoning/tool disclosures without activating model HTML or URLs', async () => {
    const view = mount([
      { id: 'user', role: 'user', content: '来源是？' },
      {
        id: 'assistant',
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '对照台账' },
          {
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName: 'run_sensors',
            args: {},
            result: '通过',
          },
          {
            type: 'text',
            text: '**结果**：[网页](https://example.com) ![图像](https://example.com/p.png)\n\n<mark>HTML</mark>',
          },
        ],
      },
    ]);
    expect(
      await screen.findByText('结果', { selector: 'strong' }),
    ).toBeVisible();
    expect(screen.getByText('网页')).not.toHaveAttribute('href');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(view.container.querySelector('mark')).toBeNull();
    const reasoning = screen.getByRole('button', { name: /思考过程/ });
    expect(reasoning.closest('[data-slot="reasoning-root"]')).toHaveAttribute(
      'data-variant',
      'ghost',
    );
    expect(reasoning).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(reasoning);
    expect(await screen.findByText('对照台账')).toBeVisible();
    const toolGroup = screen.getByRole('button', {
      name: '已处理',
    });
    fireEvent.click(toolGroup);
    expect(
      view.container.querySelector('[data-status="ok"]'),
    ).toHaveTextContent('已处理');
    expect(screen.queryByText('run_sensors')).toBeNull();
  });
});
