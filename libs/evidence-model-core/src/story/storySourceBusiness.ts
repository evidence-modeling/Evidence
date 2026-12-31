import {
  equalJsonData,
  type BusinessStory,
  type DomainJourneyAST,
  type JourneyRoleBinding,
  type DomainModelDocument,
  type Story,
} from '@evidence/schema';
import { storyExecutionIndex } from './storySources.js';

type InputSlotNames = ReadonlyMap<string, ReadonlyMap<string, string>>;

function collidingInputNames(document: DomainModelDocument): InputSlotNames {
  const byStory = new Map<string, Map<string, string>>();
  if (!document.stories.some((s) => Object.keys(s.inputs).length))
    return byStory;
  for (const story of storyExecutionIndex(document).issueStories) {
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

/** A generated presentation consists of one direct call per prerequisite and root.
 * Build it from the targets' original input names, not their expanded instances. */
function presentation(
  document: DomainModelDocument,
  root: string,
  prerequisites: readonly string[] = [],
): Pick<Story, 'inputs' | 'scenes'> {
  const inputs: Story['inputs'] = {};
  const scenes: Story['scenes'] = [];
  function link(id: string, storyRef: string) {
    const target = document.stories.find((s) => s.id === storyRef);
    const bindings: Record<string, string> = {};
    for (const [name, type] of Object.entries(target?.inputs ?? {})) {
      const key = `${id}.${name}`;
      inputs[key] = type;
      bindings[name] = `input.${key}`;
    }
    scenes.push({
      id,
      title: target?.title ?? storyRef,
      steps: [{ kind: 'reference', id, storyRef, bindings }],
    });
  }
  for (const [index, id] of prerequisites.entries())
    link(`prerequisite-${index + 1}`, id);
  link('root', root);
  return { inputs, scenes };
}

export function isGeneratedStoryComposition(
  document: DomainModelDocument,
  business: BusinessStory,
): boolean {
  const source = document.stories.find((s) => s.id === business.id);
  return !!source && generatedPresentation(document, source);
}

function generatedPresentation(document: DomainModelDocument, source: Story) {
  if (!source.composition || source.provenance === 'record') return false;
  const { rootStoryRef, prerequisites } = source.composition;
  const expected = presentation(document, rootStoryRef, prerequisites);
  return (
    equalJsonData(source.inputs, expected.inputs) &&
    equalJsonData(source.scenes, expected.scenes)
  );
}

/** Execution plans are built from the owning story. Only the owner can be edited. */
export function storyCompositions(
  document: DomainModelDocument,
): DomainJourneyAST[] {
  const plans: DomainJourneyAST[] = [];
  let names: InputSlotNames | undefined;
  for (const story of document.stories) {
    if (!story.composition) continue;
    const { rootStoryRef, prerequisiteBindings, roleBindings, ...other } =
      story.composition;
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
      roleBindings: roleBindings?.length
        ? mapRoleInputs(
            roleBindings,
            rootStoryRef,
            (names ??= collidingInputNames(document)),
            'compile',
          )
        : [],
    });
  }
  // Rename previews also project Immer drafts, which structuredClone rejects.
  return plans.length
    ? (JSON.parse(JSON.stringify(plans)) as DomainJourneyAST[])
    : plans;
}

function ownerOf(
  document: DomainModelDocument,
  plan: DomainJourneyAST,
  previous?: Story,
): Story {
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
  } = plan;
  const source =
    previous && !generatedPresentation(document, previous)
      ? previous
      : {
          provenance: 'simulation' as const,
          ...presentation(document, rootStoryId, prerequisites),
        };
  const owner: Story = {
    ...source,
    type: 'story',
    id,
    title,
    tags,
    description,
    composition: {
      rootStoryRef: rootStoryId,
      ...(prerequisites && { prerequisites }),
      ...(status && { status }),
      roleBindings: roleBindings.length
        ? mapRoleInputs(
            roleBindings,
            rootStoryId,
            collidingInputNames(document),
            'project',
          )
        : [],
      prerequisiteBindings,
    },
  };
  if (description === undefined) delete owner.description;
  if (tags === undefined) delete owner.tags;
  return owner;
}

export function upsertStoryComposition(
  document: DomainModelDocument,
  plan: DomainJourneyAST,
) {
  const stories = document.stories;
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
  const stories: Story[] = [];
  for (const previous of document.stories) {
    const plan = pending.get(previous.id);
    if (plan) {
      pending.delete(previous.id);
      stories.push(ownerOf(document, plan, previous));
    } else if (!previous.composition) stories.push(previous);
  }
  for (const plan of pending.values()) stories.push(ownerOf(document, plan));
  document.stories = stories;
}
