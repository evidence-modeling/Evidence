import { digestBytes, type Story, type StoryContent } from '@evidence/schema';
import {
  bind,
  indexOperations,
  applyOverrides,
  type Scope,
} from '../story/referenceScope.js';
import { StorySourceProjectionError } from '../story/storySourceProjectionError.js';

type Reference = Extract<StoryContent, { kind: 'reference' }>;
interface Call {
  reference: Reference;
  leaf: Story;
}

function derive(leaf: Story, id: string): Story {
  const copy = structuredClone(leaf);
  copy.id = id;
  // A canonical self-reference must stay local after changing the story id.
  const local = (ref: string) =>
    ref.startsWith(`${leaf.id}#`) ? `${id}${ref.slice(leaf.id.length)}` : ref;
  for (const item of [...(copy.fixtures ?? []), ...copy.scenes[0]!.steps]) {
    if ('targetRef' in item && item.targetRef)
      item.targetRef = local(item.targetRef);
    if ('parentRef' in item && item.parentRef)
      item.parentRef = local(item.parentRef);
    if ('entitlementRef' in item && item.entitlementRef)
      item.entitlementRef = local(item.entitlementRef);
    if ('basedOn' in item && item.basedOn)
      item.basedOn = item.basedOn.map(local);
    if ('dependsOn' in item && item.dependsOn)
      item.dependsOn = item.dependsOn.map(local);
    if ('uses' in item && item.uses) {
      for (const [key, ref] of Object.entries(item.uses))
        item.uses[key] = local(ref);
    }
    if ('pathParameters' in item && item.pathParameters) {
      for (const parameter of Object.values(item.pathParameters))
        parameter.stepRef = local(parameter.stepRef);
    }
  }
  return copy;
}

/** Inline references in caller order, keeping each caller's own scenes and metadata. */
export function flattenReferences(stories: readonly Story[]): Story[] {
  const catalog = new Map<string, Story>();
  const leaves = new Set<string>();
  const instances = new Map<string, Story>();
  for (const story of stories) {
    if (catalog.has(story.id)) throw new Error(`Duplicate story: ${story.id}`);
    catalog.set(story.id, story);
    if (
      !story.composition &&
      story.scenes.length === 1 &&
      story.scenes[0]!.steps.every((step) => step.kind === 'operation')
    ) {
      const ids = new Set<string>();
      for (const { id } of story.scenes[0]!.steps) {
        if (ids.has(id))
          throw new Error(`${story.id}: Duplicate step alias: ${id}`);
        ids.add(id);
      }
      leaves.add(story.id);
    }
  }

  const flattened = stories.map((root): Story => {
    if (leaves.has(root.id)) return root;
    const scenes: Story['scenes'] = [];
    const aliases = new Set<string>();
    const active = new Set<string>();
    const calls: Call[] = [];
    const instance = (call: Call) => {
      if (call.reference.storyRef !== call.leaf.id)
        return instances.get(call.reference.storyRef)!;
      const key = digestBytes(`${root.id}#${call.reference.id}`).slice(0, 16);
      const id = `${call.leaf.id}.instance-${key}`;
      if (catalog.has(id) || instances.has(id))
        throw new Error(`Duplicate story instance: ${id}`);
      const copy = derive(call.leaf, id);
      instances.set(id, copy);
      call.reference.storyRef = id;
      return copy;
    };

    function expand(
      story: Story,
      prefix: string,
      scope: Scope,
      into?: StoryContent[],
    ) {
      if (active.has(story.id))
        throw new Error(
          `Story reference cycle: ${[...active, story.id].join(' -> ')}`,
        );
      active.add(story.id);
      for (const scene of story.scenes) {
        const steps = into ?? [];
        if (!into) scenes.push({ ...scene, steps });
        for (const step of scene.steps) {
          const id = prefix + step.id;
          if (aliases.has(id) || id.startsWith('input.'))
            throw new Error(
              `${root.id}: Duplicate or reserved step alias: ${id}`,
            );
          aliases.add(id);
          if (step.kind === 'narrative') {
            steps.push(prefix ? { ...step, id } : step);
            continue;
          }
          if (step.kind !== 'reference')
            throw new Error(`Unsplit operation '${story.id}#${step.id}'`);
          const target = catalog.get(step.storyRef);
          if (!target)
            throw StorySourceProjectionError.atStep(
              `${root.id}#${id}: Unknown story '${step.storyRef}'`,
              stories,
              story,
              step,
              'storyRef',
            );
          const inputs = bind(step, target, scope, stories, story);
          const start = calls.length;
          const from = steps.length;
          if (leaves.has(target.id)) {
            const bindings = Object.fromEntries(
              Array.from(inputs, ([key, source]) => [
                key.slice(6),
                source!.ref,
              ]),
            );
            const reference: Reference = {
              kind: 'reference',
              id,
              storyRef: target.id,
              bindings,
            };
            steps.push(reference);
            calls.push({ reference, leaf: target });
          } else {
            expand(target, `${id}.`, inputs, steps);
          }
          const operations = indexOperations(calls, start, id);
          if (step.overrides)
            applyOverrides(
              calls,
              start,
              id,
              operations,
              step.overrides,
              (message) =>
                StorySourceProjectionError.atStep(
                  message,
                  stories,
                  story,
                  step,
                  'overrides',
                ),
              instance,
              steps,
              from,
            );
          for (const [name, endpoint] of operations) {
            scope.set(`${step.id}#${name}`, endpoint);
            // Fully qualified calls can also be addressed as outer.inner#step.
            if (endpoint)
              scope.set(endpoint.ref.slice(prefix.length), endpoint);
          }
        }
      }
      active.delete(story.id);
    }

    const inputs: Scope = new Map();
    for (const [name, type] of Object.entries(root.inputs)) {
      const ref = `input.${name}`;
      inputs.set(ref, { ref, type });
    }
    expand(root, '', inputs);
    return { ...root, scenes };
  });
  for (const instance of instances.values()) flattened.push(instance);
  return flattened;
}
