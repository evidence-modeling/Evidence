import type { z } from 'zod';
import {
  EVIDENCE_TIME_ATTRIBUTES,
  canonicalTimeRoleForName,
  type AttributeAST,
  type DomainModelDocument,
  type EvidenceKind,
} from '@evidence/schema';
import { bindFieldSource, upsertEntities } from './batchEntities.js';
import { upsertRelationships } from './batchRelationships.js';
import { entityIdOf } from './resolveRef.js';
import { withServiceId } from './serviceId.js';
import type {
  ParticipantGrowthDraftSchema,
  PartyRoleGrowthDraftSchema,
  TraceBoundaryRoleDraftSchema,
  UpsertEntityItemSchema,
  UpsertRelationshipItemSchema,
  keyDataSources,
  tracesTo,
} from '@evidence/model-core/host-inputs';

type PartyRoleDraft = z.output<typeof PartyRoleGrowthDraftSchema>;
type TraceBoundaryRoleDraft = z.output<typeof TraceBoundaryRoleDraftSchema>;
type EntityItem = z.output<typeof UpsertEntityItemSchema>;
export type GrowthEdge = z.output<typeof UpsertRelationshipItemSchema>;

export function referenceEdges(
  sourceRef: string,
  edges: z.output<typeof tracesTo>,
): (GrowthEdge & { targetRef: string })[] {
  return edges.map(({ targetRef, label, sourceCardinality, cardinality }) => ({
    kind: 'references',
    sourceRef,
    targetRef,
    label,
    sourceCardinality,
    targetCardinality: cardinality,
  }));
}

export function participantEdges(
  participants: readonly {
    key: string;
    kind: 'party' | 'thing';
    tracesTo?: z.output<typeof tracesTo>;
  }[],
) {
  return participants.flatMap((member) =>
    member.kind === 'thing'
      ? referenceEdges(member.key, member.tracesTo ?? [])
      : [],
  );
}

export function writeRoles(
  draft: DomainModelDocument,
  contextRef: string,
  roles: (PartyRoleDraft | TraceBoundaryRoleDraft)[],
) {
  const entities: EntityItem[] = [];
  const relationships: GrowthEdge[] = [];
  for (const role of roles) {
    const { key, name, label } = role;
    const kind = role.kind ?? 'party';
    entities.push({
      key,
      name,
      label,
      contextRef,
      category: 'role',
      kind,
      ...('capabilities' in role &&
        role.capabilities && { capabilities: { upsert: role.capabilities } }),
    });
    const provider = 'playedBy' in role ? role.playedBy : undefined;
    if (provider)
      relationships.push({
        sourceRef: provider,
        targetRef: key,
        kind: 'plays_role',
        label: `扮演${label}`,
      });
  }
  return [
    ...upsertEntities(draft, { entities }).createdIds,
    ...upsertRelationships(draft, { relationships }).createdIds,
  ];
}

export function participantEntity(
  contextRef: string,
  participant: Pick<
    z.output<typeof ParticipantGrowthDraftSchema>,
    'key' | 'name' | 'label' | 'kind' | 'attributes'
  >,
): EntityItem {
  const { key, name, label, kind, attributes } = participant;
  return {
    category: 'participant',
    key,
    name,
    label,
    kind,
    contextRef,
    attributes: { upsert: withServiceId(attributes) },
  };
}

export function evidenceAttributes(
  kind: EvidenceKind,
  fields: AttributeAST[] | undefined,
  deadlineMeaning?: string,
  ownFacts = false,
) {
  const attributes = new Map(
    withServiceId(fields).map((field) => {
      const timeRole =
        field.timeRole ?? canonicalTimeRoleForName(kind, field.name);
      return [
        field.name,
        timeRole === field.timeRole ? field : { ...field, timeRole },
      ];
    }),
  );
  for (const [timeRole, name] of Object.entries(
    EVIDENCE_TIME_ATTRIBUTES[kind],
  )) {
    if (attributes.has(name)) continue;
    const label =
      timeRole === 'deadline'
        ? '截止时间'
        : timeRole === 'start'
          ? '发起时间'
          : '发生时间';
    attributes.set(name, {
      name,
      label,
      meaning:
        timeRole === 'deadline' && deadlineMeaning
          ? deadlineMeaning
          : `该凭证的业务${label}。`,
      valueType: 'timestamp',
      required: true,
      keyData: true,
      timeRole: timeRole as AttributeAST['timeRole'],
    });
  }
  return [...attributes.values()].map((field) =>
    ownFacts &&
    field.name !== 'id' &&
    field.keyData &&
    !field.source &&
    !field.derivedByRuleRef
      ? { ...field, source: { kind: 'fact' as const } }
      : field,
  );
}

export function applySources(
  draft: DomainModelDocument,
  ref: string,
  decisions: z.output<typeof keyDataSources>,
) {
  return Object.entries(decisions ?? {}).flatMap(([attribute, decision]) => [
    ...bindFieldSource(draft, entityIdOf(draft, ref), attribute, decision)
      .createdIds,
  ]);
}
