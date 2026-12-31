import {
  expectedStoryRejectionStatus,
  isPartyRole,
  isRuleClockBinding,
  isStoryNavigationRead,
  isStoryValueOfType,
  type ResourceProgram,
  type DomainModelDocument,
  type EntityAST,
} from '@evidence/schema';
import {
  indexAggregateOwnerParties,
  rootedAggregateRefs,
  type indexDomainHierarchies,
  type RootedParticipant,
} from '../queries/domainHierarchy.js';
import { addIssue, type InlineScope, type IssueContext } from './modelIndex.js';
import {
  hasParticipantWrite,
  resolveParticipantAccess,
} from '../model/participantAccess.js';
import { isStoryInputResource } from './storyInputResource.js';
import { operationDependencies } from '../story/operationFacts.js';
import { programPath } from './storyIssueLocation.js';

interface DomainInstance {
  entityRef: string;
  parent?: DomainInstance;
  deleted?: true;
  owner?: 'primary' | 'foreign';
}

function isLive(instance: DomainInstance | undefined): boolean {
  if (!instance) return false;
  for (
    let current: DomainInstance | undefined = instance;
    current;
    current = current.parent
  )
    if (current.deleted) return false;
  return true;
}

export interface DomainValidationGraph {
  entities: ReadonlyMap<string, EntityAST>;
  rooted: ReadonlyMap<string, RootedParticipant>;
  derivations: ReadonlyMap<string, ReadonlyMap<string, string>>;
  clockRules: ReadonlyMap<string, string>;
}

export function validateDomainGraph(
  document: DomainModelDocument,
  ctx: IssueContext,
  hierarchyOf: ReturnType<typeof indexDomainHierarchies>,
): DomainValidationGraph {
  const entities = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  );
  const rooted = new Map<string, RootedParticipant>();
  for (const context of document.entities)
    if (
      context.category === 'context' &&
      context.kind === 'domain' &&
      context.rootRefs
    ) {
      for (const [id, refs] of rootedAggregateRefs(hierarchyOf(context)))
        rooted.set(id, refs);
    }
  for (const [i, entity] of document.entities.entries())
    if (
      entity.category === 'participant' &&
      entity.access &&
      !rooted.has(entity.id)
    )
      addIssue(
        ctx,
        'entity.domainHierarchy.unrooted',
        ['entities', i, 'access'],
        'A participant with access needs a unique path to a declared domain root.',
        entity.id,
      );
  const playersByRole = Map.groupBy(
    document.relationships.filter((edge) => edge.kind === 'plays_role'),
    (edge) => edge.targetRef,
  );
  const ownerParties = indexAggregateOwnerParties(document);
  for (const [i, entity] of document.entities.entries()) {
    if (entity.category !== 'participant' || !entity.access) continue;
    const root = rooted.get(entity.id)?.rootRef;
    if (!root) continue;
    for (const [j, grant] of entity.access.entries()) {
      if (
        !('roleRefs' in grant) ||
        grant.operation === 'read' ||
        grant.operation === 'list'
      )
        continue;
      for (const [k, role] of grant.roleRefs.entries()) {
        const players = playersByRole.get(role);
        if (
          grant.scope === 'global'
            ? players?.length
            : !players?.some(
                ({ sourceRef }) =>
                  sourceRef === (ownerParties.get(root) ?? root),
              )
        )
          addIssue(
            ctx,
            'entity.roleRefs.foreign',
            ['entities', i, 'access', j, 'roleRefs', k],
            'An own writer must be played by the aggregate owner. A global writer cannot have a player.',
            entity.id,
          );
      }
    }
  }
  const derivations = new Map<string, Map<string, string>>();
  const clockRules = new Map<string, string>();
  for (const [i, rule] of document.rules.entries()) {
    if (rule.kind !== 'derivation') continue;
    const { entityRef, attribute } = rule.target;
    const entity = entities.get(entityRef);
    if (
      entity?.category !== 'participant' ||
      !hasParticipantWrite(entity) ||
      !rooted.has(entityRef)
    )
      continue;
    const byField = derivations.get(entityRef) ?? new Map<string, string>();
    byField.set(attribute, rule.id);
    derivations.set(entityRef, byField);
    if (attribute === 'id')
      addIssue(
        ctx,
        'rule.derivation.mismatch',
        ['rules', i, 'target'],
        'Aggregate identity is generated, not derived.',
        rule.id,
      );
    for (const [alias, binding] of Object.entries(rule.bindings)) {
      if (isRuleClockBinding(alias, binding)) {
        if (!clockRules.has(entityRef)) clockRules.set(entityRef, rule.id);
      } else if ('ref' in binding && entities.has(binding.ref)) {
        let ref: string | undefined = entityRef;
        while (ref !== undefined && ref !== binding.ref)
          ref = rooted.get(ref)?.parentRef;
        if (ref === undefined)
          addIssue(
            ctx,
            'rule.binding.noSource',
            ['rules', i, 'bindings', alias],
            'An aggregate derivation can only bind the written resource or one of its ancestors.',
            rule.id,
          );
      }
    }
  }
  return { entities, rooted, derivations, clockRules };
}

