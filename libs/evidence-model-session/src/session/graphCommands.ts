import {
  MergeEntitiesSchema,
  MergeRuleSchema,
  UpsertRelationshipsInputSchema,
  AttributeDraftSchema,
  AttributePatchSchema,
  EntityFieldsPatchSchema,
  EntityRefSchema,
  FieldSourceDecisionSchema,
  RelationshipPatchSchema,
  RuleDraftSchema,
  RulePatchSchema,
} from '@evidence/model-core/host-inputs';
import {
  upsertEntities,
  applyEntityEditBatch,
  bindFieldSource,
  collectEntityEdit,
  preserveReferenceSample,
  resolveSource,
} from '../mutations/batchEntities.js';
import { upsertRelationships } from '../mutations/batchRelationships.js';
import {
  mergeRule,
  resolveRuleBindings,
  resolveRuleDefinition,
  resolveRuleTrigger,
  updateRuleDefinition,
} from '../mutations/batchRules.js';
import type { OperatorResult } from '../mutations/operators.js';
import { z } from 'zod';
import {
  AttributeNameSchema,
  CapabilityOperationSchema,
  DomainIdSchema,
  type AttributeAST,
  type DomainModelDocument,
  type EntityAST,
} from '@evidence/schema';
import { validateAttributeSource } from '@evidence/model-core';
import type { GraphCommand } from '@evidence/model-core/change-plan';
import {
  addAttributeMutator,
  removeAttributeMutator,
  updateAttributeMutator,
} from '../mutations/attributeMutations.js';
import {
  defineRoleCapabilityMutator,
  removeRoleCapabilityMutator,
} from '../mutations/capabilityMutations.js';
import {
  deleteEntitiesMutator,
  renameEntityMutator,
  replaceContextRootsMutator,
} from '../mutations/entityMutations.js';
import { fail, requireAttribute } from '../mutations/guards.js';
import {
  requireRelationship,
  updateRelationshipMutator,
} from '../mutations/relationshipMutations.js';
import {
  findEntityByRef,
  entityIdOf,
  resolveEntityInDraft,
} from '../mutations/resolveRef.js';
import {
  deleteRuleMutator,
  updateRuleMutator,
} from '../mutations/ruleMutations.js';

const refs = z.array(EntityRefSchema);
const deletionRefs = refs.min(1);
const cascadeFlag = z.boolean().optional();
const entityEdits = z
  .array(
    z.strictObject({
      ref: EntityRefSchema,
      patch: EntityFieldsPatchSchema.extend({
        contextRef: EntityRefSchema.optional(),
      }),
    }),
  )
  .min(1);
const attributeDefinition = AttributeDraftSchema.omit({
  derivedByRuleRef: true,
});
const insertionIndex = z.number().int().nonnegative().optional();
const attributeEdit = AttributePatchSchema.omit({
  derivedByRuleRef: true,
}).extend({
  notes: AttributePatchSchema.shape.notes.nullish(),
  source: AttributePatchSchema.shape.source.nullish(),
  timeRole: AttributePatchSchema.shape.timeRole.nullish(),
});
const stateChanges = CapabilityOperationSchema.shape.storyStateChanges.unwrap();
const capabilityDraft = CapabilityOperationSchema.extend({
  storyStateChanges: z
    .array(stateChanges.element.extend({ entityRef: EntityRefSchema }))
    .min(1)
    .optional(),
});
const ruleEdit = RulePatchSchema.extend({
  notes: RulePatchSchema.shape.notes.nullish(),
  counterexamples: RulePatchSchema.shape.counterexamples.nullish(),
});

function assertSource(
  draft: DomainModelDocument,
  entity: EntityAST,
  field: AttributeAST,
): void {
  if (!field.source) return;
  const issue = validateAttributeSource(
    entity,
    field,
    new Map(draft.entities.map((candidate) => [candidate.id, candidate])),
    draft.relationships,
  );
  if (issue)
    fail('attribute.source', `${entity.key}#${field.name}: ${issue.reason}`);
}

