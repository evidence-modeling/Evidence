import { assertResponsibleRoleBinding } from './businessBindings.js';
import { assertEntityEdits } from './entityEdits.js';
import { upsertRelationships } from './batchRelationships.js';
import type { z } from 'zod';
import type {
  AttributeAST,
  DomainModelDocument,
  EntityAST,
} from '@evidence/schema';
import {
  createDomainGraph,
  bindParticipantAccess,
  storyCapabilitySource,
  type DomainGraph,
} from '@evidence/model-core';
import {
  addAttributeMutator,
  updateAttributeMutator,
  removeAttributeMutator,
} from './attributeMutations.js';
import {
  defineRoleCapabilityMutator,
  removeRoleCapabilityMutator,
} from './capabilityMutations.js';
import {
  allocateEntityIdentities,
  assignFields,
  createEntityMutator,
  hasStructuralEntityPatch,
  renameEntityMutator,
  replaceContextRootsMutator,
} from './entityMutations.js';
import { splitEvidenceToPairMutator } from './evidenceGrowth.js';
import { bindKeyDataSourceMutator } from './fieldSource.js';
import { fail, preserveComputedSample } from './guards.js';
import {
  entityIdOf,
  resolveEntityInDraft,
  resolveExistingEntityInDraft,
} from './resolveRef.js';
import { resolveRuleBindings } from './batchRules.js';
import {
  EntityFieldsPatchSchema,
  type FieldSourceDecisionSchema,
  type SourceDraftSchema,
  type UpsertEntitiesInputSchema,
} from '@evidence/model-core/host-inputs';

export function resolveSource(
  draft: DomainModelDocument,
  source: z.output<typeof SourceDraftSchema>,
) {
  if (source.kind === 'reference')
    return { ...source, entityRef: entityIdOf(draft, source.entityRef) };
  if (source.kind === 'capability-output')
    return { ...source, roleRef: entityIdOf(draft, source.roleRef) };
  return source;
}

export function bindFieldSource(
  draft: DomainModelDocument,
  evidenceRef: string,
  attribute: string,
  decision: z.output<typeof FieldSourceDecisionSchema>,
) {
  if (decision.kind === 'direct')
    decision = { ...decision, source: resolveSource(draft, decision.source) };
  if (decision.kind === 'derived')
    decision = {
      ...decision,
      rule: {
        ...decision.rule,
        bindings: resolveRuleBindings(draft, decision.rule.bindings),
      },
    };
  return bindKeyDataSourceMutator(draft, { evidenceRef, attribute, decision });
}

const entityPatchFields = Object.keys(
  EntityFieldsPatchSchema.shape,
) as (keyof typeof EntityFieldsPatchSchema.shape)[];

function entityPatch(
  draft: DomainModelDocument,
  fields: z.output<typeof EntityFieldsPatchSchema>,
  category: EntityAST['category'],
  reference: string,
): Partial<EntityAST> {
  const patch: [keyof typeof fields, unknown][] = [];
  for (const field of entityPatchFields) {
    const value = fields[field];
    if (value === undefined) continue;
    if (field === 'access') {
      if (category !== 'participant')
        fail('entity.shape', `字段 access 不适用于 ${reference}。`);
      patch.push([
        field,
        fields.access
          ? bindParticipantAccess(fields.access, (ref) =>
              entityIdOf(draft, ref),
            )
          : undefined,
      ]);
      continue;
    }
    if (
      category !== 'evidence' &&
      field !== 'aliases' &&
      field !== 'notes' &&
      !(field === 'contextRef' && category !== 'context')
    )
      fail('entity.shape', `字段 ${field} 不适用于 ${reference}。`);
    if (field === 'delivery') {
      const delivery = fields.delivery;
      patch.push([
        field,
        delivery
          ? {
              ...delivery,
              requestRef: entityIdOf(draft, delivery.requestRef),
              resourceRef: entityIdOf(draft, delivery.resourceRef),
            }
          : undefined,
      ]);
    } else if (field === 'roleRefs' || field === 'callbackRoleRefs')
      patch.push([field, fields[field]?.map((ref) => entityIdOf(draft, ref))]);
    else if (field === 'contextRef' || field === 'responsibleRoleRef') {
      const ref = fields[field];
      patch.push([field, ref == null ? undefined : entityIdOf(draft, ref)]);
    } else patch.push([field, value ?? undefined]);
  }
  return Object.fromEntries(patch);
}

export function collectEntityEdit(
  draft: DomainModelDocument,
  edits: Map<EntityAST, Partial<EntityAST>>,
  entity: EntityAST,
  fields: z.output<typeof EntityFieldsPatchSchema>,
) {
  const patch = entityPatch(draft, fields, entity.category, entity.key);
  const previous = edits.get(entity);
  if (previous) Object.assign(previous, patch);
  else if (Object.keys(patch).length) edits.set(entity, patch);
}

