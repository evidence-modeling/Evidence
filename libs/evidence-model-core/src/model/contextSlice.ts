import {
  isContractEntity,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  type DomainModelDocument,
} from '@evidence/schema';

/** Keep whole authored scenes, including callers and their referenced stories. */
function storiesInContext(
  stories: DomainModelDocument['stories'],
  ids: ReadonlySet<string>,
) {
  const selected = new Set<string>();
  const callers = new Map<string, string[]>();
  const dependencies = new Map<string, string[]>();
  for (const story of stories) {
    const { id, contextRef, rootEntityRef, composition } = story;
    function link(provider: string) {
      if (!callers.has(provider)) callers.set(provider, []);
      callers.get(provider)!.push(id);
      if (!dependencies.has(id)) dependencies.set(id, []);
      dependencies.get(id)!.push(provider);
    }
    if (
      (contextRef && ids.has(contextRef)) ||
      (rootEntityRef && ids.has(rootEntityRef)) ||
      Object.values(story.inputs).some((ref) => ids.has(ref)) ||
      story.fixtures?.some((fixture) => ids.has(fixture.workObjectRef)) ||
      story.cast?.some((member) => ids.has(member.roleRef))
    )
      selected.add(id);
    if (story.forkedFrom) link(story.forkedFrom.storyId);
    for (const dependency of story.prerequisites ?? [])
      link(dependency.storyId);
    if (composition) {
      link(composition.rootStoryRef);
      for (const provider of composition.prerequisites ?? []) link(provider);
      for (const binding of composition.prerequisiteBindings ?? [])
        if (binding.providerStoryId) link(binding.providerStoryId);
      for (const binding of composition.roleBindings ?? [])
        link(binding.providerStoryId);
    }
    for (const scene of story.scenes)
      for (const step of scene.steps) {
        if (step.kind === 'reference') link(step.storyRef);
        else if (
          step.kind === 'operation' &&
          (ids.has(step.actorRef) ||
            ids.has(step.objectRef) ||
            (step.contextRef && ids.has(step.contextRef)) ||
            (step.rootEntityRef && ids.has(step.rootEntityRef)) ||
            ('targetActorRef' in step &&
              step.targetActorRef &&
              ids.has(step.targetActorRef)))
        )
          selected.add(id);
      }
  }
  for (const id of selected)
    for (const caller of callers.get(id) ?? []) selected.add(caller);
  for (const id of selected)
    for (const dependency of dependencies.get(id) ?? [])
      selected.add(dependency);
  return stories.filter(({ id }) => selected.has(id));
}

export function sliceDocumentByContext(
  document: DomainModelDocument,
  {
    contextRef,
    includeRules = true,
    includeStories = true,
  }: {
    contextRef?: string;
    includeRules?: boolean;
    includeStories?: boolean;
  } = {},
): DomainModelDocument {
  if (!contextRef)
    return includeRules && includeStories
      ? document
      : {
          ...document,
          rules: includeRules ? document.rules : [],
          stories: includeStories ? document.stories : [],
        };
  const entities = document.entities.filter(
    (entity) =>
      entity.id === contextRef ||
      ('contextRef' in entity && entity.contextRef === contextRef),
  );
  const ids = new Set(entities.map(({ id }) => id));
  return {
    ...document,
    entities,
    relationships: document.relationships.filter(
      ({ sourceRef, targetRef }) => ids.has(sourceRef) && ids.has(targetRef),
    ),
    rules: includeRules
      ? document.rules.filter((rule) => rule.contextRef === contextRef)
      : [],
    stories: includeStories ? storiesInContext(document.stories, ids) : [],
  };
}

export function summarizeDomainModel(document: DomainModelDocument) {
  let contracts = 0;
  let fulfillments = 0;
  for (const entity of document.entities) {
    if (isContractEntity(entity)) contracts++;
    else if (isFulfillmentRequest(entity) || isFulfillmentConfirmation(entity))
      fulfillments++;
  }
  return {
    entities: document.entities.length,
    rules: document.rules.length,
    contracts,
    fulfillments,
  };
}
