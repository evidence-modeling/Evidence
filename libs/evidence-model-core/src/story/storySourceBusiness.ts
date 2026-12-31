import type {
  BusinessStory,
  DomainJourneyAST,
  DomainStoryAST,
  JourneyRoleBinding,
  DomainModelDocument,
} from '@evidence/schema';

import { projectInputs } from './storySourceQueries.js';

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

type Scene = BusinessStory['scenes'][number];

function assemblyPresentation(
  journey: Pick<DomainJourneyAST, 'rootStoryId' | 'prerequisites'>,
  document: DomainModelDocument,
): Presentation {
  const inputs: BusinessStory['inputs'] = {};
  const scenes: Scene[] = [];
  const link = (
    kind: 'domain' | 'fulfillment',
    id: string,
    storyRef: string,
  ) => {
    const stories =
      kind === 'domain' ? document.domainStories : document.stories;
    const story =
      stories?.find((s) => s.id === storyRef) ??
      document.readStories.find((s) => s.id === storyRef);
    const bindings: Record<string, string> = {};
    for (const [name, type] of Object.entries(projectInputs(story?.inputs))) {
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

/** Execution plans are built from the owning story. Only the owner can be edited. */
export function storyCompositions(
  document: DomainModelDocument,
): DomainJourneyAST[] {
  if (!document.businessStories?.some((story) => story.assembly)) return [];
  const names = collidingInputNames(document.stories);
  const plans: DomainJourneyAST[] = [];
  for (const story of document.businessStories) {
    if (!story.assembly) continue;
    const { rootStoryRef, prerequisiteBindings, roleBindings, ...other } =
      story.assembly;
    plans.push({
      type: 'journey',
      id: story.id,
      title: story.title,
      ...(story.description !== undefined && {
        description: story.description,
      }),
      ...(story.tags && { tags: story.tags }),
      rootStoryId: rootStoryRef,
      ...other,
      prerequisiteBindings: prerequisiteBindings ?? [],
      roleBindings: mapRoleInputs(
        roleBindings ?? [],
        rootStoryRef,
        names,
        'compile',
      ),
    });
  }
  // Rename previews also project Immer drafts, which structuredClone rejects.
  return JSON.parse(JSON.stringify(plans)) as DomainJourneyAST[];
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
      roleBindings: mapRoleInputs(
        roleBindings,
        rootStoryId,
        inputNames,
        'project',
      ),
      prerequisiteBindings,
    },
  };
}

export function isGeneratedStoryComposition(
  document: DomainModelDocument,
  business: BusinessStory,
): boolean {
  const binding = business.assembly;
  return (
    !!binding &&
    samePresentation(
      business,
      assemblyPresentation(
        {
          rootStoryId: binding.rootStoryRef,
          prerequisites: binding.prerequisites,
        },
        document,
      ),
    )
  );
}

function ownerOf(
  document: DomainModelDocument,
  plan: DomainJourneyAST,
  previous?: BusinessStory,
): BusinessStory {
  const presentation =
    previous && !isGeneratedStoryComposition(document, previous)
      ? {
          inputs: previous.inputs,
          scenes: previous.scenes,
          provenance: previous.provenance,
        }
      : {
          provenance: 'simulation' as const,
          ...assemblyPresentation(plan, document),
        };
  const owner = projectAssembly(
    plan,
    presentation,
    collidingInputNames(document.stories),
  );
  for (const key of ['description', 'tags'] as const)
    if (owner[key] === undefined) delete owner[key];
  for (const key of [
    'status',
    'prerequisites',
    'roleBindings',
    'prerequisiteBindings',
  ] as const)
    if (owner.assembly![key] === undefined) delete owner.assembly![key];
  return owner;
}

export function upsertStoryComposition(
  document: DomainModelDocument,
  plan: DomainJourneyAST,
) {
  const stories = (document.businessStories ??= []);
  const i = stories.findIndex((story) => story.id === plan.id);
  const next = ownerOf(document, plan, stories[i]);
  if (i < 0) stories.push(next);
  else stories[i] = next;
}

export function replaceStoryCompositions(
  document: DomainModelDocument,
  plans: readonly DomainJourneyAST[],
) {
  const pending = new Map(plans.map((plan) => [plan.id, plan]));
  if (pending.size !== plans.length)
    throw new Error('Duplicate story composition ID');
  const stories: BusinessStory[] = [];
  for (const previous of document.businessStories ?? []) {
    const plan = pending.get(previous.id);
    if (plan) {
      pending.delete(previous.id);
      stories.push(ownerOf(document, plan, previous));
    } else if (!previous.assembly) stories.push(previous);
  }
  for (const plan of pending.values()) stories.push(ownerOf(document, plan));
  if (stories.length) document.businessStories = stories;
  else delete document.businessStories;
}
