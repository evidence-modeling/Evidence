import type {
  DomainModelDocument,
  EntityAST,
  OperationStep,
  Story,
  StoryContent,
} from '@evidence/schema';
import {
  applyOverrides,
  bind,
  indexOperations,
  type Scope,
} from './referenceScope.js';
import {
  operationOwners,
  leafOwner,
  type Owner,
  type ResolveOwner,
} from './storyOperations.js';
import { StorySourceProjectionError } from './storySourceProjectionError.js';
import { StoryProgramError } from './storyProgramError.js';

export interface OperationCall {
  source: Story;
  reference: { id: string };
  path: string[];
  sectionId: string;
  title: string;
  bindings: Record<string, string>;
  leaf: {
    title: string;
    cast?: Story['cast'];
    rootEntityRef?: string;
    scenes: [{ steps: OperationStep[] }];
  };
  contextRef: string;
  inline: boolean;
  composition?: Story;
  provenance?: Story['provenance'];
}
export interface StoryTimelineEntry {
  id: string;
  sectionId: string;
  title: string;
  storyId: string;
  stepId: string;
  path: readonly string[];
  text?: string;
}

export function operationIndex(model: DomainModelDocument): OperationIndex {
  const stories = new Map<string, Story>();
  const duplicates = new Set<string>();
  for (const story of model.stories) {
    if (stories.has(story.id)) duplicates.add(story.id);
    stories.set(story.id, story);
  }
  const nodes = new Map(model.entities.map((entity) => [entity.id, entity]));
  const ownerOf = operationOwners(
    model.stories,
    model.entities,
    model.relationships,
    nodes,
  );
  const owners = new Map<Story, Owner | undefined>();
  function owner(story: Story) {
    if (!owners.has(story)) owners.set(story, leafOwner(story, ownerOf));
    return owners.get(story);
  }
  function lookup(id: string) {
    if (duplicates.has(id))
      throw new StoryProgramError('ambiguous_story', 'Duplicate story: ' + id);
    const source = stories.get(id);
    if (!source)
      throw new StoryProgramError('story_unavailable', 'Unknown story: ' + id);
    return source;
  }
  return { nodes, ownerOf, owner, lookup, stories, duplicates };
}
export interface OperationIndex {
  stories: ReadonlyMap<string, Story>;
  duplicates: ReadonlySet<string>;
  nodes: ReadonlyMap<string, EntityAST>;
  ownerOf: ResolveOwner;
  owner(story: Story): Owner | undefined;
  lookup(id: string): Story;
}