export function applyEntityEditBatch(
  draft: DomainModelDocument,
  patches: ReadonlyMap<EntityAST, Partial<EntityAST>>,
): void {
  const structuralEdits = new Map<string, EntityAST>();
  const rebindTargets: EntityAST[] = [];
  for (const [entity, patch] of patches) {
    if (!hasStructuralEntityPatch(patch)) continue;
    const next = { ...entity };
    assignFields(next, patch);
    structuralEdits.set(entity.id, next);
    if (Object.hasOwn(patch, 'responsibleRoleRef')) rebindTargets.push(next);
  }
  // Check both ends against the final batch, before writing either end.
  if (rebindTargets.length) {
    const preview = {
      ...draft,
      entities: draft.entities.map(
        (entity) => structuralEdits.get(entity.id) ?? entity,
      ),
    };
    for (const next of rebindTargets)
      assertResponsibleRoleBinding(
        preview,
        next.id,
        next.category === 'evidence' ? next.responsibleRoleRef : undefined,
      );
  }
  assertEntityEdits(draft, [...structuralEdits.values()]);
  for (const [entity, patch] of patches) assignFields(entity, patch);
}

const creationOrder = ['context', 'role', 'participant', 'evidence'];
// A clear on a new attribute means absence, not an undefined document field.
function newAttribute(attribute: AttributeAST) {
  let next: AttributeAST | undefined;
  for (const key of Object.keys(attribute) as (keyof AttributeAST)[])
    if (attribute[key] === undefined) delete (next ??= { ...attribute })[key];
  return next ?? attribute;
}

