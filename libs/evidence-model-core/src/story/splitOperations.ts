import {
  expectedStoryRejectionStatus,
  isStoryNavigationRead,
  slugifyIdentifier,
  tryResolveOperationSemantics,
  type ContextEntityAST,
  type EntityAST,
  type OperationStep,
  type RelationshipAST,
  type Story,
  type StoryContent,
} from '@evidence/schema';
import {
  indexDomainHierarchies,
  rootedAggregateRefs,
  type DomainHierarchy,
  type RootedParticipant,
} from '../queries/domainHierarchy.js';
import { isStoryWorkObject } from '../queries/storyWorkObject.js';
import { signingContextsOf } from '../validation/validateRelationship.js';
import { StorySourceProjectionError } from './storySourceProjectionError.js';

interface Owner {
  contextRef: string;
  rootEntityRef?: string;
}

type ResolveOwner = (story: Story, step: OperationStep) => Owner;

function operationOwners(
  stories: readonly Story[],
  entities: readonly EntityAST[],
  relationships: readonly RelationshipAST[],
  modelNodes?: ReadonlyMap<string, EntityAST>,
) {
  const nodes = modelNodes ?? new Map(entities.map((node) => [node.id, node]));
  const aggregates = new Map<string, ReadonlyMap<string, RootedParticipant>>();
  let hierarchy: ((context: ContextEntityAST) => DomainHierarchy) | undefined;
  return (story: Story, step: OperationStep): Owner => {
    const node = nodes.get(step.objectRef);
    const location = `${story.id}#${step.id}: '${step.objectRef}'`;
    const invalid = (message: string) =>
      StorySourceProjectionError.atStep(
        message,
        stories,
        story,
        step,
        'objectRef',
      );
    if (!node && modelNodes)
      throw invalid(
        `${story.id}#${step.id}: unknown target '${step.objectRef}'`,
      );
    if (node && node.category !== 'participant' && !isStoryWorkObject(node))
      throw invalid(`${location} is not an operation target`);
    if (node && !tryResolveOperationSemantics(node, step.operation))
      throw StorySourceProjectionError.atStep(
        `${story.id}#${step.id}: Cannot ${step.operation.action} a ${node.category} node`,
        stories,
        story,
        step,
        'operation',
      );
    const contextRef = step.contextRef ?? story.contextRef ?? node?.contextRef;
    if (!contextRef) throw invalid(`${location} has no context`);
    if (node && contextRef !== node.contextRef) {
      // A pre-contract channel can follow its signing link to the contract.
      const signedContract =
        node.category === 'evidence' &&
        node.kind === 'contract' &&
        step.operation.action === 'read' &&
        (('targetRef' in step && step.targetRef) ||
          ('parentRef' in step && step.parentRef)) &&
        relationships.some(
          (edge) =>
            edge.targetRef === node.id &&
            signingContextsOf(edge, (id) => nodes.get(id))?.channelId ===
              contextRef,
        );
      if (!signedContract)
        throw invalid(`${location} does not belong to context '${contextRef}'`);
    }
    const root =
      step.rootEntityRef ??
      (story.contextRef &&
      step.contextRef &&
      step.contextRef !== story.contextRef
        ? undefined
        : story.rootEntityRef);
    if (!node)
      return root ? { contextRef, rootEntityRef: root } : { contextRef };
    if (node.category !== 'participant') {
      if (root)
        throw invalid(`${location} cannot belong to aggregate '${root}'`);
      return { contextRef };
    }
    const context = nodes.get(contextRef);
    // Standalone source designs can declare a root without the graph present.
    if (!context) return { contextRef, rootEntityRef: root ?? node.id };
    if (context.category !== 'context' || context.kind !== 'domain')
      throw invalid(`${location} requires a domain context`);
    let members = aggregates.get(contextRef);
    if (!members) {
      hierarchy ??= indexDomainHierarchies({ entities, relationships });
      members = rootedAggregateRefs(hierarchy(context));
      aggregates.set(contextRef, members);
    }
    const inferred = members.get(node.id)?.rootRef;
    if (!inferred || (root && root !== inferred))
      throw invalid(
        `${location} has no unique path to ${root ? `aggregate '${root}'` : 'a domain root'}`,
      );
    return { contextRef, rootEntityRef: inferred };
  };
}

function leafOwner(story: Story, ownerOf: ResolveOwner) {
  if (story.composition || story.scenes.length !== 1) return;
  let common: Owner | undefined;
  for (const step of story.scenes[0]!.steps) {
    if (step.kind !== 'operation') return;
    // The execution schema takes an entitlement only through an input slot.
    if (
      'entitlementRef' in step &&
      step.entitlementRef &&
      !step.entitlementRef.startsWith('input.')
    )
      return;
    const owner = ownerOf(story, step);
    if (
      common &&
      (common.contextRef !== owner.contextRef ||
        common.rootEntityRef !== owner.rootEntityRef)
    )
      return;
    common = owner;
  }
  return common;
}

