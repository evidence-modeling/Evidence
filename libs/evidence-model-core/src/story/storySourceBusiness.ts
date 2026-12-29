import type {
  BusinessStory,
  DomainJourneyAST,
  DomainStoryAST,
  JourneyRoleBinding,
  StorySet,
} from '@evidence/schema';

interface SystemStories {
  domain: ReadonlyMap<string, StorySet['domainStories'][number]>;
  fulfillment: ReadonlyMap<string, StorySet['fulfillmentStories'][number]>;
}

type Presentation = Pick<BusinessStory, 'inputs' | 'scenes'>;
type InputSlotNames = ReadonlyMap<string, ReadonlyMap<string, string>>;

function collidingInputNames(
  stories: readonly DomainStoryAST[],
): InputSlotNames {
  const byStory = new Map<string, Map<string, string>>();
  for (const story of stories) {
    for (const { id, sourceId } of story.inputs ?? []) {
      if (sourceId === undefined) continue;
      const names = byStory.get(story.id);
      if (names) names.set(sourceId, id);
      else byStory.set(story.id, new Map([[sourceId, id]]));
    }
  }
  return byStory;
}

function mapRoleInputs(
  bindings: JourneyRoleBinding[],
  rootStoryId: string,
  byStory: InputSlotNames,
  direction: 'compile' | 'project',
): JourneyRoleBinding[] {
  if (!byStory.size) return bindings;
  return bindings.map((binding) => {
    const keys = byStory.get(binding.providerStoryId);
    const separator = binding.slotStepRef.indexOf('#');
    const caller =
      separator === -1 ? rootStoryId : binding.slotStepRef.slice(0, separator);
    const local = byStory.get(caller);
    if (!keys && !local) return binding;
    const providerNames =
      direction === 'project' && keys
        ? new Map([...keys].map(([name, id]) => [id, name]))
        : keys;
    const localNames =
      direction === 'project' && local
        ? new Map([...local].map(([name, id]) => [id, `input.${name}`]))
        : local;
    return {
      ...binding,
      inputBindings: Object.fromEntries(
        Object.entries(binding.inputBindings ?? {}).map(([key, ref]) => [
          providerNames?.get(key) ?? key,
          direction === 'compile'
            ? ref.startsWith('input.')
              ? (localNames?.get(ref.slice(6)) ?? ref)
              : ref
            : (localNames?.get(ref) ?? ref),
        ]),
      ),
    };
  });
}

export function systemStoryIndex(
  set: Pick<StorySet, 'domainStories' | 'fulfillmentStories'>,
): SystemStories {
  return {
    domain: new Map(set.domainStories.map((story) => [story.id, story])),
    fulfillment: new Map(
      set.fulfillmentStories.map((story) => [story.id, story]),
    ),
  };
}

type Scene = BusinessStory['scenes'][number];

function assemblyPresentation(
  journey: DomainJourneyAST,
  systems: SystemStories,
): Presentation {
  const inputs: BusinessStory['inputs'] = {};
  const scenes: Scene[] = [];
  const link = (
    kind: 'domain' | 'fulfillment',
    id: string,
    storyRef: string,
  ) => {
    const story = systems[kind].get(storyRef);
    const bindings: Record<string, string> = {};
    for (const [name, type] of Object.entries(story?.inputs ?? {})) {
      const key = `${id}.${name}`;
      inputs[key] = type;
      bindings[name] = `input.${key}`;
    }
    scenes.push({
      kind,
      id,
      sectionId: id,
      title: story?.title ?? storyRef,
      storyRef,
      bindings,
    });
  };
  for (const [index, id] of (journey.prerequisites ?? []).entries())
    link('domain', `prerequisite-${index + 1}`, id);
  link('fulfillment', 'root', journey.rootStoryId);
  return { inputs, scenes };
}

function sameBindings(a: Record<string, string>, b: Record<string, string>) {
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(
      ([key, value]) => Object.hasOwn(b, key) && b[key] === value,
    )
  );
}

