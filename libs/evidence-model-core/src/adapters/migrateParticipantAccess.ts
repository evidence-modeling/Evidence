import {
  EntityIdSchema,
  expectedStoryRejectionStatus,
  type DomainModelDocument,
  type ParticipantAccess,
} from '@evidence/schema';
import { expandWriteRoles } from '../model/participantAccess.js';
import { resourcePrograms, queryPrograms } from '../story/operationFacts.js';

/** The only legacy boundary. Convert before validation and never emit the obsolete field.
 * A played role cannot become global, even if the player is invalid for this root.
 * Preserve prior successful query scopes, not a blanket read grant to every writer.
 * Entitlement queries require a real policy; an old callback cannot be inferred as CEL.
 */
export function migrateParticipantAccess(document: DomainModelDocument): void {
  if (
    !document.entities.some(
      (entity) => entity.category === 'participant' && 'roleRefs' in entity,
    )
  )
    return;
  const domainStories = resourcePrograms(document);
  const readStories = queryPrograms(document);
  const legacyOnly = !document.entities.some(
    (entity) => entity.category === 'participant' && 'access' in entity,
  );
  const occupied = new Set(
    document.relationships
      .filter((edge) => edge.kind === 'plays_role')
      .map((edge) => edge.targetRef),
  );
  for (const entity of document.entities) {
    if (entity.category !== 'participant' || 'access' in entity) continue;
    if (!legacyOnly && !('roleRefs' in entity)) continue;
    const roles =
      'roleRefs' in entity
        ? EntityIdSchema.array().min(1).safeParse(entity.roleRefs).data
        : [];
    if (!roles) continue; // Strict schema reports malformed legacy sources.
    const access: ParticipantAccess[] = expandWriteRoles(roles, (role) =>
      occupied.has(role),
    );
    function query(
      operation: 'read' | 'list',
      role: string,
      scope: 'own' | 'authorized' | 'public' = 'authorized',
    ) {
      if (scope === 'public') {
        if (!access.some((g) => g.operation === operation && g.scope === scope))
          access.push({ operation, scope });
      } else if (
        roles?.includes(role) &&
        !access.some(
          (g) =>
            g.operation === operation &&
            g.scope === scope &&
            g.roleRefs.includes(role),
        )
      ) {
        const grant = { operation, roleRefs: [role] };
        access.push(
          scope === 'own'
            ? { ...grant, scope: 'own' }
            : { ...grant, scope: 'authorized' },
        );
      }
    }
    for (const story of domainStories)
      for (const step of story.steps)
        if (
          step.entityRef === entity.id &&
          (step.operation === 'read' || step.operation === 'list') &&
          !step.entitlementRef &&
          !expectedStoryRejectionStatus(step)
        )
          query(step.operation, step.actingRoleRef, step.scope);
    for (const story of readStories)
      for (const step of story.steps)
        if (
          step.targetEntityRef === entity.id &&
          !step.entitlementRef &&
          !expectedStoryRejectionStatus(step)
        )
          query(
            step.readKind.endsWith('_collection') ? 'list' : 'read',
            step.actorRef,
            step.scope,
          );
    if ('roleRefs' in entity) delete entity.roleRefs;
    if (access.length) entity.access = access;
  }
}