function emitsInstance(step: OperationStep) {
  const { operation } = step;
  return (
    operation.action !== 'delete' &&
    !(operation.action === 'read' && operation.cardinality === 'many') &&
    expectedStoryRejectionStatus(step) === undefined
  );
}

/** Resolve the type before flattening. A nested step name must be unique or qualified by its call path. */
function outputType(
  catalog: ReadonlyMap<string, Story>,
  story: Story,
  name: string,
) {
  const visiting = new Set<string>();
  let type: string | undefined;
  function visit(current: Story, prefix: string) {
    if (visiting.has(current.id))
      throw new Error(`Cyclic story reference: ${current.id}`);
    visiting.add(current.id);
    for (const scene of current.scenes) {
      for (const step of scene.steps) {
        if (step.kind === 'reference') {
          visit(catalog.get(step.storyRef)!, `${prefix}${step.id}.`);
        } else if (
          step.kind === 'operation' &&
          emitsInstance(step) &&
          (name === step.id || name === prefix + step.id)
        ) {
          if (type)
            throw new Error(`Ambiguous story output: ${story.id}#${name}`);
          type = step.objectRef;
        }
      }
    }
    visiting.delete(current.id);
  }
  visit(story, '');
  return type;
}

interface Instance {
  type: string;
  parent?: Instance;
  deleted?: true;
}

interface Binding {
  binding: string;
  instance: Instance;
}

