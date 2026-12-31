import { buildStoryDependencyGraph } from '@evidence/model-core';
import type {
  CommandOrigin,
  PlanDiagnostic,
  PlannedCommand,
} from '@evidence/model-core/change-plan';
import {
  canonicalStepRef,
  type BusinessStory,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
} from '@evidence/schema';

const stepIndex = (path: string) => /\.steps(?:\.|\[)(\d+)/u.exec(path)?.[1];

/** Retain the origin of each final object and step, including delayed work. */
export class CommandLocations {
  readonly positions = new Map<string, CommandOrigin>();
  readonly storyInputs = new Map<
    string,
    NonNullable<PlanDiagnostic['storyInput']>
  >();
  private readonly stepPositions = new Map<
    string,
    {
      source: (CommandOrigin | undefined)[];
      issues?: (CommandOrigin | undefined)[];
      queries?: (CommandOrigin | undefined)[];
    }
  >();
  constructor(public at: CommandOrigin) {}
  locateStory(
    story: { id: string; steps: { id: string }[] },
    origin: CommandOrigin,
    steps?: Record<string, CommandOrigin>,
  ) {
    this.positions.set(story.id, origin);
    if (!steps) this.stepPositions.delete(story.id);
    else
      this.stepPositions.set(story.id, {
        source: story.steps.map(({ id }) =>
          Object.hasOwn(steps, id) ? steps[id] : undefined,
        ),
      });
  }

  locateSource(
    story: BusinessStory | DomainStory | FulfillmentStory,
    origin: CommandOrigin,
    origins?: Record<string, CommandOrigin>,
  ) {
    this.positions.set(story.id, origin);
    if (!origins) {
      this.stepPositions.delete(story.id);
      return;
    }
    const items = story.type === 'business_story' ? story.scenes : story.steps;
    const source = items.map(({ id }) =>
      typeof id === 'string'
        ? origins[canonicalStepRef(story.id, id)]
        : undefined,
    );
    // Mixed sources have three index spaces: authored operations, issues and reads.
    if (story.type === 'fulfillment_story') {
      const issues: (CommandOrigin | undefined)[] = [];
      const queries: (CommandOrigin | undefined)[] = [];
      for (const [index, step] of story.steps.entries())
        (step.operation === 'issue' ? issues : queries).push(source[index]);
      this.stepPositions.set(story.id, { source, issues, queries });
    } else this.stepPositions.set(story.id, { source });
  }

  readonly record = (id: string) => {
    this.positions.set(id, this.at);
  };

  /** Validation reports the surviving owner, not the missing flow. Only infer
   * origins for unchanged dependents; a direct edit has better provenance. */
  locateRemovedDependencies(
    document: DomainModelDocument,
    commands: readonly PlannedCommand[],
  ) {
    let removed: Map<string, CommandOrigin> | undefined;
    for (const { command, origin } of commands) {
      if (
        command.op === 'remove' &&
        (command.kind === 'story' || command.kind === 'journey')
      )
        (removed ??= new Map()).set(command.ref, origin);
    }
    if (!removed) return;
    for (const story of document.stories) removed.delete(story.id);
    for (const business of document.businessStories ?? [])
      if (business.assembly) removed.delete(business.id);
    if (!removed.size) return;
    // The dependency graph includes missing nodes; Map iteration visits newly
    // affected descendants too, without recursively walking long lineages.
    const causes = removed;
    const graph = buildStoryDependencyGraph(document.stories);
    for (const [id, at] of causes)
      if (graph.hasNode(id))
        graph.forEachOutNeighbor(id, (child) => {
          if (!causes.has(child)) causes.set(child, at);
        });
    for (const [id, at] of causes)
      if (!this.positions.has(id)) this.positions.set(id, at);
    const inherit = (owner: string, field: string, ref: string | undefined) => {
      if (!ref || this.positions.has(owner)) return;
      const at = causes.get(ref);
      if (at) (this.dependencies ??= new Map()).set(`${owner}:${field}`, at);
    };
    for (const { id, assembly, scenes } of document.businessStories ?? []) {
      for (const [i, scene] of scenes.entries())
        if (scene.kind !== 'narrative')
          inherit(id, `scenes[${i}]`, scene.storyRef);
      if (!assembly) continue;
      inherit(id, 'assembly.rootStoryRef', assembly.rootStoryRef);
      for (const [i, ref] of (assembly.prerequisites ?? []).entries())
        inherit(id, `assembly.prerequisites[${i}]`, ref);
      for (const field of ['prerequisiteBindings', 'roleBindings'] as const)
        for (const [i, binding] of (assembly[field] ?? []).entries())
          inherit(id, `assembly.${field}[${i}]`, binding.providerStoryId);
      const at = this.dependencies?.get(`${id}:assembly.rootStoryRef`);
      if (at) causes.set(id, at);
    }
    for (const read of document.readStories)
      for (const [i, edge] of (read.prerequisites ?? []).entries())
        inherit(read.id, `prerequisites[${i}]`, edge.storyId);
    for (const item of document.assumptions ?? [])
      for (const [i, target] of item.targetRefs.entries())
        inherit(item.id, `targetRefs[${i}]`, target.storyId);
    for (const item of document.disputes ?? []) {
      inherit(item.id, 'fieldTarget', item.fieldTarget?.targetStepRef.storyId);
      for (const [i, fact] of item.evidenceChain.entries())
        inherit(item.id, `evidenceChain[${i}]`, fact.stepRef.storyId);
    }
    for (const rule of document.rules)
      for (const [i, example] of (rule.counterexamples ?? []).entries())
        inherit(rule.id, `counterexamples[${i}]`, example.storyId);
  }

  private dependencies?: Map<string, CommandOrigin>;
  private dependency(objectId: string, path: string) {
    if (!this.dependencies) return;
    const [, field, binding] = path.split('.', 3);
    const key = field === 'assembly' ? `assembly.${binding}` : field;
    return this.dependencies.get(`${objectId}:${key}`);
  }

  locateStoryInput(
    document: DomainModelDocument,
    objectId: string | undefined,
    path: string,
  ) {
    const story = document.stories.find(({ id }) => id === objectId);
    const index = stepIndex(path);
    const step = index === undefined ? undefined : story?.steps[Number(index)];
    const values = path.indexOf('.values.');
    if (!story || !step || values < 0) return;
    const name = path.slice(values + '.values.'.length);
    const entity = document.entities.find(
      ({ id }) => id === step.workObjectRef,
    );
    const field = entity?.attributes?.find((input) => input.name === name);
    // Copy only the needed scalars before Immer revokes the draft.
    this.storyInputs.set(path, {
      storyId: story.id,
      stepId: step.id,
      title: story.title,
      activity: step.activity,
      simulation:
        step.provenance === 'simulation' || story.provenance === 'simulation',
      field: field
        ? {
            name,
            label: field.label,
            valueType: field.valueType,
            timeRole: field.timeRole,
          }
        : { name },
    });
  }

  origin(objectId: string | undefined, path: string) {
    if (!objectId) return this.at;
    const step = stepIndex(path) ?? /\.scenes(?:\.|\[)(\d+)/u.exec(path)?.[1];
    const positions = this.stepPositions.get(objectId);
    const indexed = path.startsWith('stories[')
      ? positions?.issues
      : path.startsWith('readStories[')
        ? positions?.queries
        : undefined;
    const authored =
      step === undefined
        ? undefined
        : (indexed ?? positions?.source)?.[Number(step)];
    return (
      authored ??
      this.positions.get(objectId) ??
      this.dependency(objectId, path) ??
      this.at
    );
  }
}
