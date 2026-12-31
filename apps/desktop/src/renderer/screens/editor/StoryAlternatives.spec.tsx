import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { installDesktopApi } from '@evidence/desktop-testing/desktopApi';
import {
  applyStorySources,
  authoredStories,
  resolveStoryTraces,
  storySources,
} from '@evidence/model-core';
import { createFinanceReplayFixture } from '@evidence/model-core/testing';
import { createModelSession } from '@evidence/model-session';
import type { DomainModelDocument } from '@evidence/schema';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import { StoryAlternatives } from './StoryAlternatives';
import { alternativeScope } from './storyAlternativeModel';
import { useSourceStories } from './useSourceStories';

function reader(document: DomainModelDocument, id: string, stepRef: string) {
  const session = createModelSession({ document });
  const graph = session.getGraph();
  const flows = resolveStoryTraces(document, undefined, graph);
  const state = { document, graph, flows, persistenceRevision: 1, session };
  const { result } = renderHook(() =>
    useSourceStories(state, {
      sourceCursor: { id, stepRef },
      setSourceCursor: vi.fn(),
      canvasLens: 'business',
      stageView: { kind: 'story', flowId: id },
      closeDeliveryForAction: vi.fn(),
      showEngineering: vi.fn(),
      exitStageView: vi.fn(),
      clearStoryLocation: vi.fn(),
    }),
  );
  return { state, sources: result.current };
}

it('bounds omissions by the selected occurrence and never offers a read or a later receipt', () => {
  const document = createDesktopStoryFixture();
  const set = storySources(document);
  const source = set.fulfillmentStories[0]!;
  const first = source.steps[0]!;
  source.steps.splice(1, 0, {
    operation: 'read',
    id: 'check',
    scope: 'public',
    activity: '查看协议',
    targetRef: first.id,
    actorRef: first.actorRef,
    evidenceRef: first.evidenceRef,
  });
  set.businessStories.push({
    id: 'twice',
    type: 'business_story',
    title: '两次采购',
    inputs: {},
    provenance: 'simulation',
    scenes: ['first', 'repeat'].map((id) => ({
      id,
      title: id,
      sectionId: id,
      kind: 'fulfillment',
      storyRef: source.id,
      bindings: {},
    })),
  });
  applyStorySources(document, set);
  const { state, sources } = reader(document, 'twice', 'repeat#check');
  expect(
    alternativeScope(state, sources, 'repeat#check')?.choices.map(
      ({ ref }) => ref,
    ),
  ).toEqual(['first#step-1', 'first#step-2', 'first#step-3', 'repeat#step-1']);
});

it('selects the second request when exploring a confirmation of the second call', () => {
  const document = createDesktopStoryFixture();
  const set = storySources(document);
  set.businessStories.push({
    id: 'orders',
    type: 'business_story',
    title: '两组采购',
    inputs: {},
    provenance: 'simulation',
    scenes: ['a', 'b'].map((id) => ({
      id,
      sectionId: id,
      title: id,
      kind: 'fulfillment',
      storyRef: 'procurement',
      bindings: {},
    })),
  });
  applyStorySources(document, set);
  const { state, sources } = reader(document, 'orders', 'b#step-3');
  const scope = alternativeScope(state, sources, 'b#step-3')!;
  expect(scope.requests[scope.selected]?.ref).toBe('b#step-2');
});

it('exposes an inherited receipt and the concrete return rather than the unbound slot', () => {
  const { model } = createFinanceReplayFixture('shared');
  const { state, sources } = reader(model, 'accounting', 'root#finance-slot');
  const refs = alternativeScope(
    state,
    sources,
    'root#finance-slot',
  )!.choices.map(({ ref }) => ref);
  expect(refs).toContainEqual(expect.stringMatching(/payment#request$/));
  expect(refs.at(-1)).toMatch(/finance#return$/);
  expect(refs).not.toContain('root#finance-slot');
});

it('requires new approval after a revision change and creates a separate simulated variant of a record', async () => {
  const document = createDesktopStoryFixture();
  const { state, sources } = reader(
    document,
    'procurement',
    'procurement#step-2',
  );
  const original = authoredStories(document);
  let revision = 1;
  const requestEdit = vi.fn(
    async (command: Parameters<typeof state.session.dispatch>[0]) => {
      state.session.dispatch(command);
      revision++;
      return true;
    },
  );
  const session: Pick<
    EditorSessionState['session'],
    'getDocument' | 'isDocumentLocked' | 'requestEdit' | 'revision'
  > = {
    getDocument: state.session.getDocument,
    isDocumentLocked: state.session.isDocumentLocked,
    requestEdit,
    revision: () => revision,
  };
  const client = new QueryClient();
  const view = () => (
    <QueryClientProvider client={client}>
      <StoryAlternatives
        state={{
          ...state,
          session,
          persistenceRevision: revision,
          persistenceId: 'session',
          rootPath: '/project',
          runtimeConnected: true,
          reloadError: null,
          persistence: { kind: 'persisted' },
        }}
        modeling={{ modelActionsBlocked: false } as EditorModeling}
        sources={sources}
        line={sources.focused!}
        onClose={vi.fn()}
      />
    </QueryClientProvider>
  );
  installDesktopApi({ storySource: () => ({ document }) });
  const { rerender } = render(view());
  const preview = () => {
    fireEvent.click(screen.getByRole('button', { name: '补充分支' }));
    fireEvent.change(screen.getByLabelText('分支条件'), {
      target: { value: '无法交货' },
    });
    fireEvent.change(screen.getByLabelText('发生这种情况时，谁要做什么？'), {
      target: { value: '采购方联系供货方。' },
    });
    fireEvent.click(screen.getByRole('button', { name: '预览分支' }));
    expect(screen.getByRole('button', { name: '确认添加分支' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /允许本次修改模型/ }));
  };
  preview();
  revision++;
  fireEvent.click(screen.getByRole('button', { name: '确认添加分支' }));
  expect(requestEdit).not.toHaveBeenCalled();
  rerender(view());
  preview();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '确认添加分支' }));
  });
  expect(requestEdit).toHaveBeenCalledWith(expect.anything(), {
    expectedRevision: 2,
  });
  const stories = authoredStories(state.session.getDocument());
  expect(stories).toEqual(expect.arrayContaining(original));
  expect(stories.find(({ title }) => title === '无法交货')).toMatchObject({
    provenance: 'simulation',
    tags: ['variation:procurement'],
    scenes: [
      {
        steps: [
          expect.objectContaining({ kind: 'narrative' }),
          { kind: 'narrative', id: 'disposition', text: '采购方联系供货方。' },
        ],
      },
    ],
  });
});