function splitStory(
  story: Story,
  stories: readonly Story[],
  catalog: ReadonlyMap<string, Story>,
  ownerOf: ResolveOwner,
  generated: Story[],
  ids: Set<string>,
): Story {
  const owner = leafOwner(story, ownerOf);
  if (owner) {
    if (
      story.contextRef === owner.contextRef &&
      story.rootEntityRef === owner.rootEntityRef
    )
      return story;
    const { rootEntityRef: _root, ...source } = story;
    return { ...source, ...owner };
  }
  if (
    !story.scenes.some((scene) =>
      scene.steps.some((step) => step.kind === 'operation'),
    )
  )
    return story;
  if (
    story.forkedFrom ||
    story.prerequisites?.length ||
    story.fixtures?.length ||
    story.storytelling
  )
    throw new Error(
      `${story.id}: lineage, fixtures and step annotations require a single operation group`,
    );

  const instances = new Map<string, Instance>();
  const calls = new Map<string, Story>();
  for (const [key, type] of Object.entries(story.inputs))
    instances.set(`input.${key}`, { type });

  function resolve(
    ref: string,
    step: StoryContent,
    field: string,
    key?: string | number,
  ) {
    const local =
      ref.startsWith(`${story.id}#`) && !calls.has(story.id)
        ? ref.slice(story.id.length + 1)
        : ref;
    const binding =
      local.includes('#') || local.startsWith('input.')
        ? local
        : `${local}#${local}`;
    let instance = instances.get(binding);
    if (!instance && binding.includes('#')) {
      const [alias, name] = binding.split('#');
      const target = calls.get(alias!);
      const type = target && outputType(catalog, target, name!);
      if (type) instances.set(binding, (instance = { type }));
    }
    function invalid(reason: string) {
      const path: (string | number)[] = [field];
      if (key !== undefined) path.push(key);
      if (field === 'pathParameters') path.push('stepRef');
      return StorySourceProjectionError.atStep(
        `${story.id}#${step.id}: '${ref}' ${reason}`,
        stories,
        story,
        step,
        ...path,
      );
    }
    if (!instance)
      throw invalid(
        'must reference an input or an earlier single-instance output',
      );
    for (
      let current: Instance | undefined = instance;
      current;
      current = current.parent
    ) {
      if (current.deleted) throw invalid('refers to a deleted instance');
    }
    return { binding, instance };
  }

  function split(
    step: StoryContent,
    scene: Story['scenes'][number],
  ): StoryContent {
    if (step.kind === 'narrative') return step;
    if (step.kind === 'reference') {
      const bindings = Object.fromEntries(
        Object.entries(step.bindings).map(([name, ref]) => [
          name,
          resolve(ref, step, 'bindings', name).binding,
        ]),
      );
      calls.set(step.id, catalog.get(step.storyRef)!);
      return { ...step, bindings };
    }

    const owner = ownerOf(story, step);
    const inputs: Story['inputs'] = {};
    const bindings: Record<string, string> = {};
    const bind = ({ binding, instance }: Binding) => {
      const base = binding.includes('#')
        ? binding.split('#')[1]!
        : binding.slice(6);
      let key = base;
      for (
        let n = 2;
        Object.hasOwn(bindings, key) && bindings[key] !== binding;
        n++
      )
        key = `${base}-${n}`;
      bindings[key] = binding;
      inputs[key] = instance.type;
      return `input.${key}`;
    };
    const transfer = (ref: string, field: string, key?: string | number) =>
      bind(resolve(ref, step, field, key));
    const operation = { ...step };
    let output: Instance = { type: step.objectRef };
    if ('targetRef' in operation && operation.targetRef) {
      const target = resolve(operation.targetRef, step, 'targetRef');
      if (
        !isStoryNavigationRead({
          ...operation,
          operation: operation.operation.action,
        })
      ) {
        if (target.instance.type !== step.objectRef)
          throw StorySourceProjectionError.atStep(
            `${story.id}#${step.id}: '${operation.targetRef}' has type ${target.instance.type}; expected ${step.objectRef}`,
            stories,
            story,
            step,
            'targetRef',
          );
        output = target.instance;
      }
      operation.targetRef = bind(target);
    }
    if ('parentRef' in operation && operation.parentRef) {
      const parent = resolve(operation.parentRef, step, 'parentRef');
      if (operation.operation.action === 'create')
        output.parent = parent.instance;
      operation.parentRef = bind(parent);
    }
    if ('entitlementRef' in operation && operation.entitlementRef)
      operation.entitlementRef = transfer(
        operation.entitlementRef,
        'entitlementRef',
      );
    if ('uses' in operation && operation.uses)
      operation.uses = Object.fromEntries(
        Object.entries(operation.uses).map(([key, ref]) => [
          key,
          transfer(ref, 'uses', key),
        ]),
      );
    if ('basedOn' in operation && operation.basedOn)
      operation.basedOn = operation.basedOn.map((ref, index) =>
        transfer(ref, 'basedOn', index),
      );
    if ('pathParameters' in operation && operation.pathParameters)
      operation.pathParameters = Object.fromEntries(
        Object.entries(operation.pathParameters).map(([key, value]) => [
          key,
          { ...value, stepRef: transfer(value.stepRef, 'pathParameters', key) },
        ]),
      );

    if (emitsInstance(step)) instances.set(`${step.id}#${step.id}`, output);
    else if (
      step.operation.action === 'delete' &&
      expectedStoryRejectionStatus(step) === undefined
    )
      output.deleted = true;

    const base = `${story.id}.inline-${slugifyIdentifier(step.id)}`;
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    generated.push({
      type: 'story',
      id,
      title: step.activity,
      inputs,
      ...owner,
      ...(story.origin && { origin: story.origin }),
      ...(!owner.rootEntityRef && {
        ...(story.kind && { kind: story.kind }),
        ...(story.cast && { cast: story.cast }),
        ...(story.notes && { notes: story.notes }),
        ...(story.assumptionRefs && { assumptionRefs: story.assumptionRefs }),
      }),
      scenes: [{ ...scene, steps: [operation] }],
    });
    return { kind: 'reference', id: step.id, storyRef: id, bindings };
  }

  const {
    id,
    title,
    type,
    inputs,
    description,
    tags,
    composition,
    provenance,
  } = story;
  return {
    id,
    title,
    type,
    inputs,
    ...(description !== undefined && { description }),
    ...(tags && { tags }),
    ...(composition && { composition }),
    ...(provenance && { provenance }),
    scenes: story.scenes.map((scene) => ({
      ...scene,
      steps: scene.steps.map((step) => split(step, scene)),
    })),
  };
}

/** Keep standalone operations in place; expose each inline operation as an ordered, typed call. */
export function splitOperations(
  stories: readonly Story[],
  entities: readonly EntityAST[],
  relationships: readonly RelationshipAST[],
  modelNodes?: ReadonlyMap<string, EntityAST>,
): Story[] {
  const catalog = new Map(stories.map((story) => [story.id, story]));
  const ids = new Set(catalog.keys());
  // A dangling call must not become valid by accidentally naming a generated leaf.
  for (const story of stories) {
    for (const scene of story.scenes) {
      for (const step of scene.steps) {
        if (step.kind === 'reference' && !catalog.has(step.storyRef))
          throw StorySourceProjectionError.atStep(
            `${story.id}#${step.id}: Unknown story: ${step.storyRef}`,
            stories,
            story,
            step,
            'storyRef',
          );
      }
    }
  }
  const ownerOf = operationOwners(stories, entities, relationships, modelNodes);
  const generated: Story[] = [];
  const result = stories.map((story) =>
    splitStory(story, stories, catalog, ownerOf, generated, ids),
  );
  result.push(...generated);
  return result;
}
