import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  resolveCanvasIssueTarget,
  type FlowSimulationSnapshot,
  type ContextMembership,
} from '@evidence/canvas-interaction';
import {
  selectedNodeIdsOf,
  type ModelSelection,
} from '@evidence/model-session/view';
import type { FlowScenarioTrace, SensorIssue } from '@evidence/model-core';
import type { InquiryFocus } from '@evidence/desktop-contracts/agentIpc';
import { ownerContextOf, isContractContext } from '@evidence/schema';
import {
  useFlowHighlight,
  useContextScope,
  type CanvasFocusRequest,
  type CanvasViewTransform,
  type ZoomDirection,
} from '@evidence/desktop-feature-canvas';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { CompanionGraphRange } from './CompanionGraphPane';
import type { EditorSurfaces } from './useEditorSurfaces';

const outsideScope = (selection: ModelSelection, scope: ContextMembership) =>
  selection.kind === 'relationship'
    ? !scope.edgeIds.has(selection.edgeId)
    : selectedNodeIdsOf(selection).some(
        (id) => !scope.nodeIds.has(id) && !scope.contextIds.has(id),
      );

export const useCanvasNavigation = (
  state: Pick<
    EditorSessionState,
    'canvas' | 'document' | 'graph' | 'selection' | 'semantics'
  > & {
    session: Pick<
      EditorSessionState['session'],
      | 'clearSelection'
      | 'getSelection'
      | 'select'
      | 'selectAttribute'
      | 'selectEdge'
      | 'selectNodes'
    >;
  },
  surfaces: Pick<
    EditorSurfaces,
    | 'selectedScope'
    | 'setSelectedScope'
    | 'selectedFlowId'
    | 'activeFlowStep'
    | 'previewFlowStep'
    | 'setPreviewFlowStep'
    | 'collapsedContextIds'
    | 'setCollapsedContextIds'
    | 'setContextCollapsed'
    | 'closeDelivery'
    | 'closeGlossary'
    | 'domainFocus'
    | 'exitStageView'
    | 'setCameraFollowMode'
  > & {
    layout: Pick<EditorSurfaces['layout'], 'openCompanionGraph'>;
  },
  simulation: FlowSimulationSnapshot,
  localFlows: readonly FlowScenarioTrace[],
  currentFlows: readonly FlowScenarioTrace[],
  source?: { nodeId?: string },
) => {
  const {
    selectedScope,
    setSelectedScope,
    selectedFlowId,
    previewFlowStep,
    setPreviewFlowStep,
    collapsedContextIds,
    setCollapsedContextIds,
    setContextCollapsed,
    closeDelivery,
    closeGlossary,
  } = surfaces;
  const [rangeChoice, setRangeChoice] = useState<{
    flowId: string | null;
    range: CompanionGraphRange;
  }>();
  const setStoryRange = useCallback(
    (range: CompanionGraphRange) =>
      setRangeChoice({ flowId: selectedFlowId, range }),
    [selectedFlowId],
  );
  const { graph, selection, session } = state;
  const selectedEdge =
    selection.kind === 'relationship'
      ? graph.getRelationship(selection.edgeId)
      : undefined;
  const selectedRefs = selectedEdge
    ? [selectedEdge.sourceRef, selectedEdge.targetRef]
    : selection.kind === 'entities'
      ? [selection.primaryId]
      : [];
  const storyContext = source
    ? ownerContextOf(source.nodeId ? graph.getEntity(source.nodeId) : undefined)
    : localFlows.find(({ flowId }) => flowId === selectedFlowId)
        ?.primaryContextRef;
  const focusedContractId =
    [
      selectedScope,
      ...selectedRefs.map((id) => ownerContextOf(graph.getEntity(id))),
      storyContext,
      ...state.document.manifest.entryContextRefs,
    ].find((id) => id && isContractContext(graph.getEntity(id))) ??
    graph.entities().find(isContractContext)?.id;
  const hiddenOwners = state.canvas.projection.hiddenOwners;
  const { semantics } = state;
  const revealOwners = useCallback(
    (ref: string) => {
      const edge = semantics.getRelationship(ref);
      for (const endpoint of edge ? [edge.sourceRef, edge.targetRef] : [ref]) {
        const owner = hiddenOwners.get(endpoint);
        if (owner) setContextCollapsed(owner, false);
      }
    },
    [semantics, hiddenOwners, setContextCollapsed],
  );
  useEffect(() => {
    if (selection.kind === 'relationship') revealOwners(selection.edgeId);
    else selectedNodeIdsOf(selection).forEach(revealOwners);
  }, [selection, revealOwners]);
  const clearFoldedSelection = useCallback(
    (ids: ReadonlySet<string>) => {
      const current = session.getSelection();
      const inside = (ref: string) => {
        const owner = ownerContextOf(graph.getEntity(ref));
        return owner !== undefined && ids.has(owner);
      };
      if (current.kind === 'entities') {
        const remaining = current.nodeIds.filter((ref) => !inside(ref));
        if (remaining.length !== current.nodeIds.length)
          session.selectNodes(remaining, current.primaryId);
      } else if (current.kind === 'relationship') {
        const edge = graph.getRelationship(current.edgeId);
        if (edge && (inside(edge.sourceRef) || inside(edge.targetRef)))
          session.clearSelection();
      }
    },
    [graph, session],
  );
  const foldContext = useCallback(
    (id: string, collapsed: boolean) => {
      if (collapsed) clearFoldedSelection(new Set([id]));
      setContextCollapsed(id, collapsed);
    },
    [clearFoldedSelection, setContextCollapsed],
  );
  const flowHighlight = useFlowHighlight({
    graph: state.graph,
    canvas: state.canvas,
    selectedFlowId: source ? null : selectedFlowId,
    localFlows,
    currentFlows,
    simulation,
  });
  const storyRange =
    rangeChoice?.flowId === selectedFlowId ? rangeChoice.range : 'story';
  const [focusRequest, setFocusRequest] = useState<CanvasFocusRequest | null>(
    null,
  );
  const consumeFocusRequest = useCallback(
    (token: number) =>
      setFocusRequest((request) => (request?.token === token ? null : request)),
    [],
  );
  const [inquiryPreview, previewInquiry]: [
    InquiryFocus | null,
    (focus: InquiryFocus | null) => void,
  ] = useState<InquiryFocus | null>(null);
  const [zoomCommand, setZoomCommand] = useState<{
    direction: ZoomDirection;
    token: number;
  } | null>(null);
  useEffect(() => {
    setRangeChoice(undefined);
    if (selectedFlowId) {
      setFocusRequest(null);
      setZoomCommand(null);
    }
  }, [selectedFlowId]);
  const stepCount = flowHighlight?.orderedSteps.at(-1)?.sequence ?? 0;
  useEffect(() => {
    if (previewFlowStep !== null && previewFlowStep > stepCount)
      setPreviewFlowStep(null);
  }, [stepCount, previewFlowStep, setPreviewFlowStep]);
  const { membership, scope, scopeFor } = useContextScope(
    state.graph,
    semantics,
    state.canvas,
    selectedScope,
  );
  const changeScope = useCallback(
    (contextId: string | null) => {
      const next = scopeFor(contextId);
      setStoryRange('story');
      if (contextId) revealOwners(contextId);
      if (next && outsideScope(state.selection, next))
        state.session.clearSelection();
      setSelectedScope(next?.contextId ?? null);
    },
    [
      scopeFor,
      state.selection,
      state.session,
      revealOwners,
      setSelectedScope,
      setStoryRange,
    ],
  );
  // Deletion/undo and selection from inspectors, sensors or MCP must never
  // leave the editor inspecting an invisible, non-interactive object.
  useEffect(() => {
    if (
      selectedScope !== null &&
      (membership === null || outsideScope(state.selection, membership))
    )
      setSelectedScope(null);
  }, [selectedScope, membership, state.selection, setSelectedScope]);
  const tokenRef = useRef(0);
  // Following a source occurrence moves the camera, never the editing selection.
  const sourceNodeId = source?.nodeId;
  useEffect(() => {
    if (!sourceNodeId) return;
    const token = ++tokenRef.current;
    setFocusRequest({ nodeIds: [sourceNodeId], token });
    // A hidden companion may not have consumed this before the next sentence.
    return () => consumeFocusRequest(token);
  }, [sourceNodeId, consumeFocusRequest]);
  const [overviewActive, setOverviewActive] = useState(false);
  const [focusOrigin, setFocusOrigin] = useState<{
    viewport: CanvasViewTransform;
    selectedScope: string | null;
    selection: ModelSelection;
    collapsedContextIds: ReadonlySet<string>;
    overviewActive: boolean;
  }>();
  useEffect(() => {
    setOverviewActive(false);
  }, [selectedFlowId, surfaces.activeFlowStep]);

  const contextIds = useMemo(
    () => new Set(semantics.contextGroups.map(({ contextId }) => contextId)),
    [semantics],
  );
  const hasCollapsedContexts = hiddenOwners.size > 0;
  const canCollapseAll =
    contextIds.size > 0 &&
    (selectedScope !== null ||
      semantics.contextGroups.some(
        ({ contextId }) => !collapsedContextIds.has(contextId),
      ));
  const showAllContexts = (collapse: boolean) => {
    if (collapse) clearFoldedSelection(contextIds);
    setCollapsedContextIds(collapse ? contextIds : new Set());
    setSelectedScope(null);
    setOverviewActive(true);
    setFocusRequest({ fit: 'graph', token: ++tokenRef.current });
  };
  const focusContract = (viewport: CanvasViewTransform) => {
    if (!focusedContractId) return;
    const next = scopeFor(focusedContractId);
    if (!next) return;
    const current = session.getSelection();
    setFocusOrigin(
      (origin) =>
        origin ?? {
          viewport,
          selectedScope,
          selection: current,
          collapsedContextIds,
          overviewActive,
        },
    );
    if (current.kind === 'none' || outsideScope(current, next))
      session.select(focusedContractId);
    setContextCollapsed(focusedContractId, false);
    setSelectedScope(focusedContractId);
    setOverviewActive(true);
    setFocusRequest({ fit: 'scope', token: ++tokenRef.current });
  };
  const returnToOverview = () => {
    if (!focusOrigin) return;
    const origin = focusOrigin;
    const saved = origin.selection;
    if (saved.kind === 'entities') {
      if (saved.attributeName !== null && saved.nodeIds.length === 1)
        session.selectAttribute(saved.primaryId, saved.attributeName);
      else session.selectNodes(saved.nodeIds, saved.primaryId);
    } else if (saved.kind === 'relationship') session.selectEdge(saved.edgeId);
    else session.clearSelection();
    setCollapsedContextIds(origin.collapsedContextIds);
    setSelectedScope(origin.selectedScope);
    setOverviewActive(origin.overviewActive);
    setFocusOrigin(undefined);
    setFocusRequest({ viewport: origin.viewport, token: ++tokenRef.current });
  };

  const focusNode = useCallback(
    (
      nodeId: string,
      aboveAiDock = false,
      focusElement = false,
      attributeName: string | null = null,
    ) => {
      setStoryRange('story');
      revealOwners(nodeId);
      if (
        membership &&
        !membership.nodeIds.has(nodeId) &&
        !membership.contextIds.has(nodeId)
      )
        setSelectedScope(null);
      state.session.selectAttribute(nodeId, attributeName);
      tokenRef.current += 1;
      setFocusRequest({
        nodeId,
        token: tokenRef.current,
        aboveAiDock,
        focusElement,
      });
    },
    [state.session, membership, revealOwners, setSelectedScope, setStoryRange],
  );

  const focusEdge = useCallback(
    (edgeId: string) => {
      if (!semantics.getRelationship(edgeId)) return;
      setStoryRange('story');
      revealOwners(edgeId);
      if (membership && !membership.edgeIds.has(edgeId)) setSelectedScope(null);
      state.session.selectEdge(edgeId);
      tokenRef.current += 1;
      setFocusRequest({ edgeId, token: tokenRef.current });
    },
    [
      revealOwners,
      membership,
      setSelectedScope,
      setStoryRange,
      semantics,
      state.session,
    ],
  );

  const openInquiryLocation = useCallback(() => {
    previewInquiry(null);
    if (surfaces.domainFocus) surfaces.exitStageView();
    surfaces.layout.openCompanionGraph();
    surfaces.setCameraFollowMode('manual');
  }, [
    previewInquiry,
    surfaces.domainFocus,
    surfaces.exitStageView,
    surfaces.layout.openCompanionGraph,
    surfaces.setCameraFollowMode,
  ]);
  const focusInquiry = useCallback(
    (focus: InquiryFocus) => {
      if (focus.kind === 'relationship') {
        if (!semantics.getRelationship(focus.edgeId)) return;
        openInquiryLocation();
        focusEdge(focus.edgeId);
        return;
      }
      const nodeIds = focus.nodeIds.filter((id) => graph.getEntity(id));
      if (!nodeIds.length) return;
      openInquiryLocation();
      if (nodeIds.length === 1) {
        focusNode(nodeIds[0]);
        return;
      }
      setStoryRange('story');
      session.selectNodes(nodeIds);
      if (membership && outsideScope(session.getSelection(), membership))
        setSelectedScope(null);
      nodeIds.forEach(revealOwners);
      setFocusRequest({ nodeIds, token: ++tokenRef.current });
    },
    [
      focusEdge,
      focusNode,
      graph,
      membership,
      openInquiryLocation,
      revealOwners,
      semantics,
      session,
      setSelectedScope,
      setStoryRange,
    ],
  );

  const resolveIssueTarget = useCallback(
    (issue: SensorIssue) => resolveCanvasIssueTarget(semantics, issue),
    [semantics],
  );

  const focusIssue = useCallback(
    (issue: SensorIssue) => {
      const target = resolveIssueTarget(issue);
      if (target === null) return;
      if (target.kind !== 'node') setSelectedScope(null);
      if (target.kind === 'relationship') focusEdge(target.id);
      else focusNode(target.id, false, false, target.attributeName);
    },
    [resolveIssueTarget, focusEdge, focusNode, setSelectedScope],
  );

  const requestZoom = useCallback((direction: ZoomDirection) => {
    tokenRef.current += 1;
    setZoomCommand({ direction, token: tokenRef.current });
  }, []);

  const revealOnGraph = useCallback(
    (nodeId: string, attributeName: string | null = null) => {
      surfaces.exitStageView();
      surfaces.layout.openCompanionGraph();
      surfaces.setCameraFollowMode('manual');
      focusNode(nodeId, false, true, attributeName);
      closeGlossary();
      closeDelivery();
    },
    [
      focusNode,
      closeGlossary,
      closeDelivery,
      surfaces.exitStageView,
      surfaces.setCameraFollowMode,
      surfaces.layout.openCompanionGraph,
    ],
  );

  return {
    flowHighlight,
    storyRange,
    overviewActive,
    overviewActions: {
      collapseAll: canCollapseAll ? () => showAllContexts(true) : undefined,
      expandAll: hasCollapsedContexts
        ? () => showAllContexts(false)
        : undefined,
      focusContract: focusedContractId ? focusContract : undefined,
      returnToOverview: focusOrigin ? returnToOverview : undefined,
    },
    changeStoryRange: (range: CompanionGraphRange) => {
      setStoryRange(range);
      setSelectedScope(null);
      setOverviewActive(false);
    },
    locateChanges: (nodeIds: readonly string[]) => {
      setStoryRange('story');
      setSelectedScope(null);
      nodeIds.forEach(revealOwners);
      setFocusRequest({ nodeIds, token: ++tokenRef.current });
    },
    changeScope,
    foldContext,
    revealCollapsedNode: (id: string) => focusNode(id, false, true),
    scope,
    selectedScope: membership?.contextId ?? null,
    focusNode,
    focusEdge,
    focusInquiry,
    inquiryPreview,
    previewInquiry,
    focusIssue,
    resolveIssueTarget,
    focusRequest,
    consumeFocusRequest,
    zoomCommand,
    requestZoom,
    revealOnGraph,
  };
};

export type CanvasNavigation = ReturnType<typeof useCanvasNavigation>;
