import { Position, type Edge, type Node, type NodeHandle } from '@xyflow/react';

import {
  routeStraightEdgeBetweenBoxes,
  type CollapsedContextProjection,
  type ContextScope,
  type ContextNodeType,
  type EntityLeafNodeType,
  type VirtualNodeType,
  type DomainGraphLayout,
  type LiveChainOverlaySnapshot,
  type LiveChainEdge,
  type FlowEdgeOverlay,
  type FlowHighlightResult,
  type FlowNodeOverlay,
  type LayoutEdge,
  type LayoutNode,
} from '@evidence/canvas-interaction';
import {
  primaryNodeIdOf,
  selectedNodeIdsOf,
  selectedEdgeIdOf,
  type ModelSelection,
} from '@evidence/model-session/view';
import {
  relationshipCapabilities,
  type DomainGraph,
  type SensorSeverity,
  type DiagnosticIndex,
  type DocumentCardField,
  type StoryScene,
  type StoryFieldHop,
} from '@evidence/model-core';
import { NODE_STRATEGY_MANIFEST } from './nodes';

import type { CardSummary } from './cardSummary';
import type {
  ModelOverlay,
  OverlayChange,
} from '@evidence/desktop-contracts/canvas';

export interface EntityNodeData extends Record<string, unknown> {
  node: LayoutNode;
  summary: CardSummary;
  flowOverlay?: FlowNodeOverlay;
  fallbackSteps: FlowHighlightResult['orderedSteps'];
  storyStep?: number;
  storyName?: string;
  storyResponsibleParty?: string;
  storySummary?: readonly Pick<DocumentCardField, 'name' | 'label' | 'value'>[];
  onEvidencePath?: boolean;
  stepMuted: boolean;
  selected: boolean;
  primarySelected: boolean;
  highlighted: boolean;
  dimmed: boolean;
  outOfScope: boolean;
}

export interface ContextNodeData extends Record<string, unknown> {
  contextId: string;
  label: string;
  highlighted: boolean;
  dimmed: boolean;
  outOfScope: boolean;
  removals?: { nodes: number; edges: number };
  negotiationCount?: number;
}

export interface FulfillmentEdgeData extends Record<string, unknown> {
  edge: LayoutEdge;
  selected: boolean;
  modeled: boolean;
  isCrossContext: boolean;
  canRoleify: boolean;
  canSetCardinality: boolean;
  flowOverlay?: FlowEdgeOverlay;
  chain?: LiveChainEdge;
  activeVisit?: FlowEdgeOverlay['badges'][number];
  onEvidencePath?: boolean;
  stepMuted: boolean;
  label: string;
  hiddenLabels?: readonly string[];
  hoverRole: 'outgoing' | 'incoming' | 'plays_role' | 'signs' | null;
  cardinality: {
    source?: { min: number; max: number | 'many' };
    target?: { min: number; max: number | 'many' };
  };
  highlighted: boolean;
  hovered: boolean;
  dimmed: boolean;
  outOfScope: boolean;
  diagnosticSeverity: SensorSeverity | null;
  reviewChange?: OverlayChange;
}

type TypedFlowNode<
  Data extends Record<string, unknown>,
  Type extends string,
> = Node<Data, Type> & { type: Type };

export type EntityFlowNode = TypedFlowNode<EntityNodeData, EntityLeafNodeType>;
export type ContextFlowNode = TypedFlowNode<ContextNodeData, ContextNodeType>;
export type CollapsedContextFlowNode = TypedFlowNode<
  EntityNodeData,
  VirtualNodeType
>;
export type FulfillmentFlowEdge = Edge<FulfillmentEdgeData, 'fulfillmentEdge'>;
export type CanvasFlowNode =
  | EntityFlowNode
  | ContextFlowNode
  | CollapsedContextFlowNode;
export type CanvasFlowEdge = FulfillmentFlowEdge;

export interface ConvertLayoutInput {
  layout: DomainGraphLayout;
  graph: DomainGraph;
  selection: ModelSelection;
  highlightedNodeIds: ReadonlySet<string>;
  highlightedEdgeIds: ReadonlySet<string>;
  highlightedContextIds: ReadonlySet<string>;
  dimmed: boolean;
  scope: ContextScope | null;
  overlay: ModelOverlay | null;
  edgeOrigins?: CollapsedContextProjection['edgeOrigins'];
  diagnostics?: DiagnosticIndex;
  summaries: ReadonlyMap<string, CardSummary>;
  hoveredEdgeId: string | null;
  focusNodeId?: string | null;
  flowHighlight?: FlowHighlightResult | null;
  activeFlowStep?: number | null;
  activeStoryPath?: Pick<
    ContextScope,
    'nodeIds' | 'contextIds' | 'edgeIds'
  > | null;
  storyScenes?: ReadonlyMap<number, Pick<StoryScene, 'activity'>>;
  traceHop?: StoryFieldHop;
  storySummaries?: ReadonlyMap<
    number,
    NonNullable<EntityNodeData['storySummary']>
  >;
  hiddenLabels?: ReadonlyMap<string, readonly string[]>;
}

