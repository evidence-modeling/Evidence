import {
  expectedStoryRejectionStatus,
  storyDependencyOutputs,
  type DomainStory,
  type FulfillmentStory,
  type DomainModelDocument,
  type ReadStoryAST,
  type ReadStoryStep,
} from '@evidence/schema';
import { storyExecutionIndex } from '../story/storySources.js';

type ReadStorySource =
  | { readonly kind: 'prerequisite'; readonly entityRef: string }
  | { readonly kind: 'read'; readonly index: number };

interface ResolvedReadStoryStep {
  index: number;
  step: Readonly<ReadStoryStep>;
  source: ReadStorySource | undefined;
  entitlement?: ReadStorySource;
}

interface ReadStoryPrerequisiteIssue {
  readonly index: number;
  readonly storyId: string;
  readonly prefix: string;
  readonly reason: 'missing' | 'invalid' | 'needsRebind';
}

/** Resolve source references in sequence order while retaining the document's indices. */
export function createReadStoryResolver(
  model: DomainModelDocument,
  systems?: ReadonlyMap<string, DomainStory | FulfillmentStory>,
) {
  const {
    issueStories,
    businessStories,
    sources: set,
  } = storyExecutionIndex(model);
  const issuers = new Map(issueStories.map((story) => [story.id, story]));
  const assemblies = new Map(
    businessStories.map((story) => [story.id, story.assembly]),
  );

  return (
    story: ReadStoryAST,
  ): {
    readonly steps: readonly Readonly<ResolvedReadStoryStep>[];
    readonly prerequisiteIssues: readonly ReadStoryPrerequisiteIssue[];
  } => {
    const issuer = story.fulfillmentStoryRef
      ? issuers.get(story.fulfillmentStoryRef)
      : undefined;
    const fork = issuer?.forkedFrom ?? story.forkedFrom;
    const dependencies = issuer?.prerequisites ?? story.prerequisites ?? [];
    const prerequisites = fork ? [...dependencies, fork] : dependencies;
    const prerequisiteIssues: ReadStoryPrerequisiteIssue[] = [];
    const sources = new Map<string, ReadStorySource>();
    let inherited: ReadonlyMap<string, { type: string }> | undefined;
    if (prerequisites.length) {
      if (!systems) {
        systems = new Map<string, DomainStory | FulfillmentStory>(
          [...set.domainStories, ...set.fulfillmentStories].map((entry) => [
            entry.id,
            entry,
          ]),
        );
      }
      const prefixes = new Set([story.id]);
      for (const [index, dependency] of prerequisites.entries()) {
        const { storyId, stepId } = dependency;
        const prefix = ('alias' in dependency && dependency.alias) || storyId;
        const provider = systems.get(storyId);
        const assembly = assemblies.get(storyId);
        let reason: ReadStoryPrerequisiteIssue['reason'] | undefined;
        if (!provider && !assembly) reason = 'missing';
        else if (
          prefixes.has(prefix) ||
          (stepId !== undefined &&
            !provider?.steps.some(({ id }) => id === stepId) &&
            !(
              provider?.type === 'fulfillment_story' &&
              provider.fixtures?.some(({ id }) => id === stepId)
            ))
        )
          reason = 'invalid';
        else if (assembly?.status === 'NEEDS_REBIND') reason = 'needsRebind';
        prefixes.add(prefix);
        if (reason) prerequisiteIssues.push({ index, storyId, prefix, reason });
      }
      const system = systems.get(story.id);
      if (system) inherited = storyDependencyOutputs(system, systems);
    }
    for (const input of issuer?.inputs ?? story.inputs ?? [])
      sources.set(`input.${input.sourceId ?? input.id}`, {
        kind: 'prerequisite',
        entityRef: input.entityRef,
      });
    for (const fixture of issuer?.fixtures ?? story.fixtures ?? [])
      sources.set(fixture.id, {
        kind: 'prerequisite',
        entityRef: fixture.workObjectRef,
      });
    const issued = new Map(issuer?.steps.map((step) => [step.id, step]));
    // A local ID shadows a bare prerequisite even before the step succeeds.
    const local = inherited && new Set(story.steps.map(({ id }) => id));
    const steps: ResolvedReadStoryStep[] = story.steps.map((step, index) => ({
      index,
      step,
      source: undefined,
    }));
    steps.sort(
      (a, b) =>
        (a.step.sourcePosition ?? a.step.sequence) -
        (b.step.sourcePosition ?? b.step.sequence),
    );
    for (const entry of steps) {
      const { id, sourceStepRef, entitlementRef } = entry.step;
      function resolve(sourceStepRef: string): ReadStorySource | undefined {
        const ref = sourceStepRef.startsWith(`${story.id}#`)
          ? sourceStepRef.slice(story.id.length + 1)
          : sourceStepRef;
        const fact = issued.get(ref);
        if (!fact) {
          const source = sources.get(ref);
          if (source) return source;
          if (ref === sourceStepRef && !local?.has(ref)) {
            const output = inherited?.get(ref);
            if (output) return { kind: 'prerequisite', entityRef: output.type };
          }
        } else if (
          expectedStoryRejectionStatus(fact) === undefined &&
          (fact.sourcePosition ?? fact.sequence) <
            (entry.step.sourcePosition ?? entry.step.sequence)
        )
          return {
            kind: 'prerequisite',
            entityRef: fact.workObjectRef,
          };
        return undefined;
      }
      if (sourceStepRef) entry.source = resolve(sourceStepRef);
      if (entitlementRef) entry.entitlement = resolve(entitlementRef);
      if (
        !entry.step.readKind.endsWith('_collection') &&
        expectedStoryRejectionStatus(entry.step) === undefined
      )
        sources.set(id, { kind: 'read', index: entry.index });
    }
    return { steps, prerequisiteIssues };
  };
}