/** Apply one authorized command to the plan's isolated draft. */
export function applyGraphCommand(
  draft: DomainModelDocument,
  command: GraphCommand,
  createContexts: boolean,
  record: (id: string) => void,
): OperatorResult | void {
  const id = (ref: string) => entityIdOf(draft, EntityRefSchema.parse(ref));
  const entityOf = (ref: string) =>
    resolveEntityInDraft(draft, EntityRefSchema.parse(ref));
  switch (command.op) {
    case 'merge_entities': {
      const batch = MergeEntitiesSchema.parse({
        entities: command.entities,
      });
      if (
        !createContexts &&
        batch.entities.some(
          (item) =>
            item.category === 'context' &&
            (!item.ref || !findEntityByRef(draft, item.ref)),
        )
      )
        fail('transaction.invalidSource', '未授权创建上下文。');
      return upsertEntities(draft, batch);
    }
    case 'merge_relationships': {
      return upsertRelationships(
        draft,
        UpsertRelationshipsInputSchema.parse({
          relationships: command.relationships,
        }),
        record,
      );
    }
    case 'merge_rule': {
      const rule = MergeRuleSchema.parse(command.rule);
      const index = insertionIndex.parse(command.index);
      const createdIds: string[] = [];
      mergeRule(draft, rule, createdIds, index);
      record(rule.id);
      return { createdIds };
    }
    case 'replace_context_roots':
      replaceContextRootsMutator(
        draft,
        id(command.contextRef),
        refs.parse(command.rootRefs).map((ref) => entityIdOf(draft, ref)),
      );
      break;
    case 'update_entity': {
      const edits = new Map<EntityAST, Partial<EntityAST>>();
      for (const { ref, patch } of entityEdits.parse(command.edits)) {
        collectEntityEdit(draft, edits, entityOf(ref), patch);
      }
      applyEntityEditBatch(draft, edits);
      break;
    }
    case 'rename_entity_identity': {
      const { ref, key, name, label } = command;
      renameEntityMutator(draft, { entityId: id(ref), key, name, label });
      break;
    }
    case 'delete_entities':
      deleteEntitiesMutator(
        draft,
        deletionRefs.parse(command.refs).map((ref) => entityIdOf(draft, ref)),
        { cascade: cascadeFlag.parse(command.cascade) },
      );
      break;
    case 'add_attribute': {
      const entity = entityOf(command.ref);
      const { source, ...definition } = attributeDefinition.parse(
        command.attribute,
      );
      const field = source
        ? { ...definition, source: resolveSource(draft, source) }
        : definition;
      assertSource(draft, entity, field);
      addAttributeMutator(
        draft,
        entity.id,
        field,
        insertionIndex.parse(command.index),
      );
      preserveReferenceSample(draft, entity, field);
      break;
    }
    case 'update_attribute': {
      const entity = entityOf(command.ref);
      const name = AttributeNameSchema.parse(command.attribute);
      const { immutable, notes, source, timeRole, ...fields } =
        attributeEdit.parse(command.patch);
      const patch = {
        ...fields,
        ...(immutable !== undefined && { immutable: immutable ?? undefined }),
        ...(notes !== undefined && { notes: notes ?? undefined }),
        ...(source !== undefined && {
          source: source ? resolveSource(draft, source) : undefined,
        }),
        ...(timeRole !== undefined && { timeRole: timeRole ?? undefined }),
      };
      if (source !== undefined || patch.valueType !== undefined)
        assertSource(draft, entity, {
          ...requireAttribute(entity, name),
          ...patch,
        });
      const attribute = updateAttributeMutator(draft, entity.id, name, patch);
      if (source !== undefined)
        preserveReferenceSample(draft, entity, attribute);
      break;
    }
    case 'delete_attribute':
      removeAttributeMutator(
        draft,
        id(command.ref),
        AttributeNameSchema.parse(command.attribute),
        { cascade: cascadeFlag.parse(command.cascade) },
      );
      break;
    case 'define_role_capability': {
      const operation = capabilityDraft.parse(command.operation);
      if (operation.storyStateChanges)
        for (const change of operation.storyStateChanges)
          change.entityRef = entityIdOf(draft, change.entityRef);
      defineRoleCapabilityMutator(draft, {
        roleRef: id(command.roleRef),
        operation,
      });
      break;
    }
    case 'delete_role_capability':
      removeRoleCapabilityMutator(draft, {
        roleRef: id(command.roleRef),
        operation: AttributeNameSchema.parse(command.operation),
        cascade: cascadeFlag.parse(command.cascade),
      });
      break;
    case 'bind_field_source': {
      const entity = entityOf(command.ref);
      const name = AttributeNameSchema.parse(command.attribute);
      const decision = FieldSourceDecisionSchema.parse(command.decision);
      const result = bindFieldSource(draft, entity.id, name, decision);
      if (decision.kind === 'direct' && decision.source.kind === 'reference')
        preserveReferenceSample(draft, entity, requireAttribute(entity, name));
      return result;
    }
    case 'update_relationship':
      record(command.ref);
      updateRelationshipMutator(
        draft,
        requireRelationship(draft, DomainIdSchema.parse(command.ref)),
        RelationshipPatchSchema.parse(command.patch),
      );
      break;
    case 'update_rule': {
      const definition = { ...command.rule };
      const existing = draft.rules.find(({ id }) => id === definition.id);
      // A full update may echo the saved marker, but cannot set or change it.
      if ('declaredValue' in definition) {
        if (
          definition.declaredValue !== true ||
          existing?.kind !== 'derivation' ||
          existing.declaredValue !== true
        )
          fail('rule.context', 'declaredValue must match the saved rule.');
        delete definition.declaredValue;
      }
      const input = RuleDraftSchema.parse(definition);
      record(input.id);
      if (!existing) fail('rule.notFound', `unknown rule '${input.id}'.`);
      updateRuleDefinition(
        draft,
        existing,
        resolveRuleDefinition(draft, input),
        true,
      );
      break;
    }
    case 'patch_rule': {
      record(command.ref);
      const { bindings, trigger, notes, counterexamples, ...patch } =
        ruleEdit.parse(command.patch);
      updateRuleMutator(draft, DomainIdSchema.parse(command.ref), {
        ...patch,
        ...(bindings && { bindings: resolveRuleBindings(draft, bindings) }),
        ...(trigger && { trigger: resolveRuleTrigger(draft, trigger) }),
        ...(notes !== undefined && { notes: notes ?? undefined }),
        ...(counterexamples !== undefined && {
          counterexamples: counterexamples ?? undefined,
        }),
      });
      break;
    }
    case 'delete_rule':
      deleteRuleMutator(draft, DomainIdSchema.parse(command.ref), {
        cascade: cascadeFlag.parse(command.cascade),
      });
      break;
  }
}
