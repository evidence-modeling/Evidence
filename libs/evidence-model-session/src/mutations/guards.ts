import {
  EntityIdSchema,
  equalJsonData,
  EntityKeySchema,
  type AttributeAST,
  type ContextEntityAST,
  type DomainModelDocument,
  type EntityAST,
  isContextEntity,
  isDomainId,
  isPartyRole,
  type RoleEntityAST,
  type StoryStepAST,
} from '@evidence/schema';
import type { ToolFailureTarget } from '../toolRecovery.js';
import {
  applyStoryCatalog,
  authoredStories,
  entityPlacementIssues,
} from '@evidence/model-core';

import {
  ModelMutationError,
  type MutationErrorCode,
  type MutationIssueLocation,
} from './errors.js';

export function fail(
  code: MutationErrorCode,
  message: string,
  details: readonly string[] = [],
  location?: MutationIssueLocation | ToolFailureTarget,
): never {
  throw new ModelMutationError(code, message, details, location);
}

// A simulated input isn't independent evidence for a formula. Keep explicit
// assertions and retain unmarked samples conservatively for historical models.
export function preserveComputedSample(
  draft: DomainModelDocument,
  entityId: string,
  name: string,
) {
  const path = `$.${name}`;
  const paths = [path, `$["${name}"]`, `$['${name}']`];
  function migrate(
    step: Partial<Pick<StoryStepAST, 'values' | 'expect'>>,
    title: string,
    simulated: boolean,
  ) {
    if (!step.values || !Object.hasOwn(step.values, name)) return;
    // Inserted steps can still reference the caller's (possibly frozen) JSON.
    const { [name]: sample, ...remaining } = step.values;
    if (!simulated) {
      let asserted = false;
      if (step.expect)
        for (const key of paths) {
          if (!Object.hasOwn(step.expect, key)) continue;
          if (!equalJsonData(step.expect[key], sample))
            fail(
              'attribute.source',
              `故事「${title}」的 ${name} 样本与预期值冲突，请先核对。`,
            );
          asserted = true;
        }
      if (!asserted) step.expect = { ...step.expect, [path]: sample };
    }
    step.values = remaining;
    return true;
  }
  if (draft.storyCatalog) {
    const stories = authoredStories(draft);
    let changed = false;
    for (const story of stories)
      for (const scene of story.scenes)
        for (const step of scene.steps) {
          if (
            step.kind !== 'operation' ||
            step.objectRef !== entityId ||
            !('values' in step)
          )
            continue;
          if (
            migrate(
              step,
              story.title,
              story.provenance === 'simulation' ||
                ('provenance' in step && step.provenance === 'simulation'),
            )
          )
            changed = true;
        }
    if (changed) applyStoryCatalog(draft, stories);
    return;
  }
  for (const story of draft.stories)
    for (const step of story.steps)
      if (step.workObjectRef === entityId)
        migrate(
          step,
          story.title,
          story.provenance === 'simulation' || step.provenance === 'simulation',
        );
  for (const story of draft.domainStories ?? [])
    for (const step of story.steps)
      if (step.entityRef === entityId) migrate(step, story.title, false);
}

export const assertId = (id: string): void => {
  if (!isDomainId(id)) {
    fail('id.invalid', `'${id}' does not match the FM identifier grammar.`);
  }
};

export const modelIds = (document: DomainModelDocument): Set<string> =>
  new Set(
    [
      document.entities,
      document.relationships,
      document.rules,
      document.stories,
      document.readStories,
      document.domainStories ?? [],
      document.businessStories ?? [],
      document.assumptions ?? [],
      document.disputes ?? [],
    ].flatMap((items) => items.map(({ id }) => id)),
  );

export const assertUniqueId = (
  document: DomainModelDocument,
  id: string,
): void => {
  const taken =
    document.entities.some((entity) => entity.id === id) ||
    document.relationships.some((relationship) => relationship.id === id) ||
    document.rules.some((rule) => rule.id === id) ||
    document.stories.some((story) => story.id === id);

  if (taken) {
    fail('id.duplicate', `id '${id}' is already used by another model source.`);
  }
};

export const requireEntity = (
  document: DomainModelDocument,
  entityId: string,
): EntityAST => {
  const entity = document.entities.find((item) => item.id === entityId);

  return (
    entity ??
    fail('entity.notFound', `unknown entity '${entityId}'.`, [], {
      kind: 'entity',
      reference: entityId,
    })
  );
};

export const requireContext = (
  document: DomainModelDocument,
  contextId: string,
): ContextEntityAST => {
  const context = requireEntity(document, contextId);

  return isContextEntity(context)
    ? context
    : fail('context.notFound', `'${contextId}' is not a Context.`);
};

export const requireContractContext = (
  document: DomainModelDocument,
  contextId: string,
): ContextEntityAST => {
  const context = requireContext(document, contextId);

  return context.kind === 'contract'
    ? context
    : fail('context.notContract', `'${contextId}' is not a Contract Context.`);
};

export const requirePartyRole = (
  document: DomainModelDocument,
  roleId: string,
): RoleEntityAST => {
  const role = requireEntity(document, roleId);

  return isPartyRole(role)
    ? role
    : fail('role.notParty', `'${roleId}' must be a Party Role.`);
};

export const requireAttribute = (
  entity: EntityAST,
  attributeName: string,
): AttributeAST => {
  const attribute = entity.attributes?.find(
    (candidate) => candidate.name === attributeName,
  );

  return (
    attribute ??
    fail(
      'attribute.notFound',
      `entity '${entity.id}' has no attribute '${attributeName}'.`,
    )
  );
};

export function assertEntityKeyAvailable(
  document: DomainModelDocument,
  key: string,
  ownId: string,
): void {
  for (const other of document.entities) {
    if (other.id === ownId) continue;
    if (other.key === key)
      fail('key.duplicate', `entity key '${key}' is already used.`);
    if (other.id === key)
      fail(
        'key.duplicate',
        `entity key '${key}' is already used as an entity ID.`,
      );
  }
}

/** Category-specific guards that keep an inserted object well formed. */
export const assertEntityInsertable = (
  document: DomainModelDocument,
  entity: EntityAST,
): void => {
  if (!EntityIdSchema.safeParse(entity.id).success)
    fail('id.invalid', `'${entity.id}' must be a lowercase UUID.`);
  EntityKeySchema.parse(entity.key);
  assertUniqueId(document, entity.id);
  assertEntityKeyAvailable(document, entity.key, entity.id);
  if (document.entities.some(({ key }) => key === entity.id))
    fail(
      'id.duplicate',
      `entity ID '${entity.id}' is already used as an entity key.`,
    );
  assertEntityPlacement(document, entity);
};

export const assertEntityPlacement = (
  document: DomainModelDocument,
  entity: EntityAST,
): void => {
  const [issue] = entityPlacementIssues(document, entity);
  if (!issue) return;
  const candidates =
    entity.category === 'evidence' && issue.path[0] === 'responsibleRoleRef'
      ? document.entities
          .filter(
            (role) =>
              isPartyRole(role) &&
              role.contextRef === entity.contextRef &&
              !entityPlacementIssues(document, {
                ...entity,
                responsibleRoleRef: role.id,
              }).some(({ path }) => path[0] === 'responsibleRoleRef'),
          )
          .map(({ key }) => key)
      : undefined;
  fail(issue.code, issue.message, [], {
    objectRef: entity.key,
    contextRef: 'contextRef' in entity ? entity.contextRef : undefined,
    field: issue.path,
    candidates,
  });
};