/** Resolve only this root. Scopes export qualified endpoints, never a sibling's local variables. */
export function operationCalls(
  model: DomainModelDocument,
  index: OperationIndex,
  root: Story,
  through?: string,
  mode: 'execution' | 'links' = 'execution',
) {
  const calls: OperationCall[] = [];
  const timeline: StoryTimelineEntry[] = [];
  const contents: StoryContent[] = [];
  const aliases = new Set<string>();
  const active = new Set<string>();
  const boundary = through?.split('#')[0];
  let stopped = false;
  const identity: Scope = new Map(
    Object.entries(root.inputs).map(([key, type]) => [
      'input.' + key,
      { ref: 'input.' + key, type },
    ]),
  );
  function visit(
    source: Story,
    path: string[],
    scope: Scope,
    section?: Story['scenes'][number],
    composition?: Story,
    simulated = false,
  ) {
    if (active.has(source.id))
      throw new StoryProgramError(
        'reference_cycle',
        'Story reference cycle: ' + [...active, source.id].join(' -> '),
        source.id,
        path,
      );
    active.add(source.id);
    if (mode === 'execution' && source.composition?.status === 'NEEDS_REBIND')
      throw new StoryProgramError(
        'unavailable_composition',
        '故事需要重新绑定后才能演练。',
        source.id,
        path,
      );
    const owner = index.owner(source);
    const prefix = path.length ? path.join('.') + '.' : '';
    const bindings = Object.fromEntries(
      Array.from(scope, ([key, endpoint]) => [key.slice(6), endpoint!.ref]),
    );
    const provenance = simulated ? 'simulation' : source.provenance;
    function record(
      id: string,
      local: string,
      scene: Story['scenes'][number],
      steps: OperationStep[],
      target: Owner,
      inline: boolean,
    ) {
      const currentPath = inline ? [...path, local] : path.length ? path : [id];
      const { id: sectionId, title } = section ?? scene;
      calls.push({
        source,
        reference: { id },
        path: currentPath,
        sectionId,
        title,
        bindings,
        leaf: {
          title: source.title,
          cast: source.cast,
          rootEntityRef: target.rootEntityRef,
          scenes: [{ steps }],
        },
        contextRef: target.contextRef,
        inline,
        composition,
        provenance,
      });
      timeline.push({
        id,
        sectionId,
        title,
        storyId: source.id,
        stepId: local,
        path: currentPath,
      });
      contents.push({ kind: 'reference', id, storyRef: source.id, bindings });
      if (boundary === id) stopped = true;
    }
    if (owner) {
      const scene = source.scenes[0]!;
      const id = path.length ? path.join('.') : source.id;
      record(
        id,
        path.at(-1) ?? id,
        scene,
        scene.steps as OperationStep[],
        owner,
        false,
      );
    } else {
      const assembly = source.composition;
      let used = false;
      const references =
        assembly &&
        source.scenes.flatMap((s) =>
          s.steps.filter(
            (step) =>
              step.kind === 'reference' &&
              step.storyRef === assembly.rootStoryRef,
          ),
        );
      if (references && references.length > 1)
        throw new StoryProgramError(
          'ambiguous_step',
          'Ambiguous composition root: ' + assembly!.rootStoryRef,
          source.id,
          path,
        );
      if (assembly && !references?.length && mode === 'execution') {
        const target = index.lookup(assembly.rootStoryRef);
        if (Object.keys(target.inputs).length)
          throw new StoryProgramError(
            'input_missing',
            'Missing root bindings: ' + target.id,
            source.id,
            path,
          );
        visit(target, [...path, 'root'], new Map(), section, source, simulated);
        used = true;
      }
      for (const scene of source.scenes) {
        for (const step of scene.steps) {
          if (stopped) break;
          const id = prefix + step.id;
          const site = [...path, step.id];
          if (aliases.has(id) || id.startsWith('input.'))
            throw new StoryProgramError(
              'ambiguous_step',
              'Duplicate or reserved step alias: ' + id,
              source.id,
              site,
            );
          aliases.add(id);
          if (step.kind === 'narrative') {
            contents.push({ ...step, id });
            timeline.push({
              id,
              sectionId: (section ?? scene).id,
              title: (section ?? scene).title,
              storyId: source.id,
              stepId: step.id,
              path: site,
              text: step.text,
            });
            continue;
          }
          if (step.kind === 'operation') {
            const local = (key: string) => {
              const name = key.startsWith(source.id + '#')
                ? key.slice(source.id.length + 1)
                : key;
              const endpoint = scope.get(
                name.includes('#') || name.startsWith('input.')
                  ? name
                  : name + '#' + name,
              );
              if (!endpoint?.type)
                throw new StoryProgramError(
                  endpoint === null ? 'ambiguous_step' : 'unresolved_binding',
                  id + ': missing or ambiguous earlier output ' + key,
                  source.id,
                  site,
                );
              return endpoint.ref;
            };
            const op = { ...step };
            if ('targetRef' in op && op.targetRef)
              op.targetRef = local(op.targetRef);
            if ('parentRef' in op && op.parentRef)
              op.parentRef = local(op.parentRef);
            if ('entitlementRef' in op && op.entitlementRef)
              op.entitlementRef = local(op.entitlementRef);
            if ('uses' in op && op.uses)
              op.uses = Object.fromEntries(
                Object.entries(op.uses).map(([k, v]) => [k, local(v)]),
              );
            if ('basedOn' in op && op.basedOn)
              op.basedOn = op.basedOn.map(local);
            if ('pathParameters' in op && op.pathParameters)
              op.pathParameters = Object.fromEntries(
                Object.entries(op.pathParameters).map(([k, v]) => [
                  k,
                  { ...v, stepRef: local(v.stepRef) },
                ]),
              );
            record(id, step.id, scene, [op], index.ownerOf(source, step), true);
            const endpoint = indexOperations(calls, calls.length - 1, id).get(
              step.id,
            )!;
            scope.set(step.id + '#' + step.id, endpoint);
            scope.set(step.id, endpoint);
            scope.set(source.id + '#' + step.id, endpoint);
            continue;
          }
          if (!index.stories.has(step.storyRef)) {
            if (mode === 'links')
              throw StorySourceProjectionError.atStep(
                `${source.id}#${step.id}: Unknown story: ${step.storyRef}`,
                model.stories,
                source,
                step,
                'storyRef',
              );
            throw new StoryProgramError(
              'story_unavailable',
              'Unknown story: ' + step.storyRef,
              source.id,
              site,
            );
          }
          const target = index.lookup(step.storyRef);
          const inputs = bind(step, target, scope, model.stories, source);
          const start = calls.length,
            from = contents.length;
          const isRoot: boolean = !used && assembly?.rootStoryRef === target.id;
          used ||= isRoot;
          visit(
            target,
            site,
            inputs,
            section ?? scene,
            isRoot ? source : undefined,
            simulated ||
              (source !== root && source.provenance === 'simulation'),
          );
          const endpoints = indexOperations(calls, start, id);
          if (step.overrides) {
            applyOverrides(
              calls,
              start,
              id,
              endpoints,
              step.overrides,
              (message) =>
                StorySourceProjectionError.atStep(
                  message,
                  model.stories,
                  source,
                  step,
                  'overrides',
                ),
              (call) => {
                const scene = call.leaf.scenes[0];
                scene.steps = scene.steps.map((op) => ({ ...op }));
                return call.leaf;
              },
              contents,
              from,
            );
          }
          for (const [name, endpoint] of endpoints) {
            scope.set(step.id + '#' + name, endpoint);
            if (endpoint)
              scope.set(endpoint.ref.slice(prefix.length), endpoint);
          }
        }
      }
    }
    active.delete(source.id);
  }
  index.lookup(root.id);
  visit(root, [], identity);
  for (const [i, item] of contents.entries())
    if (item.kind === 'narrative') timeline[i]!.text = item.text;
  return { calls, timeline };
}
