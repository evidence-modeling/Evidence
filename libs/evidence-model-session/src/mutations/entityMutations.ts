import { uniqueId } from './uniqueId.js';
import {
  participantAccessRefs,
  storyExecutionIndex,
  type StoryExecutionIndex,
} from '@evidence/model-core';
import {
  EntityKeySchema,
  isAttributeSourceReference,
  type EntityId,
  type EntityKey,
  type ContextEntityAST,
  type DomainModelDocument,
  type EntityAST,
  type EvidenceEntityAST,
} from '@evidence/schema';

import { buildRouteAddresses } from '@evidence/fulfillment';
import {
  renameEntityInput,
  type RenameEntityInput,
} from '../operators/inputSchemas.js';
import { migrateStoryPathParameters } from './storyPathParameters.js';
import { assertEntityEdits } from './entityEdits.js';
import {
  assertEntityInsertable,
  assertEntityKeyAvailable,
  fail,
  modelIds,
  requireContext,
  requireEntity,
} from './guards.js';

/** Undefined removes an optional field rather than persisting a dirty key. */
export const assignFields = <T extends object>(
  target: T,
  patch: Readonly<Partial<T>>,
): void => {
  for (const key of Object.keys(patch) as (keyof T)[]) {
    const value = patch[key];
    if (value === undefined) delete target[key];
    else target[key] = value;
  }
};

export interface EntityIdentity {
  readonly id: EntityId;
  readonly key: EntityKey;
}

export const modelEntityKeys = (
  document: DomainModelDocument,
): Set<EntityKey> => new Set(document.entities.map(({ key }) => key));

export const uniqueEntityKey = (
  prefix: string,
  businessName: string,
  taken: Set<EntityKey>,
): EntityKey => uniqueId(prefix, businessName, taken);

export function renameEntityMutator(
  draft: DomainModelDocument,
  input: RenameEntityInput,
): void {
  const { entityId, name, label, key } = renameEntityInput.parse(input);
  if (name === undefined && label === undefined && key === undefined)
    fail('entity.shape', '请至少填写业务名称、英文业务名或业务键之一。');
  const entity = requireEntity(draft, entityId);
  if (key !== undefined && key !== entity.key) {
    assertEntityKeyAvailable(draft, key, entityId);
    const hasCaptures = draft.stories.some(
      (story) =>
        story.fixtures?.some((fixture) => fixture.pathParameters) ||
        story.scenes.some((scene) =>
          scene.steps.some(
            (step) => 'pathParameters' in step && step.pathParameters,
          ),
        ),
    );
    const before = hasCaptures ? buildRouteAddresses(draft) : undefined;
    entity.key = key;
    if (before)
      migrateStoryPathParameters(draft, before, buildRouteAddresses(draft));
  }
  if (label !== undefined) entity.label = label;
  if (name !== undefined) entity.name = name;
}

/** Reserve the entire batch before any relationships or references are built. */
export const allocateEntityIdentities = (
  document: DomainModelDocument,
  requestedKeys: readonly EntityKey[],
): EntityIdentity[] => {
  const keys = modelEntityKeys(document);
  for (const key of requestedKeys) {
    EntityKeySchema.parse(key);
    if (keys.has(key))
      fail('key.duplicate', `entity key '${key}' is already used.`, [], {
        objectRef: key,
        field: ['key'],
      });
    keys.add(key);
  }
  return reserveEntityIdentities(document, requestedKeys, keys);
};

/** Sequential plans reserve UUIDs up front but check each key on insertion:
 * a preceding command can release it by renaming or removing its owner. */
export function reserveEntityIdentities(
  document: DomainModelDocument,
  requestedKeys: readonly EntityKey[],
  keys?: Set<EntityKey>,
): EntityIdentity[] {
  const reserved = keys ?? modelEntityKeys(document);
  if (!keys) for (const key of requestedKeys) reserved.add(key);
  const ids = modelIds(document);
  return requestedKeys.map((key) => {
    // Reserve business keys as well as IDs, including later creations' keys.
    for (let attempt = 0; attempt < 16; attempt++) {
      const id = globalThis.crypto.randomUUID();
      if (!ids.has(id) && !reserved.has(id)) {
        ids.add(id);
        return { id, key };
      }
    }
    return fail('id.duplicate', 'Could not allocate a fresh entity ID.');
  });
}

