import { uniqueId } from './uniqueId.js';
import {
  RelationshipFlowKindSchema,
  type DomainModelDocument,
  type RelationshipAST,
  type RelationshipFlowKind,
  type TerminalRemedyKind,
} from '@evidence/schema';
import {
  assertId,
  assertUniqueId,
  fail,
  modelIds,
  requireEntity,
} from './guards.js';
import { assertRelationshipValid } from './relationshipGuards.js';
import { assignFields } from './entityMutations.js';

export const createRelationshipMutator = (
  draft: DomainModelDocument,
  relationship: RelationshipAST,
  index = draft.relationships.length,
): RelationshipAST => {
  assertId(relationship.id);
  assertUniqueId(draft, relationship.id);
  assertRelationshipValid(draft, relationship);
  if (
    (relationship.kind === 'plays_role' || relationship.kind === 'signs') &&
    draft.relationships.some(
      (edge) =>
        edge.kind === relationship.kind &&
        edge.sourceRef === relationship.sourceRef &&
        edge.targetRef === relationship.targetRef,
    )
  ) {
    if (relationship.kind === 'signs')
      fail('relationship.signs.duplicate', '该方案已签约创建此合同。');
    fail(
      'relationship.playsRole.duplicate',
      'This player already plays this Role.',
    );
  }
  draft.relationships.splice(Math.max(0, index), 0, relationship);
  return relationship;
};

export function createTypedRelationshipMutator(
  draft: DomainModelDocument,
  input: Omit<RelationshipAST, 'id' | 'type'>,
) {
  const source = requireEntity(draft, input.sourceRef);
  const target = requireEntity(draft, input.targetRef);
  const id = uniqueId(
    'relation',
    `${source.key}-${input.kind}-${target.key}`,
    modelIds(draft),
  );
  const edge = { ...input, type: 'relationship' as const, id };
  if (edge.flowKind === 'primary') delete edge.flowKind;
  createRelationshipMutator(draft, edge);
  return { createdIds: [id] };
}

export const requireRelationship = (
  draft: DomainModelDocument,
  relationshipId: string,
): RelationshipAST => {
  const edge = draft.relationships.find(({ id }) => id === relationshipId);
  if (!edge)
    fail(
      'relationship.notFound',
      `unknown relationship '${relationshipId}'.`,
      [],
      { kind: 'relationship', reference: relationshipId },
    );
  return edge;
};

export const updateRelationshipMutator = (
  draft: DomainModelDocument,
  edge: RelationshipAST,
  patch: {
    label?: string;
    flowKind?: RelationshipFlowKind;
    terminalRemedyKind?: TerminalRemedyKind | null;
    sourceCardinality?: RelationshipAST['sourceCardinality'] | null;
    targetCardinality?: RelationshipAST['targetCardinality'] | null;
    breachRuleRef?: string | null;
    notes?: string | null;
  },
): void => {
  const fields: Partial<RelationshipAST> = {};
  if (patch.label !== undefined) fields.label = patch.label;
  for (const field of ['sourceCardinality', 'targetCardinality'] as const) {
    const value = patch[field];
    if (value !== undefined) fields[field] = value ?? undefined;
  }
  for (const field of ['breachRuleRef', 'notes'] as const) {
    const value = patch[field];
    if (value !== undefined) fields[field] = value ?? undefined;
  }
  const { flowKind, terminalRemedyKind } = patch;
  if (flowKind !== undefined || terminalRemedyKind !== undefined) {
    const flow = flowKind ?? edge.flowKind ?? 'primary';
    if (!RelationshipFlowKindSchema.safeParse(flow).success)
      fail('relationship.flowKind', 'Unknown relationship flow kind.');
    fields.flowKind = flow === 'primary' ? undefined : flow;
    if (flow === 'automatic_expiry') {
      fields.terminalRemedyKind = terminalRemedyKind ?? 'auto_expire';
    } else if (flow !== 'escalation' || terminalRemedyKind !== undefined) {
      fields.terminalRemedyKind = terminalRemedyKind ?? undefined;
    }
  }
  const next = { ...edge };
  assignFields(next, fields);
  assertRelationshipValid(draft, next);
  assignFields(edge, fields);
};

export const setRelationshipFlowMutator = (
  draft: DomainModelDocument,
  relationshipId: string,
  flowKind: RelationshipFlowKind,
  options: {
    terminalRemedyKind?: TerminalRemedyKind | null;
    notes?: string | null;
  } = {},
): void => {
  updateRelationshipMutator(draft, requireRelationship(draft, relationshipId), {
    ...options,
    flowKind,
  });
};

export const deleteRelationshipMutator = (
  draft: DomainModelDocument,
  relationshipId: string,
): boolean => {
  const index = draft.relationships.findIndex(
    (relationship) => relationship.id === relationshipId,
  );
  if (index === -1)
    fail(
      'relationship.notFound',
      `unknown relationship '${relationshipId}'.`,
      [],
      { kind: 'relationship', reference: relationshipId },
    );
  draft.relationships.splice(index, 1);
  return true;
};
