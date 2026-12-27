import {
  isPartyRole,
  type EntityAST,
  type EntityId,
  type RelationshipAST,
} from '@evidence/schema';

export interface RepresentationRequest {
  readonly representativeRef: EntityId;
  readonly principalRef: EntityId;
  readonly roleRef: EntityId;
}

export type RepresentationDecision =
  | {
      readonly authorized: true;
      readonly relationshipId: RelationshipAST['id'];
    }
  | {
      readonly authorized: false;
      readonly reason:
        | 'assignment_missing'
        | 'assignment_ambiguous'
        | 'invalid_endpoints'
        | 'invalid_representative'
        | 'not_authorized';
    };

export const isRepresentationParty = (entity: EntityAST | undefined): boolean =>
  entity?.category === 'participant' && entity.kind === 'party';

/** Checks delegation on a validated snapshot, not direct role occupancy or tool access. */
export function checkRepresentation(
  document: {
    readonly entities: readonly EntityAST[];
    readonly relationships: readonly RelationshipAST[];
  },
  { representativeRef, principalRef, roleRef }: RepresentationRequest,
): RepresentationDecision {
  const resolve = (ref: EntityId) =>
    document.entities.find((entity) => entity.id === ref);
  if (
    !isRepresentationParty(resolve(principalRef)) ||
    !isPartyRole(resolve(roleRef))
  )
    return { authorized: false, reason: 'invalid_endpoints' };
  if (
    representativeRef === principalRef ||
    !isRepresentationParty(resolve(representativeRef))
  )
    return { authorized: false, reason: 'invalid_representative' };

  let assignment: RelationshipAST | undefined;
  for (const edge of document.relationships) {
    if (
      edge.kind !== 'plays_role' ||
      edge.sourceRef !== principalRef ||
      edge.targetRef !== roleRef
    )
      continue;
    if (assignment)
      return { authorized: false, reason: 'assignment_ambiguous' };
    assignment = edge;
  }
  if (!assignment) return { authorized: false, reason: 'assignment_missing' };
  return assignment.representativeRefs?.includes(representativeRef)
    ? { authorized: true, relationshipId: assignment.id }
    : { authorized: false, reason: 'not_authorized' };
}
