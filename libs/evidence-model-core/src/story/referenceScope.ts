import {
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
type Leaf = Pick<Story, 'title' | 'cast' | 'rootEntityRef'> & {
  scenes: { steps: StoryContent[] }[];
};
interface Call {
  reference: Pick<Reference, 'id'>;
  leaf: Leaf;
}
interface Endpoint {
  ref: string;
  type?: string;
}
// null denotes an ambiguous short name, not an unavailable output.
export type Scope = Map<string, Endpoint | null>;

export function bind(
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
export function indexOperations(
  calls: Call[],
  start: number,
  alias: string,
): Scope {
  const operations: Scope = new Map();
  for (let i = start; i < calls.length; i++) {
    const { reference, leaf } = calls[i]!;
    const path = reference.id.slice(alias.length + 1);
    for (const step of leaf.scenes[0]!.steps) {
      if (step.kind !== 'operation')
        throw new Error(`Unsplit story '${reference.id}'`);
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

export function applyOverrides<T extends Call>(
  calls: T[],
  start: number,
  alias: string,
  operations: Scope,
  overrides: Overrides,
  invalid: (message: string) => StorySourceProjectionError,
  instance: (call: T) => Leaf,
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
