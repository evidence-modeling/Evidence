import { z } from 'zod';
import type { AttributeAST } from './attribute.js';
import type { EntityAST, EvidenceEntityAST, EvidenceKind } from './entity.js';

export const TimeRoleSchema = z.enum(['start', 'deadline', 'occurrence']);
export type TimeRole = z.infer<typeof TimeRoleSchema>;

export const timeAttributeOf = (
  entity: Pick<EntityAST, 'attributes'>,
  role: TimeRole,
): AttributeAST | undefined =>
  entity.attributes?.find((attribute) => attribute.timeRole === role);

const intervalTimeAttributes = {
  start: 'started_at',
  deadline: 'expired_at',
} as const;

export const EVIDENCE_TIME_ATTRIBUTES = {
  rfp: intervalTimeAttributes,
  proposal: intervalTimeAttributes,
  fulfillment_request: intervalTimeAttributes,
  contract: { occurrence: 'signed_at' },
  fulfillment_confirmation: { occurrence: 'confirmed_at' },
  other_evidence: { occurrence: 'created_at' },
} as const satisfies Record<EvidenceKind, Partial<Record<TimeRole, string>>>;

export const evidenceTimeRolesOf = (
  entity: Pick<EvidenceEntityAST, 'kind'>,
): readonly TimeRole[] =>
  Object.keys(EVIDENCE_TIME_ATTRIBUTES[entity.kind]) as TimeRole[];

export const canonicalTimeAttributeName = (
  kind: EvidenceKind,
  role: TimeRole,
): string | undefined => {
  const attributes: Partial<Record<TimeRole, string>> =
    EVIDENCE_TIME_ATTRIBUTES[kind];
  return attributes[role];
};

export const canonicalTimeRoleForName = (
  kind: EvidenceKind,
  name: string,
): TimeRole | undefined =>
  evidenceTimeRolesOf({ kind }).find(
    (role) => canonicalTimeAttributeName(kind, role) === name,
  );
