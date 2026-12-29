import { isRuleClockBinding, type DomainModelDocument } from '@evidence/schema';
import {
  indexAggregateOwnerParties,
  rootedAggregateRefs,
  type indexDomainHierarchies,
  type RootedParticipant,
} from '../queries/domainHierarchy.js';
import { addIssue, type IssueContext } from './modelIndex.js';

export function validateDomainStories(
  document: DomainModelDocument,
  ctx: IssueContext,
  ids: Set<string>,
  hierarchyOf: ReturnType<typeof indexDomainHierarchies>,
) {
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
      entity.roleRefs &&
      !rooted.has(entity.id)
    )
      addIssue(
        ctx,
        'entity.domainHierarchy.unrooted',
        ['entities', i, 'roleRefs'],
        'A writable participant needs a unique path to a declared domain root.',
        entity.id,
      );
  const playersByRole = Map.groupBy(
    document.relationships.filter((edge) => edge.kind === 'plays_role'),
    (edge) => edge.targetRef,
  );
  const ownerParties = indexAggregateOwnerParties(document);
  for (const [i, entity] of document.entities.entries()) {
    if (entity.category !== 'participant' || !entity.roleRefs) continue;
    const root = rooted.get(entity.id)?.rootRef;
    for (const [j, role] of entity.roleRefs.entries()) {
      const players = playersByRole.get(role);
      if (
        root &&
        players?.length &&
        !players.some(
          ({ sourceRef }) =>
            sourceRef === root || sourceRef === ownerParties.get(root),
        )
      )
        addIssue(
          ctx,
          'entity.roleRefs.foreign',
          ['entities', i, 'roleRefs', j],
          'An owner role must be played by the aggregate root or its single required local Party.',
          entity.id,
        );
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
      !entity.roleRefs?.length ||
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
  const domainIds = new Set<string>();
  for (const [i, story] of (document.domainStories ?? []).entries()) {
    const path = ['domainStories', i];
    const issue = (at: (number | string)[], message: string) =>
      addIssue(ctx, 'domainStory.invalid', [...path, ...at], message, story.id);
    if (ids.has(story.id))
      addIssue(
        ctx,
        'id.duplicate',
        [...path, 'id'],
        'Duplicate domain story ID.',
        story.id,
      );
    ids.add(story.id);
    domainIds.add(story.id);
    const context = entities.get(story.contextRef);
    if (
      context?.category !== 'context' ||
      context.kind !== 'domain' ||
      !context.rootRefs?.includes(story.rootEntityRef)
    )
      issue(['rootEntityRef'], 'Expected a root in this domain context.');
    const prior = new Map<string, { entityRef: string; lineage: string[] }>();
    const deleted = new Set<string>();
    for (const [j, step] of story.steps.entries()) {
      const fail = (key: string, message: string) =>
        issue(['steps', j, key], message);
      if (prior.has(step.id)) fail('id', 'Duplicate step ID.');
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
      if (
        role?.category !== 'role' ||
        role.kind !== 'party' ||
        role.contextRef !== story.contextRef ||
        (step.operation !== 'read' && !entity.roleRefs?.includes(role.id))
      )
        fail(
          'actingRoleRef',
          'Expected an authorized party role in this domain.',
        );
      const create = step.operation === 'create';
      const key = create ? 'parentStepRef' : 'targetStepRef';
      const needed = create ? participant.parentRef : entity.id;
      const ref = step[key];
      const source = ref ? prior.get(ref) : undefined;
      if (
        (create ? step.targetStepRef : step.parentStepRef) !== undefined ||
        (needed ? source?.entityRef !== needed : ref !== undefined) ||
        source?.lineage.some((id) => deleted.has(id))
      )
        fail(
          key,
          'Expected a live earlier step for the addressed participant.',
        );
      const values = Object.keys(step.values ?? {});
      if (step.operation === 'read' || step.operation === 'delete') {
        if (values.length)
          fail('values', 'Reads and deletes do not take a request body.');
      } else {
        const derived = derivations.get(entity.id);
        for (const name of values) {
          const ruleRef =
            derived?.get(name) ??
            entity.attributes?.find((attribute) => attribute.name === name)
              ?.derivedByRuleRef;
          if (ruleRef !== undefined)
            issue(
              ['steps', j, 'values', name],
              `Derived field '${name}' is computed by '${ruleRef}', not a story input.`,
            );
        }
        const clockRule = clockRules.get(entity.id);
        if (step.asOf === undefined && clockRule !== undefined)
          fail(
            'asOf',
            `An explicit business clock is required by '${clockRule}'.`,
          );
      }
      const chain = source?.lineage ?? [];
      if (step.operation === 'delete') deleted.add(chain.at(-1) ?? step.id);
      prior.set(step.id, {
        entityRef: entity.id,
        lineage: create ? [...chain, step.id] : chain,
      });
    }
  }
  for (const [i, journey] of document.journeys.entries())
    for (const [j, id] of (journey.prerequisites ?? []).entries())
      if (!domainIds.has(id) || journey.prerequisites!.indexOf(id) !== j)
        addIssue(
          ctx,
          'domainStory.invalid',
          ['journeys', i, 'prerequisites', j],
          'Expected a distinct domain story ID.',
          journey.id,
        );
}