export const convertLayoutToReactFlow = ({
  layout,
  graph,
  selection,
  highlightedNodeIds,
  highlightedEdgeIds,
  highlightedContextIds,
  dimmed,
  scope,
  overlay,
  edgeOrigins,
  diagnostics,
  summaries,
  hoveredEdgeId,
  focusNodeId = primaryNodeIdOf(selection),
  flowHighlight = null,
  activeFlowStep = null,
  activeStoryPath = null,
  storySummaries,
  storyScenes,
  traceHop,
  hiddenLabels,
}: ConvertLayoutInput): {
  nodes: CanvasFlowNode[];
  edges: CanvasFlowEdge[];
} => {
  const selectedNodes = new Set(selectedNodeIdsOf(selection));
  const primaryId = primaryNodeIdOf(selection);
  const nodes: CanvasFlowNode[] = [];
  const dimUnrelated = flowHighlight !== null || dimmed;
  const stepsBySequence = new Map(
    flowHighlight?.orderedSteps.map((step) => [step.sequence, step]),
  );

  const storyStepByNode = new Map<
    string,
    FlowHighlightResult['orderedSteps'][number] | null
  >();
  for (const step of stepsBySequence.values()) {
    if (step.progressState === 'blocked') continue;
    const remember = (id: string) => {
      const existing = storyStepByNode.get(id);
      if (step.sequence === activeFlowStep || existing === undefined)
        storyStepByNode.set(id, step);
      else if (existing?.sequence !== activeFlowStep)
        storyStepByNode.set(id, null);
    };
    remember(step.objectRef);
    if (step.collapsedContextId && step.nodeId) remember(step.nodeId);
  }

  const active =
    activeFlowStep === null
      ? undefined
      : storyScenes?.get(activeFlowStep)?.activity;
  const names = new Map<string, string>();
  if (active) {
    for (const role of [active.actor, active.recipient]) {
      if (!role?.instanceName) continue;
      names.set(role.roleId, `${role.instanceName}（${role.roleLabel}）`);
      const [party] = role.parties;
      const other = role === active.actor ? active.recipient : active.actor;
      if (
        party &&
        role.parties.length === 1 &&
        !other?.parties.some(({ partyId }) => partyId === party.partyId)
      )
        names.set(party.partyId, role.instanceName);
    }
  }
  for (const group of layout.contextGroups) {
    const related = (flowHighlight?.contextIds ?? highlightedContextIds).has(
      group.contextId,
    );
    const highlighted =
      activeStoryPath?.contextIds.has(group.contextId) ?? related;
    const outOfScope = scope !== null && !scope.contextIds.has(group.contextId);

    nodes.push({
      id: group.contextId,
      type: group.nodeType,
      position: { x: group.box.x, y: group.box.y },
      handles: edgeHandles(group.box.width, group.box.height),
      draggable: false,
      selectable:
        NODE_STRATEGY_MANIFEST[group.nodeType].capabilities.selectable,
      connectable: false,
      initialWidth: group.box.width,
      initialHeight: group.box.height,
      style: {
        width: group.box.width,
        height: group.box.height,
        cursor: 'inherit',
        zIndex: 0,
      },
      data: {
        contextId: group.contextId,
        label: group.entity.label,
        removals: overlay?.contextRemovals.get(group.contextId),
        ...(graph.getEntity(group.contextId)?.kind === 'pre_contract' && {
          negotiationCount: graph.negotiationRounds(group.contextId).length,
        }),
        highlighted,
        dimmed: dimUnrelated && !related && !highlighted,
        outOfScope,
      },
    });
  }

  for (const node of layout.nodes) {
    const outOfScope = scope !== null && !scope.nodeIds.has(node.nodeId);
    const flowOverlay = flowHighlight?.nodeOverlays.get(node.nodeId);
    const onEvidencePath = activeStoryPath?.nodeIds.has(node.nodeId);
    const related = flowHighlight
      ? !!flowOverlay
      : highlightedNodeIds.has(node.nodeId);
    const highlighted = onEvidencePath ?? related;
    const source = traceHop?.entityId === node.nodeId ? traceHop : undefined;
    const storyStep =
      source?.stepIndex !== undefined
        ? stepsBySequence.get(source.stepIndex)
        : storyStepByNode.get(node.nodeId);
    const summary = summaries.get(node.nodeId);
    const activity =
      storyStep && storyScenes?.get(storyStep.sequence)?.activity;
    const responsibleParty =
      activity && summary?.responsibilityRef
        ? [activity.actor, activity.recipient].find(
            (role) => role?.roleId === summary.responsibilityRef,
          )
        : undefined;

    nodes.push({
      id: node.nodeId,
      type: node.nodeType,
      selectable: NODE_STRATEGY_MANIFEST[node.nodeType].capabilities.selectable,
      position: { x: node.box.x, y: node.box.y },
      ...(node.contextId === null ? {} : { parentId: node.contextId }),
      zIndex: node.straddlesBoundary ? 4 : 3,
      draggable: false,
      connectable: false,
      initialWidth: node.box.width,
      initialHeight: node.box.height,
      handles: edgeHandles(node.box.width, node.box.height),
      style: {
        width: node.box.width,
        height: node.box.height,
      },
      data: {
        node: {
          ...node,
          box: { ...node.box, x: 0, y: 0 },
        },
        summary: summary ?? {
          attributes: [],
          totalAttributes: 0,
          derivedCount: 0,
          keyDataCount: 0,
          rules: [],
          partyBadge: null,
          subjectMatters: [],
          compensation: false,
          terminalRemedies: [],
          responsibility: null,
          responsibilityRef: null,
        },
        selected: selectedNodes.has(node.nodeId),
        primarySelected: primaryId === node.nodeId,
        highlighted,
        flowOverlay,
        fallbackSteps:
          flowHighlight && flowOverlay
            ? flowOverlay.fallbackSequences.map(
                (sequence) => stepsBySequence.get(sequence)!,
              )
            : [],
        storyStep: storyStep?.sequence,
        storyName: names.get(node.entity.id),
        storyResponsibleParty: responsibleParty?.instanceName,
        storySummary: source
          ? [
              {
                name: source.fieldName,
                label: source.fieldLabel,
                value: source.value,
              },
            ]
          : storyStep?.objectRef === node.nodeId
            ? storySummaries?.get(storyStep.sequence)
            : undefined,
        onEvidencePath,
        stepMuted:
          !overlay?.marks.has(node.nodeId) &&
          !!flowOverlay &&
          (onEvidencePath === undefined
            ? !flowOverlay.participantRole &&
              (flowOverlay.progressState
                ? flowOverlay.progressState !== 'active'
                : activeFlowStep !== null &&
                  !flowOverlay.sequences.includes(activeFlowStep))
            : !onEvidencePath),
        dimmed:
          dimUnrelated &&
          !related &&
          !highlighted &&
          !selectedNodes.has(node.nodeId) &&
          !overlay?.marks.has(node.nodeId),
        outOfScope,
      },
    });
  }

  const placed = new Set(nodes.map((node) => node.id));
  const edges: CanvasFlowEdge[] = [];

  for (const edge of layout.edges) {
    if (!placed.has(edge.sourceRef) || !placed.has(edge.targetRef)) continue;

    const relationship = graph.getRelationship(edge.relationshipId);
    const target =
      edge.kind === 'references' && graph.getEntity(edge.targetRef);
    const selected = selectedEdgeIdOf(selection) === edge.relationshipId;
    const severity = diagnostics?.get(edge.relationshipId)?.severity ?? null;
    const reviewChange =
      overlay?.edgeMarks.get(edge.relationshipId) ??
      edgeOrigins
        ?.get(edge.relationshipId)
        ?.relationshipIds.map((id) => overlay?.edgeMarks.get(id))
        .find((change) => change !== undefined);
    const incident =
      edge.sourceRef === focusNodeId || edge.targetRef === focusNodeId;
    const flowOverlay = flowHighlight?.edgeOverlays.get(edge.relationshipId);
    const activeVisit = flowOverlay?.badges.find(
      (b) => b.sequence === activeFlowStep,
    );
    const onEvidencePath = activeStoryPath?.edgeIds.has(edge.relationshipId);
    const related = flowHighlight
      ? !!flowOverlay
      : selected || incident || highlightedEdgeIds.has(edge.relationshipId);
    const highlighted = onEvidencePath ?? related;
    const hoverRole =
      flowHighlight || !incident || edge.kind === 'role_refs'
        ? null
        : edge.kind === 'plays_role' || edge.kind === 'signs'
          ? edge.kind
          : edge.sourceRef === focusNodeId
            ? 'outgoing'
            : 'incoming';
    const supportsCardinality =
      edge.kind === 'references' || edge.kind === 'signs';

    edges.push({
      id: edge.relationshipId,
      type: 'fulfillmentEdge',
      source: edge.sourceRef,
      target: edge.targetRef,
      sourceHandle: 'source',
      targetHandle: 'target',
      selectable: false,
      focusable: false,
      zIndex:
        activeVisit || onEvidencePath ? 6 : highlighted || reviewChange ? 5 : 2,
      data: {
        edge,
        selected,
        modeled: !!relationship,
        ...(relationship
          ? relationshipCapabilities(graph, relationship)
          : {
              isCrossContext: false,
              canRoleify: false,
              canSetCardinality: false,
            }),
        flowOverlay,
        activeVisit,
        onEvidencePath,
        stepMuted:
          !reviewChange &&
          !!flowOverlay &&
          (onEvidencePath === undefined
            ? !flowOverlay.participantLink &&
              (flowOverlay.progressState
                ? flowOverlay.progressState !== 'active'
                : activeFlowStep !== null && !activeVisit)
            : !onEvidencePath),
        label:
          edge.kind === 'signs' && relationship
            ? `《${graph.getEntity(edge.sourceRef)?.label}》→ 签约创建 →《${graph.getEntity(edge.targetRef)?.label}》`
            : target &&
                target.category === 'role' &&
                (target.kind === 'domain' || target.kind === 'third_party')
              ? `能力依赖 · ${target.label} · ${relationship?.label ?? edge.label}`
              : (relationship?.label ?? edge.label),
        hiddenLabels: hiddenLabels?.get(edge.relationshipId),
        hoverRole,
        cardinality: {
          ...(!supportsCardinality ||
          relationship?.sourceCardinality === undefined
            ? {}
            : { source: relationship.sourceCardinality }),
          ...(!supportsCardinality ||
          relationship?.targetCardinality === undefined
            ? {}
            : { target: relationship.targetCardinality }),
        },
        highlighted,
        hovered:
          (!flowHighlight ||
            !!hiddenLabels?.get(edge.relationshipId)?.length) &&
          hoveredEdgeId === edge.relationshipId,
        dimmed: dimUnrelated && !related && !highlighted && !reviewChange,
        outOfScope: scope !== null && !scope.edgeIds.has(edge.relationshipId),
        diagnosticSeverity: severity,
        reviewChange,
      },
    });
  }

  return { nodes, edges };
};