export const createEntityMutator = (
  draft: DomainModelDocument,
  entity: EntityAST,
  index = draft.entities.length,
): EntityAST => {
  assertEntityInsertable(draft, entity);
  draft.entities.splice(Math.max(0, index), 0, entity);
  return entity;
};

export const createContractMutator = (
  draft: DomainModelDocument,
  entity: EvidenceEntityAST,
): EvidenceEntityAST => {
  if (entity.kind !== 'contract')
    fail(
      'context.responsibility',
      'createContractMutator requires a Contract.',
    );
  if (entity.contextRef === undefined)
    fail(
      'context.notFound',
      'createContractMutator requires a Contract Context.',
    );
  const context = requireContext(draft, entity.contextRef);
  if ((context.rootRefs ?? []).length > 0) {
    fail(
      'context.rootMissing',
      `Contract Context '${context.id}' already declares rootRefs.`,
      context.rootRefs,
    );
  }
  createEntityMutator(draft, entity);
  replaceContextRootsMutator(draft, context.id, [entity.id]);
  return entity;
};

const STRUCTURAL_ENTITY_FIELDS = [
  'kind',
  'contextRef',
  'stage',
  'entryPlacement',
  'subjectMatter',
  'responsibleRoleRef',
  'roleRefs',
  'access',
  'delivery',
  'callbackRoleRefs',
  'asyncAcceptance',
  'fulfillmentAction',
] as const;

export const hasStructuralEntityPatch = (patch: Readonly<Partial<EntityAST>>) =>
  STRUCTURAL_ENTITY_FIELDS.some((field) => Object.hasOwn(patch, field));

export const updateEntityMutator = (
  draft: DomainModelDocument,
  entityId: string,
  patch: Readonly<Partial<EntityAST>>,
): EntityAST => {
  const entity = requireEntity(draft, entityId);
  if (
    'id' in patch ||
    'key' in patch ||
    'category' in patch ||
    'type' in patch
  ) {
    fail(
      'entity.immutableField',
      'id, key, type and category are immutable in generic updates.',
    );
  }
  if (hasStructuralEntityPatch(patch)) {
    const next = { ...entity };
    assignFields(next, patch);
    assertEntityEdits(draft, [next]);
  }
  assignFields(entity, patch);
  return entity;
};

export interface DeleteEntityOptions {
  /** Responsibility references still block a cascading delete. */
  cascade?: boolean;
}

export interface EntityReference {
  id: string;
  description: string;
  removable: boolean;
}

