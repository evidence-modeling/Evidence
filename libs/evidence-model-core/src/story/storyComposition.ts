import {
  equalJsonData,
  type CompositionRoleBinding,
  type CompositionPrerequisiteBinding,
  type DomainModelDocument,
  type Story,
} from '@evidence/schema';
import { evidenceStoryIndex } from './operationFacts.js';
import type { EvidenceStory } from './programs/evidence.js';

export interface CompositionPlan {
  id: string;
  title: string;
  rootStoryId: string;
  status?: 'NEEDS_REBIND';
  prerequisites?: string[];
  prerequisiteBindings: CompositionPrerequisiteBinding[];
  roleBindings: CompositionRoleBinding[];
  tags?: string[];
  description?: string;
}

type EvidenceIndex = ReadonlyMap<string, EvidenceStory>;

function mapRoleInputs(
  bindings: CompositionRoleBinding[],
  rootStoryId: string,
  stories: EvidenceIndex,
  direction: 'compile' | 'project',
): CompositionRoleBinding[] {
  return bindings.map((binding) => {
    const provider = stories.get(binding.providerStoryId)?.inputs;
    const separator = binding.slotStepRef.indexOf('#');
    const caller =
      separator === -1 ? rootStoryId : binding.slotStepRef.slice(0, separator);
    const local = stories.get(caller)?.inputs;
    if (!provider?.length && !local?.length) return binding;
    return {
      ...binding,
      inputBindings: Object.fromEntries(
        Object.entries(binding.inputBindings ?? {}).map(([key, ref]) => {
          if (direction === 'compile') {
            const slot = provider?.find((input) => input.sourceId === key);
            const source = ref.startsWith('input.')
              ? local?.find((input) => input.sourceId === ref.slice(6))
              : undefined;
            return [slot?.id ?? key, source?.id ?? ref];
          }
          const slot = provider?.find((input) => input.id === key);
          const source = local?.find((input) => input.id === ref);
          return [
            slot?.sourceId ?? key,
            source?.sourceId ? `input.${source.sourceId}` : ref,
          ];
        }),
      ),
    };
  });
}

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
  business: Pick<Story, 'id'>,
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

export function compositionBindings(
  composition: NonNullable<Story['composition']>,
  stories: EvidenceIndex,
) {
  const { rootStoryRef, prerequisiteBindings, roleBindings, ...other } =
    composition;
  return {
    rootStoryId: rootStoryRef,
    ...other,
    prerequisiteBindings: prerequisiteBindings ?? [],
    roleBindings: roleBindings?.length
      ? mapRoleInputs(roleBindings, rootStoryRef, stories, 'compile')
      : [],
  };
}

export function storyCompositions(
  document: DomainModelDocument,
): CompositionPlan[] {
  const plans: CompositionPlan[] = [];
  let stories: EvidenceIndex | undefined;
  for (const story of document.stories) {
    if (!story.composition) continue;
    plans.push({
      id: story.id,
      title: story.title,
      ...(story.description !== undefined && {
        description: story.description,
      }),
      ...(story.tags && { tags: story.tags }),
      ...compositionBindings(
        story.composition,
        (stories ??= evidenceStoryIndex(document)),
      ),
    });
  }
  return plans.length
    ? (JSON.parse(JSON.stringify(plans)) as CompositionPlan[])
    : plans;
}

function ownerOf(
  document: DomainModelDocument,
  plan: CompositionPlan,
  previous?: Story,
  facts?: EvidenceIndex,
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
            facts ?? evidenceStoryIndex(document),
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
  plan: CompositionPlan,
) {
  const stories = document.stories;
  const i = stories.findIndex((story) => story.id === plan.id);
  const next = ownerOf(document, plan, stories[i]);
  if (i < 0) stories.push(next);
  else stories[i] = next;
}

export function replaceStoryCompositions(
  document: DomainModelDocument,
  plans: readonly CompositionPlan[],
) {
  const pending = new Map(plans.map((plan) => [plan.id, plan]));
  if (pending.size !== plans.length)
    throw new Error('Duplicate story composition ID');
  const stories: Story[] = [];
  const facts = plans.some((plan) => plan.roleBindings?.length)
    ? evidenceStoryIndex(document)
    : undefined;
  for (const previous of document.stories) {
    const plan = pending.get(previous.id);
    if (plan) {
      pending.delete(previous.id);
      stories.push(ownerOf(document, plan, previous, facts));
    } else if (!previous.composition) stories.push(previous);
  }
  for (const plan of pending.values())
    stories.push(ownerOf(document, plan, undefined, facts));
  document.stories = stories;
}