export function upsertEntities(
  draft: DomainModelDocument,
  { entities }: z.output<typeof UpsertEntitiesInputSchema>,
) {
  const entries = entities.map((item) => {
    const entity = item.ref
      ? resolveExistingEntityInDraft(draft, item.ref)
      : undefined;
    return { item, entity, key: item.key ?? (entity ? entity.key : item.ref) };
  });
  const creations = entries.filter(({ entity }) => !entity);
  for (const { item, key } of creations) {
    if (item.ref && !item.category) resolveEntityInDraft(draft, item.ref);
    if (!key || !item.category || !item.kind || !item.label)
      fail(
        'entity.shape',
        `创建 ${item.ref ?? key ?? '业务对象'} 需要 key、category、kind 和 label。`,
      );
  }
  const identities = allocateEntityIdentities(
    draft,
    creations.map(({ key }) => key!),
  );
  const pending = creations.map(({ item }, index) => ({
    item,
    identity: identities[index]!,
  }));
  pending.sort(
    (a, b) =>
      creationOrder.indexOf(a.item.category!) -
      creationOrder.indexOf(b.item.category!),
  );
  for (const { item, identity } of pending) {
    const {
      kind,
      category,
      label,
      name = identity.key,
      access: _access,
      delivery: _delivery,
      ...fields
    } = item;
    const attributes = item.attributes?.upsert?.flatMap((field) => {
      if ('patch' in field) return [];
      const { source: _source, ...definition } = field;
      return [newAttribute(definition)];
    });
    createEntityMutator(draft, {
      type: 'entity',
      ...identity,
      kind,
      category,
      label,
      name,
      ...(attributes?.length && { attributes }),
      ...entityPatch(draft, fields, category!, identity.key),
    } as EntityAST);
  }
  const createdIds = identities.map(({ id }) => id);
  const patches = new Map<EntityAST, Partial<EntityAST>>();
  // Policies can refer to another resource or request created later in the same batch.
  for (const {
    item: { access, delivery },
    identity,
  } of pending) {
    if (access !== undefined || delivery !== undefined)
      collectEntityEdit(
        draft,
        patches,
        resolveEntityInDraft(draft, identity.id),
        { access, delivery },
      );
  }
  for (const { item, entity } of entries) {
    if (!entity) continue;
    if (
      (item.category && item.category !== entity.category) ||
      (item.kind && item.kind !== entity.kind)
    )
      fail('entity.shape', `请对 ${entity.key} 使用显式结构变换。`);
    collectEntityEdit(draft, patches, entity, item);
  }
  applyEntityEditBatch(draft, patches);

  for (const { item, entity, key } of entries) {
    const id = entity?.id ?? entityIdOf(draft, key!);
    if (entity) {
      const { name, label, key: nextKey } = item;
      if (label !== undefined || name !== undefined || nextKey !== undefined)
        renameEntityMutator(draft, { entityId: id, name, label, key: nextKey });
    }
    if (item.rootRefs)
      replaceContextRootsMutator(
        draft,
        id,
        item.rootRefs.map((ref) => entityIdOf(draft, ref)),
      );
    for (const operation of item.capabilities?.upsert ?? [])
      defineRoleCapabilityMutator(draft, { roleRef: id, operation });
  }
  for (const { item, entity, key } of entries) {
    const id = entity?.id ?? entityIdOf(draft, key!);
    for (const field of item.attributes?.upsert ?? []) {
      if ('patch' in field) {
        const { immutable, source, ...patch } = field.patch;
        updateAttributeMutator(draft, id, field.attributeName, {
          ...patch,
          ...(immutable !== undefined && { immutable: immutable ?? undefined }),
          ...(source && { source: resolveSource(draft, source) }),
        });
      } else if (entity || field.source) {
        const attribute: AttributeAST = field.source
          ? { ...field, source: resolveSource(draft, field.source) }
          : field;
        if (
          resolveEntityInDraft(draft, id).attributes?.some(
            ({ name }) => name === attribute.name,
          )
        )
          updateAttributeMutator(draft, id, attribute.name, attribute);
        else addAttributeMutator(draft, id, newAttribute(attribute));
      }
    }
    for (const attribute of item.attributes?.remove ?? [])
      removeAttributeMutator(draft, id, attribute, {
        cascade: item.attributes?.cascade,
      });
    if (item.references?.length)
      createdIds.push(
        ...upsertRelationships(draft, {
          relationships: item.references.map((reference) => ({
            ...reference,
            kind: 'references',
            sourceRef: id,
          })),
        }).createdIds,
      );
    for (const { attribute, decision } of item.keyDataSources ?? [])
      createdIds.push(
        ...bindFieldSource(draft, id, attribute, decision).createdIds,
      );
    for (const operation of item.capabilities?.remove ?? [])
      removeRoleCapabilityMutator(draft, {
        roleRef: id,
        operation,
        cascade: item.capabilities?.cascade,
      });
    if (!item.transform) continue;
    const transform = item.transform;
    if (transform.kind === 'promote_to_confirmation') {
      const evidence = resolveEntityInDraft(draft, id, 'other_evidence');
      if (
        evidence.category !== 'evidence' ||
        (evidence.stage && evidence.stage !== 'fulfillment')
      )
        fail('entity.shape', '只能升格履约阶段或未指定阶段的普通凭证。');
      createdIds.push(
        ...splitEvidenceToPairMutator(draft, {
          evidenceRef: id,
          request: {
            mode: 'reuse',
            ref: entityIdOf(draft, transform.requestRef),
          },
        }).createdIds,
      );
    } else {
      const { request, fulfillerRoleRef, inputAttributes } = transform;
      createdIds.push(
        ...splitEvidenceToPairMutator(draft, {
          evidenceRef: id,
          request:
            request.mode === 'reuse'
              ? { ...request, ref: entityIdOf(draft, request.ref) }
              : {
                  ...request,
                  responsibleRoleRef:
                    request.responsibleRoleRef &&
                    entityIdOf(draft, request.responsibleRoleRef),
                },
          fulfillerRoleRef:
            fulfillerRoleRef && entityIdOf(draft, fulfillerRoleRef),
          inputAttributes,
        }).createdIds,
      );
    }
  }
  if (draft.stories.length) {
    let graph: DomainGraph | undefined;
    const getGraph = () => (graph ??= createDomainGraph(draft));
    for (const { item, entity } of entries) {
      if (!entity || (!item.attributes?.upsert && !item.keyDataSources))
        continue;
      for (const field of entity.attributes ?? [])
        preserveReferenceSample(draft, entity, field, getGraph);
    }
  }
  return { createdIds };
}

// A resolved upstream reference replaces the former input in this transaction.
export function preserveReferenceSample(
  draft: DomainModelDocument,
  entity: EntityAST,
  field: AttributeAST,
  graph = () => createDomainGraph(draft),
): void {
  if (!draft.stories.length || field.source?.kind !== 'reference') return;
  // A confirmation may legitimately carry an observed capability result.
  if (
    entity.kind === 'fulfillment_confirmation' &&
    storyCapabilitySource(entity, field, graph())
  )
    return;
  preserveComputedSample(draft, entity.id, field.name);
}

export function summarizeEntities({
  entities,
}: z.output<typeof UpsertEntitiesInputSchema>) {
  if (entities.length !== 1) return `保存 ${entities.length} 个业务对象`;
  const [item] = entities;
  if (!item) return '保存业务对象';
  if (item.ref && item.label) return `重命名「${item.label}」`;
  if (item.ref && item.key) return `修改业务键「${item.key}」`;
  if (item.responsibleRoleRef !== undefined) return '切换责任角色';
  if (item.transform?.kind === 'split_to_pair') return '从凭证形成履约对';
  if (item.transform?.kind === 'promote_to_confirmation')
    return '升格为履约确认';
  if (item.attributes || item.keyDataSources) return '修改字段';
  return item.label ? `保存业务对象「${item.label}」` : '保存业务对象';
}