/** All incoming references, including the responsibility edges cascade may not drop. */
export const entityReferences = (
  document: DomainModelDocument,
  entityId: string,
  execution: Pick<
    StoryExecutionIndex,
    'issueStories' | 'readStories' | 'domainStories' | 'businessStories'
  > = storyExecutionIndex(document),
): EntityReference[] => {
  const references: EntityReference[] = [];
  if (document.manifest.entryContextRefs.includes(entityId))
    references.push({
      id: document.manifest.id,
      description: 'manifest.entryContextRefs',
      removable: false,
    });
  for (const relationship of document.relationships) {
    if (relationship.representativeRefs?.includes(entityId))
      references.push({
        id: relationship.id,
        description: `relationship '${relationship.id}' representativeRefs`,
        removable: false,
      });
    if (
      relationship.sourceRef === entityId ||
      relationship.targetRef === entityId
    ) {
      references.push({
        id: relationship.id,
        description: `relationship '${relationship.id}'`,
        removable: true,
      });
    }
  }
  for (const entity of document.entities) {
    if (entity.id === entityId) continue;
    if (entity.category === 'role') {
      for (const operation of entity.capabilities ?? [])
        if (
          operation.storyStateChanges?.some(
            ({ entityRef }) => entityRef === entityId,
          )
        )
          references.push({
            id: entity.id,
            description: `state changes of '${entity.id}#${operation.name}'`,
            removable: false,
          });
    }
    for (const attribute of entity.attributes ?? []) {
      const source = attribute.source;
      if (
        (isAttributeSourceReference(source) && source.entityRef === entityId) ||
        (source?.kind === 'capability-output' && source.roleRef === entityId)
      ) {
        references.push({
          id: entity.id,
          description: `source of '${entity.id}#${attribute.name}'`,
          removable: false,
        });
      }
    }
    for (const field of [
      'contextRef',
      'responsibleRoleRef',
      'entryPlacement',
      'subjectMatter',
    ] as const) {
      if (
        field in entity &&
        entity[field as keyof typeof entity] === entityId
      ) {
        references.push({
          id: entity.id,
          description: `entity '${entity.id}' ${field}`,
          removable: false,
        });
      }
    }
    if (
      (entity.category === 'participant' &&
        participantAccessRefs(entity).includes(entityId)) ||
      (entity.category === 'evidence' &&
        (entity.delivery?.resourceRef === entityId ||
          entity.delivery?.requestRef === entityId))
    )
      references.push({
        id: entity.id,
        description: `entity '${entity.id}' ${entity.category === 'participant' ? 'access' : 'delivery'}`,
        removable: false,
      });
    if ('roleRefs' in entity && entity.roleRefs?.includes(entityId)) {
      references.push({
        id: entity.id,
        description: `entity '${entity.id}' roleRefs`,
        removable: false,
      });
    }
    if (
      'callbackRoleRefs' in entity &&
      entity.callbackRoleRefs?.includes(entityId)
    )
      references.push({
        id: entity.id,
        description: `entity '${entity.id}' callbackRoleRefs`,
        removable: false,
      });
    if ('rootRefs' in entity && entity.rootRefs?.includes(entityId)) {
      references.push({
        id: entity.id,
        description: `entity '${entity.id}' rootRefs`,
        removable: true,
      });
    }
  }
  const { issueStories, readStories, businessStories, domainStories } =
    execution;
  for (const read of readStories)
    if (
      read.primaryContextRef === entityId ||
      read.rootEntityRef === entityId ||
      read.inputs?.some(({ entityRef }) => entityRef === entityId) ||
      read.steps.some(
        (s) =>
          s.actorRef === entityId ||
          s.targetEntityRef === entityId ||
          s.deniedActorRefs?.includes(entityId),
      )
    )
      references.push({
        id: read.id,
        description: `story '${read.fulfillmentStoryRef ?? read.id}'`,
        removable: false,
      });
  for (const assumption of document.assumptions ?? [])
    if (assumption.targetRefs.some((ref) => ref.entityIds?.includes(entityId)))
      references.push({
        id: assumption.id,
        description: `assumption '${assumption.id}'`,
        removable: false,
      });
  for (const dispute of document.disputes ?? []) {
    const steps = [
      dispute.fieldTarget?.targetStepRef,
      ...dispute.evidenceChain.map((e) => e.stepRef),
    ];
    if (
      steps.some(
        (ref) =>
          ref &&
          issueStories
            .find((s) => s.id === ref.storyId)
            ?.steps.some(
              (s) => s.id === ref.stepId && s.workObjectRef === entityId,
            ),
      )
    )
      references.push({
        id: dispute.id,
        description: `dispute '${dispute.id}'`,
        removable: false,
      });
  }
  for (const story of businessStories)
    if (Object.values(story.inputs).includes(entityId))
      references.push({
        id: story.id,
        description: `story '${story.id}' inputs`,
        removable: false,
      });
  for (const story of domainStories)
    if (
      story.contextRef === entityId ||
      story.rootEntityRef === entityId ||
      story.inputs?.some(({ entityRef }) => entityRef === entityId) ||
      story.steps.some(
        (step) =>
          step.entityRef === entityId ||
          step.actingRoleRef === entityId ||
          step.deniedActorRefs?.includes(entityId),
      )
    )
      references.push({
        id: story.id,
        description: `story '${story.id}'`,
        removable: false,
      });
  for (const rule of document.rules) {
    if (
      rule.contextRef === entityId ||
      rule.target?.entityRef === entityId ||
      rule.trigger?.subjectRef === entityId ||
      rule.trigger?.requestRef === entityId ||
      Object.values(rule.bindings).some(
        (binding) => 'ref' in binding && binding.ref === entityId,
      )
    ) {
      references.push({
        id: rule.id,
        description: `rule '${rule.id}'`,
        removable: !document.stories.some(
          (story) => story.forkedFrom?.triggerRuleRef === rule.id,
        ),
      });
    }
  }
  for (const story of issueStories) {
    if (
      story.primaryContextRef === entityId ||
      story.inputs?.some((input) => input.entityRef === entityId)
    )
      references.push({
        id: story.id,
        description: `story '${story.id}'`,
        removable: false,
      });
    for (const fixture of story.fixtures ?? []) {
      if (fixture.workObjectRef === entityId)
        references.push({
          id: story.id,
          description: `story fixture '${story.id}#${fixture.id}'`,
          removable: false,
        });
    }
    for (const step of story.steps) {
      if (
        [step.actorRef, step.targetActorRef, step.workObjectRef].includes(
          entityId,
        ) ||
        step.deniedActorRefs?.includes(entityId)
      )
        references.push({
          id: story.id,
          description: `story step '${story.id}#${step.id}'`,
          removable: false,
        });
    }
  }
  return references;
};

