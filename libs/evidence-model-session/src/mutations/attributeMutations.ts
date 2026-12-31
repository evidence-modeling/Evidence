import { current, isDraft } from 'immer';
import { selectStoryPlans } from '@evidence/model-core';
import {
  type AttributeAST,
  type DomainModelDocument,
  isAttributeName,
  isAttributeSourceReference,
} from '@evidence/schema';
import { assignFields } from './entityMutations.js';
import { fail, requireAttribute, requireEntity } from './guards.js';
import { assertRuleCel, deleteRuleMutator } from './ruleMutations.js';

/** A field rename, removal or type change can invalidate a rule's CEL environment. */
const checkDependentRules = (
  draft: DomainModelDocument,
  entityId: string,
): void => {
  for (const rule of draft.rules) {
    if (
      Object.values(rule.bindings).some(
        (binding) => 'ref' in binding && binding.ref === entityId,
      )
    )
      assertRuleCel(draft, rule);
  }
};

const assertAttributeShape = (attribute: AttributeAST): void => {
  if (!isAttributeName(attribute.name))
    fail(
      'id.invalid',
      `attribute name '${attribute.name}' must use lower snake_case.`,
    );
  if (attribute.label.trim() === '')
    fail('attribute.notFound', 'attribute label must not be empty.');
  if (attribute.meaning.trim() === '')
    fail(
      'attribute.notFound',
      `attribute '${attribute.name}' must state who provides the value.`,
    );
};

export const addAttributeMutator = (
  draft: DomainModelDocument,
  entityId: string,
  attribute: AttributeAST,
  index?: number,
): AttributeAST => {
  const entity = requireEntity(draft, entityId);
  assertAttributeShape(attribute);
  if (entity.attributes?.some((item) => item.name === attribute.name)) {
    fail(
      'attribute.duplicate',
      `entity '${entity.id}' already has attribute '${attribute.name}'.`,
    );
  }
  entity.attributes ??= [];
  entity.attributes.splice(
    Math.max(0, index ?? entity.attributes.length),
    0,
    attribute,
  );
  checkDependentRules(draft, entityId);
  return attribute;
};

const requireUnreferencedSource = (
  model: DomainModelDocument,
  entityRef: string,
  name: string,
): void => {
  const readers = model.entities.flatMap((entity) =>
    (entity.attributes ?? []).flatMap((attribute) => {
      const source = attribute.source;
      return isAttributeSourceReference(source) &&
        source.entityRef === entityRef &&
        source.attribute === name
        ? [`${entity.id}#${attribute.name}`]
        : [];
    }),
  );
  for (const entity of model.entities) {
    if (entity.category !== 'role') continue;
    for (const operation of entity.capabilities ?? [])
      if (
        operation.storyStateChanges?.some(
          (change) => change.entityRef === entityRef && change.field === name,
        )
      )
        readers.push(`${entity.id}#${operation.name}`);
  }
  let hasOverrides = false;
  for (const story of model.stories) {
    if (
      story.composition?.prerequisiteBindings?.some(
        (binding) => binding.instanceOverrides?.steps,
      )
    )
      hasOverrides = true;
    for (const fixture of story.fixtures ?? [])
      if (
        fixture.workObjectRef === entityRef &&
        Object.hasOwn(fixture.values, name)
      )
        readers.push(`${story.id}#${fixture.id}`);
    for (const scene of story.scenes)
      for (const step of scene.steps) {
        if (step.kind === 'reference' && step.overrides?.steps)
          hasOverrides = true;
        if (
          step.kind === 'operation' &&
          step.objectRef === entityRef &&
          'values' in step &&
          step.values &&
          Object.hasOwn(step.values, name)
        )
          readers.push(`${story.id}#${step.id}`);
      }
  }
  // An optional field can be present only in the sample of one call. In that
  // case the original operation alone does not identify the affected reader.
  if (!readers.length && hasOverrides) {
    const snapshot = isDraft(model) ? current(model) : model;
    for (const plan of selectStoryPlans(snapshot))
      for (const row of plan.rows) {
        const step = row.issue ?? row.step;
        if (
          row.entityRef === entityRef &&
          'values' in step &&
          step.values &&
          Object.hasOwn(step.values, name)
        )
          readers.push(row.instanceId);
      }
  }
  if (readers.length > 0)
    fail(
      'attribute.referenced',
      `Source attribute '${entityRef}#${name}' is still referenced.`,
      readers,
    );
};

export interface RemoveAttributeOptions {
  cascade?: boolean;
}

export const removeAttributeMutator = (
  draft: DomainModelDocument,
  entityId: string,
  attributeName: string,
  options: RemoveAttributeOptions = {},
): boolean => {
  const entity = requireEntity(draft, entityId);
  const attribute = requireAttribute(entity, attributeName);
  requireUnreferencedSource(draft, entityId, attributeName);
  if (attribute.derivedByRuleRef !== undefined) {
    if (!options.cascade)
      fail(
        'rule.referenced',
        `attribute '${entity.id}.${attribute.name}' is written by rule '${attribute.derivedByRuleRef}'.`,
        [attribute.derivedByRuleRef],
      );
    deleteRuleMutator(draft, attribute.derivedByRuleRef, { cascade: true });
  }
  entity.attributes?.splice(
    entity.attributes.findIndex((item) => item.name === attributeName),
    1,
  );
  if (entity.attributes?.length === 0) delete entity.attributes;
  checkDependentRules(draft, entityId);
  return true;
};

export const updateAttributeMutator = (
  draft: DomainModelDocument,
  entityId: string,
  attributeName: string,
  patch: Readonly<Partial<AttributeAST>>,
): AttributeAST => {
  const entity = requireEntity(draft, entityId);
  const attribute = requireAttribute(entity, attributeName);
  if (patch.name !== undefined && patch.name !== attribute.name) {
    requireUnreferencedSource(draft, entityId, attributeName);
    const writers = draft.rules.filter(
      (rule) =>
        rule.target?.entityRef === entity.id &&
        rule.target.attribute === attribute.name,
    );
    if (writers.length > 0)
      fail(
        'rule.referenced',
        `attribute '${entity.id}.${attribute.name}' is written by a rule and cannot be renamed.`,
        writers.map((rule) => rule.id),
      );
    if (entity.attributes?.some((item) => item.name === patch.name))
      fail(
        'attribute.duplicate',
        `entity '${entity.id}' already has attribute '${patch.name}'.`,
      );
  }
  assertAttributeShape({ ...attribute, ...patch });
  const changesType =
    ('valueType' in patch && patch.valueType !== attribute.valueType) ||
    ('name' in patch && patch.name !== attribute.name);
  assignFields(attribute, patch);
  if (changesType) checkDependentRules(draft, entityId);
  return attribute;
};
