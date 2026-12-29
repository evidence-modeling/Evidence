import {
  type RelationshipAST,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  isPartyRole,
  type EntityAST,
  type EvidenceEntityAST,
  type EvidenceKind,
  type RoleEntityAST,
} from '@evidence/schema';

export type StoryEvidenceSlot = RoleEntityAST & { kind: 'evidence' };
export type StoryWorkObjectEntity = EvidenceEntityAST | StoryEvidenceSlot;
export type StoryWorkObjectKind = EvidenceKind | StoryEvidenceSlot['kind'];

export function isStoryEvidenceSlot(
  entity: EntityAST | undefined,
): entity is StoryEvidenceSlot {
  return entity?.category === 'role' && entity.kind === 'evidence';
}

export function isStoryWorkObject(
  entity: EntityAST | undefined,
): entity is StoryWorkObjectEntity {
  return entity?.category === 'evidence' || isStoryEvidenceSlot(entity);
}

/** A denial needs a possible caller, not necessarily an authorized one. */
export function isStoryCaller(
  role: EntityAST | undefined,
  issuance?: EntityAST,
): boolean {
  return (
    isPartyRole(role) ||
    (role?.category === 'role' &&
      role.kind === 'third_party' &&
      isFulfillmentConfirmation(issuance) &&
      role.contextRef === issuance.contextRef &&
      issuance.callbackRoleRefs?.includes(role.id) === true)
  );
}

export function isTerminalHandoff(
  entityRef: string,
  outgoing: readonly RelationshipAST[],
  resolve: (ref: string) => EntityAST | undefined,
): boolean {
  return outgoing.some(
    (edge) =>
      edge.sourceRef === entityRef &&
      edge.kind === 'references' &&
      edge.flowKind === 'escalation' &&
      edge.terminalRemedyKind !== undefined &&
      edge.terminalRemedyKind !== 'auto_expire' &&
      isFulfillmentRequest(resolve(edge.targetRef)),
  );
}

export function listStoryWorkObjects(
  entities: readonly EntityAST[],
): StoryWorkObjectEntity[] {
  return entities.filter(isStoryWorkObject);
}