/** Check all surviving references before deleting any member of the selection. */
export const deleteEntitiesMutator = (
  draft: DomainModelDocument,
  entityIds: readonly string[],
  options: DeleteEntityOptions = {},
): boolean => {
  const ids = new Set(entityIds);
  if (!ids.size) return false;
  for (const id of ids) requireEntity(draft, id);
  const survivors = draft.entities.filter((entity) => !ids.has(entity.id));
  const retained = { ...draft, entities: survivors };
  // Resolve operations before removing their targets from the entity list.
  const execution = storyExecutionIndex(draft);
  const references = [...ids].flatMap((id) =>
    entityReferences(retained, id, execution),
  );
  const remaining = options.cascade
    ? references.filter((reference) => !reference.removable)
    : references;
  if (remaining.length > 0) {
    fail(
      'entity.referenced',
      `entity '${[...ids].join("', '")}' is still referenced.`,
      [...new Set(remaining.map((reference) => reference.description))],
    );
  }
  const removedIds = new Set(references.map((reference) => reference.id));
  draft.entities = survivors;
  if (references.length > 0) {
    draft.relationships = draft.relationships.filter(
      (relationship) => !removedIds.has(relationship.id),
    );
    // Clear derivation owners as well as the rules that referenced the entity.
    for (const entity of draft.entities) {
      if (
        'rootRefs' in entity &&
        entity.rootRefs?.some((ref) => ids.has(ref))
      ) {
        entity.rootRefs = entity.rootRefs.filter((ref) => !ids.has(ref));
      }
      for (const attribute of entity.attributes ?? []) {
        if (
          attribute.derivedByRuleRef !== undefined &&
          removedIds.has(attribute.derivedByRuleRef)
        )
          delete attribute.derivedByRuleRef;
      }
    }
    const removedRules = new Set(
      draft.rules.filter(({ id }) => removedIds.has(id)).map(({ id }) => id),
    );
    draft.rules = draft.rules.filter(({ id }) => !removedRules.has(id));
    for (const assumption of draft.assumptions ?? []) {
      for (const target of assumption.targetRefs) {
        if (!target.ruleIds?.some((id) => removedRules.has(id))) continue;
        const ruleIds = target.ruleIds.filter((id) => !removedRules.has(id));
        if (ruleIds.length) target.ruleIds = ruleIds;
        else delete target.ruleIds;
      }
    }
  }
  return true;
};

export const replaceContextRootsMutator = (
  draft: DomainModelDocument,
  contextId: string,
  rootRefs: readonly string[] | undefined,
): ContextEntityAST => {
  const context = requireContext(draft, contextId);
  if (rootRefs?.length) {
    if (context.kind === 'pre_contract')
      fail(
        'context.rootNotAllowed',
        'Pre-contract Context cannot declare roots.',
      );
    if (context.kind === 'contract' && rootRefs.length > 1)
      fail(
        'context.rootMissing',
        'Contract Context can declare only one root Contract.',
      );
    if (new Set(rootRefs).size !== rootRefs.length)
      fail('context.rootNotAllowed', 'Context roots must be unique.');
    for (const ref of rootRefs) {
      const root = requireEntity(draft, ref);
      const correctKind =
        context.kind === 'contract'
          ? root.category === 'evidence' && root.kind === 'contract'
          : root.category === 'participant';
      if (
        !correctKind ||
        !('contextRef' in root) ||
        root.contextRef !== context.id
      )
        fail(
          'context.responsibility',
          `Root '${ref}' must be a ${context.kind === 'contract' ? 'Contract' : 'Participant'} in this Context.`,
        );
    }
  }
  const next = { ...context };
  if (rootRefs?.length) next.rootRefs = [...rootRefs];
  else delete next.rootRefs;
  assertEntityEdits(draft, [next]);
  assignFields(context, { rootRefs: next.rootRefs });
  return context;
};
