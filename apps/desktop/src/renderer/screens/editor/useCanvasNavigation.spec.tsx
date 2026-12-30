import { useState, useSyncExternalStore } from 'react';
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useCanvasProjection } from '@evidence/desktop-feature-canvas';
import { createDesktopFixture } from '@evidence/desktop-testing';
import { createModelSession } from '@evidence/model-session';
import { isContractContext, isFulfillmentRequest } from '@evidence/schema';
import { useCanvasNavigation } from './useCanvasNavigation';

const setupNavigation = (followSource = false) => {
  const document = createDesktopFixture();
  const session = createModelSession({ document });
  const graph = session.getGraph();
  const core = document.manifest.entryContextRefs.find((id) =>
    isContractContext(graph.getEntity(id)),
  )!;
  const request = graph.entitiesInContext(core).find(isFulfillmentRequest)!;
  const setCameraFollowMode = vi.fn();
  const openCompanionGraph = vi.fn();
  const initialProps: { nodeId?: string } | undefined = followSource
    ? { nodeId: request.id }
    : undefined;
  const { result, rerender } = renderHook(
    (source: typeof initialProps) => {
      const [collapsedContextIds, setCollapsedContextIds] = useState<
        ReadonlySet<string>
      >(new Set());
      const [selectedScope, setSelectedScope] = useState<string | null>(null);
      const selection = useSyncExternalStore(
        session.subscribe,
        session.getSelection,
      );
      const { canvas, semantics } = useCanvasProjection(
        graph,
        collapsedContextIds,
      );
      const surfaces = {
        selectedScope,
        setSelectedScope,
        selectedFlowId: 'current-story',
        activeFlowStep: null,
        previewFlowStep: null,
        collapsedContextIds,
        setCollapsedContextIds,
        setContextCollapsed(id: string, collapsed: boolean) {
          setCollapsedContextIds((current) => {
            if (current.has(id) === collapsed) return current;
            const next = new Set(current);
            if (collapsed) next.add(id);
            else next.delete(id);
            return next;
          });
        },
        setPreviewFlowStep: vi.fn(),
        closeDelivery: vi.fn(),
        closeGlossary: vi.fn(),
        domainFocus: null,
        exitStageView: vi.fn(),
        setCameraFollowMode,
        layout: { openCompanionGraph },
      } satisfies Parameters<typeof useCanvasNavigation>[1];
      const state = { document, graph, session, selection, canvas, semantics };
      const navigation = useCanvasNavigation(
        state,
        surfaces,
        {
          activeStep: null,
          blockedScenes: new Set(),
          breachedStep: null,
          triggeredRuleCount: 0,
          forksByStep: new Map(),
        },
        [],
        [],
        source,
      );
      return { navigation, collapsedContextIds, canvas };
    },
    { initialProps },
  );
  return {
    result,
    rerender,
    session,
    graph,
    core,
    request,
    setCameraFollowMode,
    openCompanionGraph,
  };
};

it('frames a source operation without changing the model editing selection', () => {
  const { result, session, request } = setupNavigation(true);
  expect(result.current.navigation.focusRequest).toMatchObject({
    nodeIds: [request.id],
  });
  expect(session.getSelection()).toEqual({ kind: 'none' });
});

it('cancels a pending source camera move on prose without dropping explicit graph navigation', () => {
  const { result, rerender, request } = setupNavigation(true);
  rerender({});
  expect(result.current.navigation.focusRequest).toBeNull();
  rerender({ nodeId: request.id });
  act(() => result.current.navigation.focusNode(request.id));
  rerender({});
  expect(result.current.navigation.focusRequest).toMatchObject({
    nodeId: request.id,
  });
});

it('folds every context, reveals one object and returns from contract focus to the saved board', () => {
  const { result, session, graph, core, request } = setupNavigation();
  act(() => session.select(request.id));
  act(() => result.current.navigation.overviewActions.collapseAll!());
  const allIds = result.current.collapsedContextIds;
  expect(allIds).toEqual(
    new Set(
      graph
        .entities()
        .filter(({ category }) => category === 'context')
        .map(({ id }) => id),
    ),
  );
  expect(session.getSelection()).toEqual({ kind: 'none' });

  act(() => result.current.navigation.revealCollapsedNode(request.id));
  expect(result.current.collapsedContextIds).toEqual(
    new Set([...allIds].filter((id) => id !== core)),
  );
  const beforeFocus = result.current.collapsedContextIds;
  expect(
    result.current.canvas.layout.nodes
      .filter(({ nodeType }) => nodeType === 'virtual.collapsed_context')
      .every(({ contextId }) => contextId === null),
  ).toBe(true);
  expect(session.getSelection()).toMatchObject({ primaryId: request.id });
  expect(result.current.navigation.focusRequest).toMatchObject({
    nodeId: request.id,
    focusElement: true,
  });
  act(() => session.selectAttribute(request.id, request.attributes![0]!.name));
  const savedSelection = session.getSelection();

  const viewport = { x: 32, y: -171, zoom: 0.65 };
  act(() => result.current.navigation.overviewActions.focusContract!(viewport));
  expect(result.current.navigation.selectedScope).toBe(core);
  const otherContext = [...beforeFocus][0]!;
  act(() => result.current.navigation.foldContext(otherContext, false));
  expect(result.current.navigation.selectedScope).toBe(core);
  expect(session.getSelection()).toEqual(savedSelection);
  expect(result.current.collapsedContextIds.has(otherContext)).toBe(false);

  act(() => session.clearSelection());
  act(() => result.current.navigation.overviewActions.returnToOverview!());
  expect(result.current.navigation.selectedScope).toBeNull();
  expect(result.current.collapsedContextIds).toEqual(beforeFocus);
  expect(session.getSelection()).toEqual(savedSelection);
  expect(result.current.navigation.focusRequest).toMatchObject({ viewport });

  act(() => result.current.navigation.overviewActions.expandAll!());
  expect(result.current.collapsedContextIds.size).toBe(0);
  expect(session.getSelection()).toEqual(savedSelection);
});

it('leaves the selection, camera and story range alone until a reference is opened', () => {
  const {
    result,
    session,
    graph,
    request,
    setCameraFollowMode,
    openCompanionGraph,
  } = setupNavigation();
  act(() => {
    session.selectAttribute(request.id, request.attributes![0]!.name);
    result.current.navigation.changeStoryRange('step');
  });
  const selection = session.getSelection();
  const edgeId = graph.relationships()[0]!.id;
  const focus = { kind: 'relationship', edgeId } as const;

  act(() => result.current.navigation.previewInquiry(focus));
  expect(session.getSelection()).toEqual(selection);
  expect(result.current.navigation.storyRange).toBe('step');
  expect(result.current.navigation.focusRequest).toBeNull();
  expect(setCameraFollowMode).not.toHaveBeenCalled();
  expect(openCompanionGraph).not.toHaveBeenCalled();
  act(() => result.current.navigation.previewInquiry(null));
  expect(session.getSelection()).toEqual(selection);

  act(() =>
    result.current.navigation.focusInquiry({
      kind: 'relationship',
      edgeId: request.id,
    }),
  );
  expect(result.current.navigation.focusRequest).toBeNull();
  expect(session.getSelection()).toEqual(selection);

  act(() => result.current.navigation.focusInquiry(focus));
  expect(openCompanionGraph).toHaveBeenCalledOnce();
  expect(setCameraFollowMode).toHaveBeenCalledWith('manual');
  expect(result.current.navigation.focusRequest).toMatchObject({ edgeId });
  expect(session.getSelection()).toEqual({ kind: 'relationship', edgeId });
});
