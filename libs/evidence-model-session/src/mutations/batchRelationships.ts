import type { z } from 'zod';
import type { DomainModelDocument } from '@evidence/schema';
import { entityIdOf } from './resolveRef.js';
import {
  createTypedRelationshipMutator,
  deleteRelationshipMutator,
  updateRelationshipMutator,
} from './relationshipMutations.js';
import { fail } from './guards.js';
import type {
  DeleteRelationshipsInputSchema,
  UpsertRelationshipsInputSchema,
} from '@evidence/model-core/host-inputs';

export function upsertRelationships(
  draft: DomainModelDocument,
  { relationships }: z.output<typeof UpsertRelationshipsInputSchema>,
) {
  const createdIds: string[] = [];
  for (const [
    index,
    {
      relationshipId,
      sourceRef,
      targetRef,
      kind,
      label,
      flowKind,
      terminalRemedyKind,
      breachRuleRef,
      notes,
      sourceCardinality,
      targetCardinality,
    },
  ] of relationships.entries()) {
    const existing =
      relationshipId === undefined
        ? undefined
        : draft.relationships.find(({ id }) => id === relationshipId);
    const relationshipTarget = {
      kind: 'relationship' as const,
      reference: relationshipId,
      path: ['relationships', index, 'relationshipId'],
    };
    if (relationshipId !== undefined && !existing)
      fail(
        'relationship.notFound',
        `找不到关系 ${relationshipId}。`,
        [],
        relationshipTarget,
      );
    const source =
      sourceRef === undefined ? undefined : entityIdOf(draft, sourceRef);
    const target =
      targetRef === undefined ? undefined : entityIdOf(draft, targetRef);
    const edge =
      existing ??
      draft.relationships.find(
        (item) =>
          item.sourceRef === source &&
          item.targetRef === target &&
          item.kind === kind,
      );
    if (!edge) {
      if (!source || !target || !kind)
        fail('relationship.shape', '新建关系须指定两端对象和关系类型。');
      createdIds.push(
        ...createTypedRelationshipMutator(draft, {
          sourceRef: source,
          targetRef: target,
          kind,
          label: label ?? (kind === 'signs' ? '签约创建' : '业务关联'),
          ...(flowKind && { flowKind }),
          ...(terminalRemedyKind && { terminalRemedyKind }),
          ...(breachRuleRef && { breachRuleRef }),
          ...(notes && { notes }),
          ...(sourceCardinality && { sourceCardinality }),
          ...(targetCardinality && { targetCardinality }),
        }).createdIds,
      );
      continue;
    }
    if (
      (source && source !== edge.sourceRef) ||
      (target && target !== edge.targetRef) ||
      (kind && kind !== edge.kind)
    )
      fail(
        'relationship.shape',
        `关系 ${edge.id} 的类型和两端对象不能更改。`,
        [],
        { ...relationshipTarget, reference: edge.id },
      );
    updateRelationshipMutator(draft, edge, {
      label,
      flowKind,
      terminalRemedyKind,
      breachRuleRef,
      notes,
      sourceCardinality,
      targetCardinality,
    });
  }
  return { createdIds };
}

export function deleteRelationships(
  draft: DomainModelDocument,
  { relationshipIds }: z.output<typeof DeleteRelationshipsInputSchema>,
) {
  for (const id of new Set(relationshipIds))
    deleteRelationshipMutator(draft, id);
  return { createdIds: [] };
}
