import {
  analyzeRule,
  compileCelExpression,
  prepareTypedValue,
} from '@evidence/cel';
import type {
  DomainOperation,
  ParticipantAccess,
  ParticipantEntityAST,
  EntityAST,
} from '@evidence/schema';
import { isPartyRole } from '@evidence/schema';
import type { StoryExecutionInstance } from '../story/executeStoryRows.js';

export const participantWrites = [
  'create',
  'update',
  'replace',
  'delete',
] as const;

/** Translate the original all-write shorthand, preserving the player/owner boundary. */
export function expandWriteRoles(
  roles: readonly string[],
  hasPlayer: (role: string) => boolean,
) {
  const grants: ParticipantAccess[] = [];
  for (const scope of ['own', 'global'] as const) {
    const roleRefs = roles.filter(
      (role) => hasPlayer(role) === (scope === 'own'),
    );
    if (roleRefs.length)
      for (const operation of participantWrites)
        grants.push({ operation, scope, roleRefs: [...roleRefs] });
  }
  return grants;
}

export function hasParticipantWrite(entity: ParticipantEntityAST) {
  return (
    entity.access?.some(
      ({ operation }) => operation !== 'read' && operation !== 'list',
    ) ?? false
  );
}

/** No fallback from a failed condition to a broader scope or another operation. */
export function resolveParticipantAccess(
  entity: ParticipantEntityAST,
  operation: DomainOperation,
  roleRef: string,
  entitlementTypeRef?: string,
): ParticipantAccess | undefined {
  return entity.access?.find(
    (grant) =>
      grant.operation === operation &&
      (!('roleRefs' in grant) || grant.roleRefs.includes(roleRef)) &&
      ('entitlementTypeRef' in grant ? grant.entitlementTypeRef : undefined) ===
        entitlementTypeRef,
  );
}

export function participantAccessRefs(entity: ParticipantEntityAST): string[] {
  return (entity.access ?? []).flatMap((grant) =>
    'roleRefs' in grant
      ? 'entitlementTypeRef' in grant
        ? [...grant.roleRefs, grant.entitlementTypeRef]
        : grant.roleRefs
      : [],
  );
}

export function bindParticipantAccess(
  access: ParticipantAccess[],
  id: (ref: string) => string,
): ParticipantAccess[] {
  return access.map((grant) =>
    grant.scope === 'public'
      ? grant
      : {
          ...grant,
          roleRefs: grant.roleRefs.map(id),
          ...('entitlementTypeRef' in grant && {
            entitlementTypeRef: id(grant.entitlementTypeRef),
          }),
        },
  );
}

// Every stored resource has an identity, including those without an explicit id field.
function accessType(entity: ParticipantEntityAST): ParticipantEntityAST {
  if (entity.attributes?.some((field) => field.name === 'id')) return entity;
  return {
    ...entity,
    attributes: [
      ...(entity.attributes ?? []),
      {
        name: 'id',
        label: 'ID',
        meaning: 'Instance ID',
        valueType: 'id',
        required: true,
      },
    ],
  };
}

export function accessConditionIssue(
  target: ParticipantEntityAST,
  expression: string,
  entitlement?: ParticipantEntityAST,
): string | undefined {
  const error = analyzeRule(
    {
      entities: entitlement
        ? [accessType(target), accessType(entitlement)]
        : [accessType(target)],
    },
    {
      expression,
      resultType: 'bool',
      bindings: {
        actor: { type: 'id' },
        target: { ref: target.id },
        asOf: { type: 'timestamp' },
        ...(entitlement && { entitlement: { ref: entitlement.id } }),
      },
    },
  );
  if (error) return error;
  if (
    entitlement &&
    !compileCelExpression(expression).identifiers().includes('entitlement')
  )
    return 'The condition must check the declared entitlement.';
  return undefined;
}

function accessValue(
  entity: ParticipantEntityAST,
  instance: StoryExecutionInstance,
) {
  const values: Record<string, unknown> = { id: instance.id };
  for (const field of entity.attributes ?? []) {
    if (
      field.name === 'id' ||
      !instance.data ||
      !Object.hasOwn(instance.data, field.name)
    )
      continue;
    values[field.name] = prepareTypedValue(
      instance.data[field.name],
      field.valueType,
      field.name,
    );
  }
  return values;
}

/** Supply trusted, current records and an authenticated principal ID, never request body claims. */
export function decideParticipantRead(
  entity: ParticipantEntityAST,
  request: {
    operation: 'read' | 'list';
    roleRef: string;
    scope: 'public' | 'own' | 'authorized';
    actor?: string;
    owner?: string;
    target: StoryExecutionInstance;
    entitlement?: StoryExecutionInstance;
    asOf?: string;
  },
  resolve: (id: string) => EntityAST | undefined,
): boolean {
  const { operation, roleRef, scope, actor, owner, target, entitlement, asOf } =
    request;
  const grant = resolveParticipantAccess(
    entity,
    operation,
    roleRef,
    entitlement?.type,
  );
  if (!grant || grant.scope !== scope || target.type !== entity.id)
    return false;
  if (grant.scope === 'public') return true;
  if (!actor || !isPartyRole(resolve(roleRef))) return false;
  if (grant.scope === 'own') return owner === actor;
  if (grant.scope !== 'authorized') return false;
  if (!grant.condition) return !entitlement;
  const definition = entitlement && resolve(entitlement.type);
  if (entitlement && definition?.category !== 'participant') return false;
  // Missing optional fields, bad typed values and CEL errors must never grant access.
  try {
    const condition = compileCelExpression(grant.condition);
    if (!asOf && condition.identifiers().includes('asOf')) return false;
    return (
      condition.evaluate({
        actor,
        target: accessValue(entity, target),
        ...(asOf && { asOf: prepareTypedValue(asOf, 'timestamp', 'asOf') }),
        ...(entitlement &&
          definition?.category === 'participant' && {
            entitlement: accessValue(definition, entitlement),
          }),
      }) === true
    );
  } catch (error) {
    if (error instanceof Error) return false;
    throw error;
  }
}
