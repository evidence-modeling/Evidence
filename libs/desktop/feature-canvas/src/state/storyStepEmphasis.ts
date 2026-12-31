import {
  type ContextScope,
  type DomainGraphLayout,
  type FlowHighlightResult,
} from '@evidence/canvas-interaction';

export function storyStepEmphasis(
  layout: DomainGraphLayout,
  flow: FlowHighlightResult | null,
  sequence: number | null,
): Pick<ContextScope, 'nodeIds' | 'edgeIds' | 'contextIds'> | null {
  const step = flow?.orderedSteps.find((step) => step.sequence === sequence);
  if (!flow || !step) return null;
  const participant = flow.stepParticipants.get(step.sequence);
  const nodeIds = new Set<string>();
  const contextIds = new Set<string>();
  const edgeIds = new Set<string>();
  const include = (id?: string | null) => {
    if (!id || nodeIds.has(id) || contextIds.has(id)) return;
    const node = layout.nodeById.get(id);
    if (node) {
      nodeIds.add(id);
      if (node.contextId) contextIds.add(node.contextId);
    } else {
      const group = layout.contextGroupById.get(id);
      if (group) contextIds.add(id);
    }
  };
  include(step.nodeId);
  include(step.workObjectRef);
  if (participant) {
    include(participant.actorNodeId);
    include(participant.recipientNodeId);
    for (const id of [
      ...participant.playedRoleNodeIds,
      ...participant.partyNodeIds,
      ...participant.supportingNodeIds,
    ])
      include(id);
  }
  const stepEdges = new Set([
    ...(participant?.linkEdgeIds ?? []),
    ...(participant?.roleifyEdgeIds ?? []),
    ...(participant?.supportingEdgeIds ?? []),
    ...(participant?.supportingRoleifyEdgeIds ?? []),
  ]);
  for (const edge of layout.edges) {
    if (
      !stepEdges.has(edge.relationshipId) &&
      !flow.edgeOverlays
        .get(edge.relationshipId)
        ?.badges.some((badge) => badge.sequence === sequence)
    )
      continue;
    edgeIds.add(edge.relationshipId);
    include(edge.sourceRef);
    include(edge.targetRef);
  }
  return { nodeIds, edgeIds, contextIds };
}