function samePresentation(business: BusinessStory, derived: Presentation) {
  return (
    business.provenance === 'simulation' &&
    sameBindings(business.inputs, derived.inputs) &&
    business.scenes.length === derived.scenes.length &&
    business.scenes.every((scene, index) => {
      const other = derived.scenes[index]!;
      if (
        scene.id !== other.id ||
        scene.sectionId !== other.sectionId ||
        scene.title !== other.title
      )
        return false;
      return scene.kind === 'narrative'
        ? other.kind === 'narrative' && scene.text === other.text
        : other.kind === scene.kind &&
            scene.storyRef === other.storyRef &&
            sameBindings(scene.bindings, other.bindings);
    })
  );
}

export function compileBusinessStories(
  businessStories: BusinessStory[],
  systems: SystemStories,
  owners: DomainStoryAST[],
) {
  const inputNames = collidingInputNames(owners);
  const presentations: BusinessStory[] = [];
  const journeys: DomainJourneyAST[] = [];
  const derived: { journey: DomainJourneyAST; index: number }[] = [];
  for (const [index, business] of businessStories.entries()) {
    const { assembly, ...presentation } = business;
    if (!assembly) {
      presentations.push(presentation);
      continue;
    }
    const { rootStoryRef, prerequisiteBindings, roleBindings, ...bindings } =
      assembly;
    const sourceDefaults: NonNullable<DomainJourneyAST['sourceDefaults']> = [];
    if (prerequisiteBindings === undefined)
      sourceDefaults.push('prerequisiteBindings');
    if (roleBindings === undefined) sourceDefaults.push('roleBindings');
    const journey: DomainJourneyAST = {
      ...bindings,
      type: 'journey',
      id: business.id,
      title: business.title,
      description: business.description,
      tags: business.tags,
      rootStoryId: rootStoryRef,
      prerequisiteBindings: prerequisiteBindings ?? [],
      roleBindings: mapRoleInputs(
        roleBindings ?? [],
        rootStoryRef,
        inputNames,
        'compile',
      ),
      ...(sourceDefaults.length > 0 && { sourceDefaults }),
    };
    journeys.push(journey);
    if (samePresentation(business, assemblyPresentation(journey, systems))) {
      derived.push({ journey, index });
    } else {
      const {
        tags: _tags,
        description: _description,
        ...scenes
      } = presentation;
      presentations.push(scenes);
    }
  }
  for (const [index, entry] of derived.entries()) {
    if (entry.index !== presentations.length + index)
      entry.journey.sourceOrder = entry.index + 1;
  }
  return { presentations, journeys };
}

function projectAssembly(
  journey: DomainJourneyAST,
  presentation: Presentation & Pick<BusinessStory, 'provenance'>,
  inputNames: InputSlotNames,
): BusinessStory {
  const {
    id,
    title,
    tags,
    description,
    rootStoryId,
    prerequisites,
    roleBindings = [],
    prerequisiteBindings = [],
    status,
    sourceDefaults,
  } = journey;
  return {
    type: 'business_story',
    id,
    title,
    tags,
    description,
    ...presentation,
    assembly: {
      rootStoryRef: rootStoryId,
      prerequisites,
      status,
      roleBindings:
        roleBindings.length || !sourceDefaults?.includes('roleBindings')
          ? mapRoleInputs(roleBindings, rootStoryId, inputNames, 'project')
          : undefined,
      prerequisiteBindings:
        prerequisiteBindings.length ||
        !sourceDefaults?.includes('prerequisiteBindings')
          ? prerequisiteBindings
          : undefined,
    },
  };
}

export function projectBusinessStories(
  presentations: BusinessStory[],
  journeys: DomainJourneyAST[],
  systems: SystemStories,
  owners: DomainStoryAST[],
): BusinessStory[] {
  const inputNames = collidingInputNames(owners);
  const remaining = new Map(journeys.map((journey) => [journey.id, journey]));
  const stories = presentations.map((story) => {
    const journey = remaining.get(story.id);
    if (!journey) return story;
    remaining.delete(story.id);
    const { scenes, inputs, provenance } = story;
    return projectAssembly(journey, { scenes, inputs, provenance }, inputNames);
  });
  for (const journey of remaining.values()) {
    const story = projectAssembly(
      journey,
      { provenance: 'simulation', ...assemblyPresentation(journey, systems) },
      inputNames,
    );
    if (journey.sourceOrder === undefined) stories.push(story);
    else stories.splice(journey.sourceOrder - 1, 0, story);
  }
  return stories;
}
