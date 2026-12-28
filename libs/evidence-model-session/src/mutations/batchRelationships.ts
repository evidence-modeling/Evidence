import { z } from 'zod';
import {
  CardinalityASTSchema,
  DomainIdSchema,
  RelationshipASTSchema,
  type DomainModelDocument,
} from '@evidence/schema';
import { EntityRefSchema, entityIdOf } from './resolveRef.js';
import {
  createTypedRelationshipMutator,
  deleteRelationshipMutator,
  updateRelationshipMutator,
} from './relationshipMutations.js';
import { fail } from './guards.js';

export const RelationshipPatchSchema = z.strictObject({
  label: RelationshipASTSchema.shape.label.optional(),
  flowKind: RelationshipASTSchema.shape.flowKind,
  sourceCardinality: CardinalityASTSchema.nullish(),
  targetCardinality: CardinalityASTSchema.nullish(),
  terminalRemedyKind: RelationshipASTSchema.shape.terminalRemedyKind.nullish(),
  notes: RelationshipASTSchema.shape.notes.nullish(),
  breachRuleRef: RelationshipASTSchema.shape.breachRuleRef.nullish(),
});

export const UpsertRelationshipItemSchema = RelationshipPatchSchema.extend({
  relationshipId: DomainIdSchema.optional().describe(
    '仅更新既有关系时传入其 ID；新建关系必须省略。',
  ),
  sourceRef: EntityRefSchema.optional(),
  targetRef: EntityRefSchema.optional(),
  kind: RelationshipASTSchema.shape.kind.optional(),
}).refine(
  ({ relationshipId, sourceRef, targetRef, kind }) =>
    !!relationshipId || !!(sourceRef && targetRef && kind),
  '请提供关系 ID 或两端对象和关系类型。',
);

export const UpsertRelationshipsInputSchema = z.strictObject({
  relationships: z.array(UpsertRelationshipItemSchema).min(1),
});
export const DeleteRelationshipsInputSchema = z.strictObject({
  relationshipIds: z.array(DomainIdSchema).min(1),
});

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
