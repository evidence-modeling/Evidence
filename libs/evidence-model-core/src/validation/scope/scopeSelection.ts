import {
  isRecord,
  ownerContextOf,
  entitySignature,
  isContextEntity,
  type DomainModelDocument,
} from '@evidence/schema';

type ScopeObject = DomainModelDocument[
  | 'entities'
  | 'rules'
  | 'relationships'][number];

export class ScopeSelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScopeSelectionError';
  }
}

export const referencesOf = (
  value: unknown,
  into: Set<string> = new Set<string>(),
): Set<string> => {
  if (Array.isArray(value)) {
    value.forEach((item) => referencesOf(item, into));

    return into;
  }

  if (!isRecord(value)) {
    return into;
  }

  for (const [key, item] of Object.entries(value)) {
    if (['values', 'inputs', 'expect', 'pathParameters'].includes(key))
      continue;
    if ((key.endsWith('Ref') || key === 'ref') && typeof item === 'string') {
      into.add(item);
    } else if (
      (key.endsWith('Refs') || key === 'basedOn') &&
      Array.isArray(item)
    ) {
      item
        .filter((ref): ref is string => typeof ref === 'string')
        .forEach((ref) => into.add(ref));
    } else {
      referencesOf(item, into);
    }
  }

  return into;
};

const indexObjects = (model: DomainModelDocument): Map<string, ScopeObject> =>
  new Map(
    [...model.entities, ...model.rules, ...model.relationships].map((item) => [
      item.id,
      item,
    ]),
  );

export const selectScope = (
  model: DomainModelDocument,
  scopeRefs: readonly string[],
): DomainModelDocument => {
  const objects = indexObjects(model);
  const contexts = new Set<string>();
  const members = new Set<string>();

  const include = (ref: string): void => {
    const item = objects.get(ref);

    if (item === undefined) {
      return;
    }

    members.add(ref);

    const contextId = ownerContextOf(item);
    if (contextId !== undefined) contexts.add(contextId);
  };

  if (scopeRefs.length === 0 || new Set(scopeRefs).size !== scopeRefs.length) {
    throw new ScopeSelectionError(
      'scopeRefs must contain distinct independent Context IDs',
    );
  }

  for (const ref of scopeRefs) {
    const context = model.entities.find((entity) => entity.id === ref);

    if (!isContextEntity(context)) {
      throw new ScopeSelectionError(
        `scope '${ref}' must be an independent Context, not a fulfillment slice`,
      );
    }

    include(ref);
  }

  let previous: string | null = null;
  let relations: DomainModelDocument['relationships'] = [];

  for (;;) {
    const snapshot = `${[...members].sort().join(',')}|${[...contexts].sort().join(',')}`;

    if (snapshot === previous) {
      break;
    }

    previous = snapshot;

    for (const [ref, item] of objects) {
      const ownerContext = ownerContextOf(item);
      if (ownerContext !== undefined && contexts.has(ownerContext)) {
        include(ref);
      }
    }

    for (const ref of [...members]) {
      const item = objects.get(ref);

      if (item !== undefined) {
        referencesOf(item).forEach(include);
      }
    }

    relations = [];

    for (const relation of model.relationships) {
      const source = model.entities.find(
        (entity) => entity.id === relation.sourceRef,
      );
      const outgoing =
        members.has(relation.sourceRef) &&
        !(
          source !== undefined &&
          entitySignature(source) === 'participant.party'
        );
      const player =
        relation.kind === 'plays_role' && members.has(relation.targetRef);

      if (
        outgoing ||
        player ||
        (members.has(relation.sourceRef) && members.has(relation.targetRef))
      ) {
        relations.push(relation);
        include(relation.id);
        referencesOf(relation).forEach(include);
      }
    }
  }

  const eligible = new Set<string>();
  const inScope = (ref?: string) => ref === undefined || members.has(ref);
  for (const story of model.stories) {
    if (
      inScope(story.contextRef) &&
      inScope(story.rootEntityRef) &&
      inScope(story.forkedFrom?.triggerRuleRef) &&
      Object.values(story.inputs).every(inScope) &&
      story.fixtures?.every(({ workObjectRef }) => inScope(workObjectRef)) !==
        false &&
      story.cast?.every(({ roleRef }) => inScope(roleRef)) !== false &&
      story.scenes.every(({ steps }) =>
        steps.every((step) => {
          if (step.kind === 'narrative') return true;
          if (step.kind === 'reference')
            return (
              step.overrides?.cast?.every(({ roleRef }) => inScope(roleRef)) !==
              false
            );
          return (
            inScope(step.objectRef) &&
            inScope(step.actorRef) &&
            inScope(step.contextRef) &&
            inScope(step.rootEntityRef) &&
            (!('targetActorRef' in step) || inScope(step.targetActorRef)) &&
            step.deniedActorRefs?.every(inScope) !== false
          );
        }),
      )
    )
      eligible.add(story.id);
  }
  const retained = (id: string) => eligible.has(id);
  const retainedTarget = (ref: string) =>
    !ref.includes('#') || retained(ref.split('#')[0]!);
  let count: number;
  do {
    count = eligible.size;
    for (const story of model.stories) {
      if (!retained(story.id)) continue;
      const composition = story.composition;
      if (
        (story.forkedFrom && !retained(story.forkedFrom.storyId)) ||
        story.prerequisites?.some(({ storyId }) => !retained(storyId)) ||
        story.scenes.some(({ steps }) =>
          steps.some(
            (step) => step.kind === 'reference' && !retained(step.storyRef),
          ),
        ) ||
        (composition &&
          (!retained(composition.rootStoryRef) ||
            composition.prerequisites?.some((id) => !retained(id)) ||
            composition.prerequisiteBindings?.some(
              ({ providerStoryId, targetRef }) =>
                (providerStoryId && !retained(providerStoryId)) ||
                !retainedTarget(targetRef),
            ) ||
            composition.roleBindings?.some(
              ({ providerStoryId, slotStepRef }) =>
                !retained(providerStoryId) || !retainedTarget(slotStepRef),
            )))
      )
        eligible.delete(story.id);
    }
  } while (count !== eligible.size);
  return {
    stories: model.stories.filter((story) => retained(story.id)),
    manifest: { ...model.manifest, entryContextRefs: [...scopeRefs] },
    entities: model.entities.filter((entity) => members.has(entity.id)),
    relationships: relations,
    rules: model.rules.filter((rule) => members.has(rule.id)),
  };
};
