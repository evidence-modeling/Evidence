import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { applyStoryCatalog, storySources } from '@evidence/model-core';
import { createEmptyDomainModel, type Story } from '@evidence/schema';
import { StoryCorrection } from './StoryCorrection';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { SourceStories } from './useSourceStories';

function setup() {
  const document = createEmptyDomainModel();
  const story: Story = {
    type: 'story',
    id: 'delivery',
    title: '交付',
    inputs: {},
    provenance: 'simulation',
    scenes: [
      {
        id: 'plan',
        title: '约定',
        steps: [{ kind: 'narrative', id: 'date', text: '周三交货' }],
      },
    ],
  };
  applyStoryCatalog(document, [
    story,
    {
      ...story,
      id: 'order',
      title: '订购',
      scenes: [
        {
          id: 'plan',
          title: '约定',
          steps: [
            {
              kind: 'reference',
              id: 'first',
              storyRef: story.id,
              bindings: {},
            },
            {
              kind: 'reference',
              id: 'second',
              storyRef: story.id,
              bindings: {},
            },
          ],
        },
      ],
    },
  ]);
  const line = {
    key: 'second.date',
    text: '周三交货',
    sectionId: 'plan',
    group: '约定',
  };
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const requestEdit = vi.fn(() => promise);
  const revision = vi.fn(() => 4);
  const onSaved = vi.fn();
  const props = {
    state: {
      persistenceId: 'current',
      persistenceRevision: 4,
      document,
      persistence: { kind: 'persisted' },
      runtimeConnected: true,
      session: {
        revision,
        getDocument: () => document,
        requestEdit,
        isDocumentLocked: () => false,
      },
    } as unknown as EditorSessionState,
    modeling: { modelActionsBlocked: false } as EditorModeling,
    sources: {
      focused: line,
      current: storySources(document).businessStories.find(
        ({ id }) => id === 'order',
      ),
    } as SourceStories,
    line,
    onClose: vi.fn(),
    onSaved,
  };
  const view = render(<StoryCorrection {...props} />);
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: '仅修改当前实例' }));
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '周四交货' },
  });
  fireEvent.click(screen.getByRole('button', { name: '预览变更' }));
  return { ...view, props, onSaved, revision, requestEdit, resolve };
}

it('never writes during preview, and notifies the reader only after the acknowledged edit replaces the form', async () => {
  const { unmount, onSaved, requestEdit, resolve } = setup();
  const confirm = screen.getByRole('button', { name: '确认修改并保存' });
  expect(confirm).toBeDisabled();
  expect(requestEdit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(confirm);
  expect(requestEdit).toHaveBeenCalledWith(
    expect.objectContaining({ operator: 'upsert_stories' }),
    { expectedRevision: 4 },
  );
  expect(onSaved).not.toHaveBeenCalled();
  unmount();
  await act(async () => resolve(true));
  expect(onSaved).toHaveBeenCalledTimes(1);
});

it('revokes approval on conflict and refuses a stale preview even before the next render', () => {
  const { props, rerender, revision, requestEdit } = setup();
  fireEvent.click(screen.getByRole('checkbox'));
  rerender(
    <StoryCorrection
      {...props}
      state={{
        ...props.state,
        persistence: { kind: 'conflict', error: '版本冲突' },
      }}
    />,
  );
  rerender(<StoryCorrection {...props} />);
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  fireEvent.click(screen.getByRole('checkbox'));
  revision.mockReturnValue(5);
  fireEvent.click(screen.getByRole('button', { name: '确认修改并保存' }));
  expect(screen.getByRole('alert')).toHaveTextContent('模型已变化');
  expect(requestEdit).not.toHaveBeenCalled();
});
