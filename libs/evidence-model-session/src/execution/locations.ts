import { storyDependents } from '../session/storySnapshot.js';
import type {
  CommandOrigin,
  PlanDiagnostic,
  PlannedCommand,
} from '@evidence/model-core/change-plan';
import {
  canonicalStepRef,
  type DomainModelDocument,
  type Story,
} from '@evidence/schema';

// Validation emits bracket paths; Zod reports dot paths for editable sources.
const sourceStep =
  /\.scenes(?:\.|\[)(\d+)\]?\.steps(?:\.|\[)(\d+)\]?(?:\.(.*))?$/u;

/** Retain the origin of each final object and step, including delayed work. */
export class CommandLocations {
  readonly positions = new Map<string, CommandOrigin>();
  readonly storyInputs = new Map<
    string,
    NonNullable<PlanDiagnostic['storyInput']>
  >();
  private readonly stepPositions = new Map<
    string,
    (CommandOrigin | undefined)[][]
  >();
  constructor(public at: CommandOrigin) {}
  locateSource(
    story: Story,
    origin: CommandOrigin,
    origins?: Record<string, CommandOrigin>,
  ) {
    this.positions.set(story.id, origin);
    if (!origins) {
      this.stepPositions.delete(story.id);
      return;
    }
    this.stepPositions.set(
      story.id,
      story.scenes.map(({ steps }) =>
        steps.map(({ id }) =>
          typeof id === 'string'
            ? origins[canonicalStepRef(story.id, id)]
            : undefined,
        ),
      ),
    );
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
      if (command.op === 'remove' && command.kind === 'story')
        (removed ??= new Map()).set(command.ref, origin);
    }
    if (!removed) return;
    for (const story of document.stories) removed.delete(story.id);
    if (!removed.size) return;
    // Each newly reached dependent can in turn be a dependency. Map iteration
    // includes appended entries without recursively walking long lineages.
    const users = storyDependents(document);
    for (const [id, at] of removed)
      for (const child of users.get(id) ?? [])
        if (!removed.has(child)) removed.set(child, at);
    for (const [id, at] of removed)
      if (!this.positions.has(id)) this.positions.set(id, at);
    const inherit = (owner: string, field: string, ref: string | undefined) => {
      if (!ref || this.positions.has(owner)) return;
      const at = removed.get(ref);
      if (at) (this.dependencies ??= new Map()).set(`${owner}:${field}`, at);
    };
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
    return this.dependencies.get(`${objectId}:${path.split('.', 2)[1]}`);
  }

  locateStoryInput(
    document: DomainModelDocument,
    objectId: string | undefined,
    path: string,
  ) {
    const location = sourceStep.exec(path);
    if (!location?.[3]?.startsWith('values.')) return;
    const story = document.stories.find(({ id }) => id === objectId);
    const step = story?.scenes[Number(location[1])]?.steps[Number(location[2])];
    if (!story || step?.kind !== 'operation') return;
    const name = location[3].slice('values.'.length);
    const entity = document.entities.find(({ id }) => id === step.objectRef);
    const field = entity?.attributes?.find((input) => input.name === name);
    // Copy only the needed scalars before Immer revokes the draft.
    this.storyInputs.set(path, {
      storyId: story.id,
      stepId: step.id,
      title: story.title,
      activity: step.activity,
      simulation:
        ('provenance' in step && step.provenance === 'simulation') ||
        story.provenance === 'simulation',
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
    const location = sourceStep.exec(path);
    const authored = location
      ? this.stepPositions.get(objectId)?.[Number(location[1])]?.[
          Number(location[2])
        ]
      : undefined;
    return (
      authored ??
      this.positions.get(objectId) ??
      this.dependency(objectId, path) ??
      this.at
    );
  }
}
