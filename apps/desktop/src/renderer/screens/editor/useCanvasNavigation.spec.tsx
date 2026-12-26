import { useState, useSyncExternalStore } from 'react';
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useCanvasProjection } from '@evidence/desktop-feature-canvas';
import { createDesktopFixture } from '@evidence/desktop-testing';
import { createModelSession } from '@evidence/model-session';
import { isContractContext, isFulfillmentRequest } from '@evidence/schema';
import { useCanvasNavigation } from './useCanvasNavigation';

it('folds every context, reveals one object and returns from contract focus to the saved board', () => {
  const document = createDesktopFixture();
  const session = createModelSession({ document });
  const graph = session.getGraph();
  const core = document.manifest.entryContextRefs.find((id) =>
    isContractContext(graph.getEntity(id)),
  )!;
  const request = graph.entitiesInContext(core).find(isFulfillmentRequest)!;
  const { result } = renderHook(() => {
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
      exitStageView: vi.fn(),
      setCameraFollowMode: vi.fn(),
      layout: { openCompanionGraph: vi.fn() },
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
    );
    return { navigation, collapsedContextIds, canvas };
  });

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
