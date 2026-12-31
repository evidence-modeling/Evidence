import {
  digestBytes,
  expectedStoryRejectionStatus,
  StoryReferenceOverridesSchema,
  type Story,
  type StoryContent,
} from '@evidence/schema';
import {
  shiftStoryTimestamp,
  timeShiftMilliseconds,
} from '../queries/storyLineage.js';
import { StorySourceProjectionError } from './storySourceProjectionError.js';

type Reference = Extract<StoryContent, { kind: 'reference' }>;
type Overrides = NonNullable<Reference['overrides']>;
type Patch = NonNullable<Overrides['steps']>[string];
interface Call {
  reference: Reference;
  leaf: Story;
}
interface Endpoint {
  ref: string;
  type?: string;
}
// null denotes an ambiguous short name, not an unavailable output.
type Scope = Map<string, Endpoint | null>;

function bind(
  reference: Reference,
  target: Story,
  scope: Scope,
  stories: readonly Story[],
  owner: Story,
): Scope {
  const invalid = (name: string, message: string) =>
    StorySourceProjectionError.atStep(
      `${reference.id}: ${message}`,
      stories,
      owner,
      reference,
      'bindings',
      name,
    );
  const inputs: Scope = new Map();
  for (const [name, ref] of Object.entries(reference.bindings)) {
    if (!Object.hasOwn(target.inputs, name))
      throw invalid(name, `Unexpected binding: ${name}`);
    const source = scope.get(ref);
    if (source === null) throw invalid(name, `Ambiguous output '${ref}'`);
    if (!source?.type)
      throw invalid(
        name,
        `'${ref}' must reference an input or an earlier single-instance output`,
      );
    if (source.type !== target.inputs[name])
      throw invalid(
        name,
        `'${ref}' has type ${source.type}; expected ${target.inputs[name]}`,
      );
    inputs.set(`input.${name}`, source);
  }
  for (const name of Object.keys(target.inputs)) {
    if (!inputs.has(`input.${name}`))
      throw invalid(name, `Missing binding: ${name}`);
  }
  return inputs;
}

// A composed call exposes an operation by its path (order.pay) and, only
// when unique, by its local id (pay). Overrides use the same addressing.
function indexOperations(calls: Call[], start: number, alias: string): Scope {
  const operations: Scope = new Map();
  for (let i = start; i < calls.length; i++) {
    const { reference, leaf } = calls[i]!;
    const path = reference.id.slice(alias.length + 1);
    for (const step of leaf.scenes[0]!.steps) {
      if (step.kind !== 'operation')
        throw new Error(`Unsplit story '${leaf.id}'`);
      const { operation } = step;
      const output =
        operation.action !== 'delete' &&
        !(operation.action === 'read' && operation.cardinality === 'many') &&
        expectedStoryRejectionStatus(step) === undefined;
      const endpoint = {
        ref: `${reference.id}#${step.id}`,
        type: output ? step.objectRef : undefined,
      };
      operations.set(step.id, operations.has(step.id) ? null : endpoint);
      if (path) {
        const qualified = `${path}.${step.id}`;
        operations.set(qualified, operations.has(qualified) ? null : endpoint);
      }
    }
  }
  return operations;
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

function applyOverrides(
  calls: Call[],
  start: number,
  alias: string,
  operations: Scope,
  overrides: Overrides,
  invalid: (message: string) => StorySourceProjectionError,
  instance: (call: Call) => Story,
  contents: StoryContent[],
  from: number,
) {
  const parsed = StoryReferenceOverridesSchema.safeParse(overrides);
  if (!parsed.success) throw invalid(parsed.error.message);
  const { narratives, label, cast, steps, timeShift } = parsed.data;
  if (narratives) {
    const pending = new Map(Object.entries(narratives));
    for (let i = from; i < contents.length && pending.size; i++) {
      const line = contents[i]!;
      if (line.kind !== 'narrative') continue;
      const path = line.id.slice(alias.length + 1);
      const text = pending.get(path);
      if (text !== undefined) {
        contents[i] = { ...line, text };
        pending.delete(path);
      }
    }
    if (pending.size)
      throw invalid(
        `Unknown narrative '${alias}.${pending.keys().next().value}'`,
      );
    if (!label && !cast && !steps && !timeShift) return;
  }
  const shift = timeShift ? timeShiftMilliseconds(timeShift) : 0;
  const patches = new Map<string, Patch>();
  for (const [name, patch] of Object.entries(steps ?? {})) {
    const operation = operations.get(name);
    if (operation === null)
      throw invalid(`Ambiguous story instance step '${alias}#${name}'`);
    if (!operation)
      throw invalid(`Unknown story instance step '${alias}#${name}'`);
    if (patches.has(operation.ref))
      throw invalid(`Duplicate override for '${operation.ref}'`);
    patches.set(operation.ref, patch);
  }
  if (start === calls.length)
    throw invalid(`No operations to override in '${alias}'`);
  const roles = new Set<string>();
  for (let i = start; i < calls.length; i++) {
    const call = calls[i]!;
    const leaf = instance(call);
    if (label !== undefined) leaf.title = label;
    const actors = cast && new Set<string>();
    for (const step of leaf.scenes[0]!.steps) {
      if (step.kind !== 'operation') continue;
      if (actors) {
        actors.add(step.actorRef);
        if ('targetActorRef' in step && step.targetActorRef)
          actors.add(step.targetActorRef);
      }
      const ref = `${call.reference.id}#${step.id}`;
      const patch = patches.get(ref);
      if (patch?.text !== undefined) {
        if (step.operation.action === 'create' && !leaf.rootEntityRef)
          Object.assign(step, { narration: patch.text });
        else step.activity = patch.text;
      }
      if (patch?.asOf) step.asOf = patch.asOf;
      else if (shift && step.asOf)
        step.asOf = shiftStoryTimestamp(step.asOf, shift);
      if (patch?.values) {
        if (
          step.operation.action !== 'create' &&
          step.operation.action !== 'update'
        )
          throw invalid(
            `Cannot override values for '${ref}' (${step.operation.action})`,
          );
        const values = 'values' in step ? step.values : undefined;
        Object.assign(step, {
          values: { ...values, ...structuredClone(patch.values) },
        });
        // Changed samples may represent different actors, as in storyLineage.
        if (Object.keys(patch.values).length) delete leaf.cast;
      }
    }
    if (cast && actors) {
      const selected = cast.filter(({ roleRef }) => actors.has(roleRef));
      for (const { roleRef } of selected) roles.add(roleRef);
      if (selected.length) leaf.cast = structuredClone(selected);
      else delete leaf.cast;
    }
  }
  for (const { roleRef } of cast ?? []) {
    if (!roles.has(roleRef))
      throw invalid(`Unused cast role '${roleRef}' in '${alias}'`);
  }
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