export function projectLiveChainEdges(
  layout: DomainGraphLayout,
  snapshot: LiveChainOverlaySnapshot,
  scope: ContextScope | null,
): CanvasFlowEdge[] {
  return snapshot.edges.flatMap((chain) => {
    const { source, target, stepRef, label } = chain;
    if (scope && (!scope.nodeIds.has(source) || !scope.nodeIds.has(target)))
      return [];
    const from = layout.nodeById.get(source);
    const to = layout.nodeById.get(target);
    if (!from || !to) return [];
    const points =
      layout.edges.find(
        (edge) => edge.sourceRef === source && edge.targetRef === target,
      )?.points ??
      layout.fulfillmentPairs.find(
        (pair) => pair.requestId === source && pair.confirmationId === target,
      )?.points ??
      routeStraightEdgeBetweenBoxes(from.worldBox, to.worldBox);
    const startPoint = points?.[0];
    const endPoint = points?.at(-1);
    if (!points || !startPoint || !endPoint) return [];
    const id = `chain:${stepRef}`;
    const crossContext = from.contextId !== to.contextId;
    return [
      {
        id,
        type: 'fulfillmentEdge',
        source,
        target,
        sourceHandle: 'source',
        targetHandle: 'target',
        selectable: false,
        focusable: false,
        zIndex: 2,
        data: {
          edge: {
            relationshipId: id,
            sourceRef: source,
            targetRef: target,
            kind: 'references',
            label,
            points,
            route: { startPoint, bendPoints: points.slice(1, -1), endPoint },
            crossContext,
            dashed: true,
            arrow: true,
          },
          chain,
          label,
          modeled: false,
          highlighted: false,
          hovered: false,
          dimmed: false,
          outOfScope: false,
          selected: false,
          isCrossContext: crossContext,
          canRoleify: false,
          canSetCardinality: false,
          stepMuted: false,
          hoverRole: null,
          cardinality: {},
          diagnosticSeverity: null,
        },
      },
    ];
  });
}

const edgeHandles = (width: number, height: number): NodeHandle[] => [
  {
    type: 'source',
    id: 'source',
    position: Position.Right,
    x: width,
    y: height / 2,
    width: 1,
    height: 1,
  },
  {
    type: 'target',
    id: 'target',
    position: Position.Left,
    x: 0,
    y: height / 2,
    width: 1,
    height: 1,
  },
];

export const boundsOf = (
  layout: DomainGraphLayout,
  scope: ContextScope | null,
): { x: number; y: number; width: number; height: number } => {
  const bounds = scope?.bounds ?? layout.bounds;

  return {
    x: bounds.x,
    y: bounds.y,
    width: Math.max(1, bounds.width),
    height: Math.max(1, bounds.height),
  };
};
