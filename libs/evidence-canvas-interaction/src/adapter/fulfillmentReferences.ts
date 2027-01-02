import { isStoryEvidenceSlot } from '@evidence/model-core';
import type { DomainGraph, FulfillmentDefinition } from '@evidence/model-core';
import { isEvidenceEntity, type RelationshipAST } from '@evidence/schema';

export function isFulfillmentResultReference(
  graph: DomainGraph,
  edge: RelationshipAST,
) {
  if (edge.kind !== 'references' || edge.terminalRemedyKind) return false;
  const result = graph.getEntity(edge.sourceRef);
  const basis = graph.getEntity(edge.targetRef);
  if (
    !isEvidenceEntity(result) ||
    !isEvidenceEntity(basis) ||
    result.contextRef !== basis.contextRef ||
    (result.kind !== 'fulfillment_confirmation' &&
      result.kind !== 'other_evidence')
  )
    return false;
  return (
    basis.kind === 'fulfillment_request' ||
    (basis.kind === 'fulfillment_confirmation' &&
      (result.kind === 'other_evidence' ||
        (edge.flowKind ?? 'primary') === 'primary'))
  );
}

export function isConfirmationRoleReference(
  graph: DomainGraph,
  edge: RelationshipAST,
) {
  if (edge.kind !== 'references' || (edge.flowKind ?? 'primary') !== 'primary')
    return false;
  const request = graph.getEntity(edge.sourceRef);
  const role = graph.getEntity(edge.targetRef);
  return (
    request?.kind === 'fulfillment_request' &&
    isStoryEvidenceSlot(role) &&
    role.contextRef === request.contextRef
  );
}

export function localFulfillmentResultIds(
  graph: DomainGraph,
  definition: FulfillmentDefinition,
) {
  const members = new Set([definition.request.id]);
  for (const result of [...definition.confirmations, ...definition.proofs])
    if (result.contextRef === definition.request.contextRef)
      members.add(result.id);

  for (const id of members)
    for (const edge of graph.incoming(id))
      if (
        !members.has(edge.sourceRef) &&
        isFulfillmentResultReference(graph, edge)
      )
        members.add(edge.sourceRef);
  members.delete(definition.request.id);
  return members;
}