export function resourceSampleIssue(
  resource: EntityAST,
  derived: ReadonlyMap<string, string> | undefined,
  name: string,
  value: unknown,
) {
  const attribute = resource.attributes?.find((item) => item.name === name);
  const ruleRef = derived?.get(name) ?? attribute?.derivedByRuleRef;
  if (ruleRef !== undefined)
    return `Derived field '${name}' is computed by '${ruleRef}', not a story input.`;
  if (!attribute || !isStoryValueOfType(value, attribute.valueType))
    return `Unknown or invalid field '${name}'.`;
  return undefined;
}

export function validateResourcePrograms(
  { entities, rooted, derivations, clockRules }: DomainValidationGraph,
  ctx: IssueContext,
  model: DomainModelDocument,
  programs: readonly ResourceProgram[],
  scopes: ReadonlyMap<string, InlineScope>,
) {
  const resourceProgramIds = new Set<string>();
  for (const story of programs) {
    const issue = (at: (number | string)[], message: string) =>
      addIssue(
        ctx,
        'story.resource',
        programPath(model, story, at),
        message,
        story.id,
      );
    resourceProgramIds.add(story.id);
    const context = entities.get(story.contextRef);
    if (
      context?.category !== 'context' ||
      context.kind !== 'domain' ||
      !context.rootRefs?.includes(story.rootEntityRef)
    )
      issue(['rootEntityRef'], 'Expected a root in this domain context.');
    const prior = new Map<string, DomainInstance>();
    const inline = scopes.get(story.id);
    // References and operations from other contexts are not in this resource
    // program. Their qualified outputs are visible only through resolved rows.
    if (inline)
      for (const row of inline.outputs.values()) {
        if (
          row.storyId === story.id &&
          row.rootEntityRef === story.rootEntityRef
        )
          continue;
        prior.set(row.ref, { entityRef: row.entityRef });
      }
    if (story.prerequisites?.length) {
      interface ImportedInstance {
        readonly ref: string;
        readonly type: string;
        readonly parent?: ImportedInstance;
      }
      const imported = new Map<string, DomainInstance>();
      function intern({ ref, type, parent }: ImportedInstance): DomainInstance {
        let instance = imported.get(ref);
        if (!instance) {
          instance = {
            entityRef: type,
            ...(parent && { parent: intern(parent) }),
          };
          imported.set(ref, instance);
        }
        return instance;
      }
      for (const [alias, instance] of operationDependencies(model, story.id))
        prior.set(alias, intern(instance));
    }
    for (const [j, input] of (story.inputs ?? []).entries()) {
      const ref = `input.${input.sourceId ?? input.id}`;
      if (prior.has(ref)) issue(['inputs', j, 'id'], 'Duplicate input ID.');
      if (!isStoryInputResource(entities.get(input.entityRef)))
        issue(
          ['inputs', j, 'entityRef'],
          'Expected a resource or evidence input.',
        );
      prior.set(ref, { entityRef: input.entityRef });
    }
    const stepIds = new Set<string>();
    for (const [j, step] of story.steps.entries()) {
      const fail = (key: string, message: string) =>
        issue(['steps', j, key], message);
      if (stepIds.has(step.id)) fail('id', 'Duplicate step ID.');
      stepIds.add(step.id);
      const entity = entities.get(step.entityRef),
        role = entities.get(step.actingRoleRef),
        participant = rooted.get(step.entityRef);
      if (
        entity?.category !== 'participant' ||
        entity.contextRef !== story.contextRef ||
        participant?.rootRef !== story.rootEntityRef
      ) {
        fail('entityRef', 'Expected a participant in this aggregate.');
        continue;
      }
      const query = step.operation === 'read' || step.operation === 'list';
      const navigates = isStoryNavigationRead(step);
      const rejection = expectedStoryRejectionStatus(step);
      if (
        !isPartyRole(role) ||
        (!query &&
          (role.contextRef !== story.contextRef ||
            (rejection !== 403 &&
              !resolveParticipantAccess(entity, step.operation, role.id))))
      )
        fail(
          'actingRoleRef',
          query
            ? 'A reader must be a party role, not a capability provider.'
            : 'Use a party role in this domain with access for this operation; a calculator cannot create or modify resources.',
        );
      for (const [k, denied] of (step.deniedActorRefs ?? []).entries())
        if (!isPartyRole(entities.get(denied)))
          issue(
            ['steps', j, 'deniedActorRefs', k],
            `Expected a denied party role at '${denied}'. A capability or slot cannot call a domain operation.`,
          );
      const creates = step.operation === 'create';
      const addressesParent = creates || step.operation === 'list';
      const key = addressesParent ? 'parentStepRef' : 'targetStepRef';
      const needed = addressesParent ? participant.parentRef : entity.id;
      const row = inline?.local.get(step.id);
      const lookup = (ref: string) =>
        prior.get(
          !row && ref.startsWith(`${story.id}#`)
            ? ref.slice(story.id.length + 1)
            : ref,
        );
      const ref =
        (addressesParent ? row?.parentRef : row?.targetRef) ?? step[key];
      const source = ref ? lookup(ref) : undefined;
      if (
        !query &&
        (step.scope !== undefined || step.entitlementRef !== undefined)
      )
        fail(
          'scope',
          'A write takes its scope from the access declaration, not the caller.',
        );
      if (
        source?.owner &&
        !navigates &&
        step.operation !== 'list' &&
        rejection === undefined &&
        (query
          ? step.scope === 'own'
          : resolveParticipantAccess(entity, step.operation, step.actingRoleRef)
              ?.scope === 'own') &&
        source.owner !== (step.actorSlot ?? 'primary')
      )
        fail(
          'actorSlot',
          'An own operation cannot address another principal’s resource.',
        );
      const contextualNavigation =
        step.operation === 'list' &&
        ref === undefined &&
        step.readKind === 'contextual_collection' &&
        (step.halRel !== undefined || !!story.prerequisites?.length);
      if (
        (addressesParent ? step.targetStepRef : step.parentStepRef) !==
          undefined ||
        (!contextualNavigation &&
          (navigates
            ? ref !== undefined && !isLive(source)
            : needed
              ? source?.entityRef !== needed || !isLive(source)
              : ref !== undefined))
      )
        fail(
          key,
          'Expected a live input or earlier step for the addressed participant.',
        );
      for (const [name, ref] of Object.entries(step.uses ?? {}))
        if (!isLive(lookup(row?.uses[name] ?? ref)))
          issue(
            ['steps', j, 'uses', name],
            `Expected a live input or earlier step at '${ref}'.`,
          );
      const values = Object.entries(step.values ?? {});
      if (query || step.operation === 'delete') {
        if (values.length)
          fail('values', 'Queries and deletes do not take a request body.');
      } else {
        const derived = derivations.get(entity.id);
        for (const [name, value] of values) {
          const message = resourceSampleIssue(entity, derived, name, value);
          if (message) issue(['steps', j, 'values', name], message);
        }
        const clockRule = clockRules.get(entity.id);
        if (step.asOf === undefined && clockRule !== undefined)
          fail(
            'asOf',
            `An explicit business clock is required by '${clockRule}'.`,
          );
      }
      if (rejection !== undefined) continue;
      if (step.operation === 'delete') {
        if (source?.entityRef === entity.id) source.deleted = true;
      } else if (creates || navigates) {
        const parent =
          !navigates || source?.entityRef === participant.parentRef
            ? source
            : undefined;
        prior.set(row?.ref ?? step.id, {
          entityRef: entity.id,
          parent,
          owner: parent
            ? parent.owner
            : creates
              ? (step.actorSlot ?? 'primary')
              : undefined,
        });
      } else if (step.operation !== 'list' && source?.entityRef === entity.id) {
        prior.set(row?.ref ?? step.id, source);
      }
    }
  }
  for (const [i, story] of model.stories.entries())
    for (const [j, id] of (story.composition?.prerequisites ?? []).entries())
      if (
        !resourceProgramIds.has(id) ||
        story.composition!.prerequisites!.indexOf(id) !== j
      )
        addIssue(
          ctx,
          'story.resource',
          ['stories', i, 'composition', 'prerequisites', j],
          'Expected a distinct story ID with resource operations.',
          story.id,
        );
}
