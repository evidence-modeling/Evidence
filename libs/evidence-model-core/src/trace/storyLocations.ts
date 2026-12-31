import { canonicalStepRef, groupDefinedBy } from '@evidence/schema';
import type { FlowScenarioTrace, StoryStepLocation } from './types.js';

type StoryStep = {
  storyId: string;
  stepId: string;
  alias?: string;
  ref: string;
  origin: StoryStepLocation['sourceKind'];
};

export function storyStepLocation(
  snapshot: StoryStepLocation['snapshot'],
  flowId: string,
  step: StoryStep,
  journey?: boolean,
): StoryStepLocation {
  return {
    snapshot,
    flowId,
    stepKey: step.ref,
    storyId: step.storyId,
    authorStepRef: step.alias ?? canonicalStepRef(step.storyId, step.stepId),
    ...(journey && { journeyId: flowId }),
    sourceKind: step.origin,
  };
}

export const storyLocationKey = (flowId: string, stepKey: string) =>
  JSON.stringify([flowId, stepKey]);

export function uniqueMatch<T>(items: readonly T[] | undefined): T | undefined {
  return items?.length === 1 ? items[0] : undefined;
}

/** Keep all candidates so duplicate expanded keys cannot resolve by insertion order. */
export function indexStorySteps<T extends { ref: string }>(
  steps: readonly T[],
) {
  return groupDefinedBy(steps, ({ ref }) => ref);
}

export function indexStoryEntitySteps<
  T extends { origin: StoryStepLocation['sourceKind'] },
  F extends { journey?: boolean; steps: readonly T[] },
>(flows: readonly F[], entityOf: (step: T) => string) {
  const entries: { flow: F; step: T }[] = [];
  for (const flow of flows) {
    for (const step of flow.steps) {
      if (flow.journey || step.origin === 'local') entries.push({ flow, step });
    }
  }
  return groupDefinedBy(entries, ({ step }) => entityOf(step));
}

/** Visit each causal reference once, including shared ancestors and cyclic drafts. */
export function collectStoryDependencyRefs(
  roots: Iterable<string>,
  dependenciesOf: (ref: string) => Iterable<string> | undefined,
) {
  const refs = new Set(roots);
  for (const ref of refs) {
    const parents = dependenciesOf(ref);
    if (parents) for (const parent of parents) refs.add(parent);
  }
  return refs;
}

/** A reference inherits the nearest causal instance, never the first equal
 * value. A tie (null) differs from an absent optional provider (undefined). */
export function nearestSourceFact<T extends { entityRef: string }>(
  entityRef: string,
  roots: readonly string[],
  factOf: (ref: string) => T | undefined,
  parentsOf: (fact: T) => readonly string[],
): T | null | undefined {
  const seen = new Set<string>();
  let level = roots;
  while (level.length) {
    let match: T | undefined;
    const next: string[] = [];
    for (const ref of level) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      const fact = factOf(ref);
      if (!fact) continue;
      if (fact.entityRef === entityRef) {
        if (match) return null;
        match = fact;
      } else if (!match) {
        for (const parent of parentsOf(fact)) next.push(parent);
      }
    }
    if (match) return match;
    level = next;
  }
  return undefined;
}

export function matchesStoryLocation(
  actual: StoryStepLocation,
  expected: Pick<StoryStepLocation, 'flowId' | 'stepKey'> &
    Partial<StoryStepLocation>,
) {
  return (
    actual.flowId === expected.flowId &&
    actual.stepKey === expected.stepKey &&
    (expected.storyId === undefined || actual.storyId === expected.storyId) &&
    (expected.authorStepRef === undefined ||
      actual.authorStepRef === expected.authorStepRef) &&
    (expected.journeyId === undefined ||
      actual.journeyId === expected.journeyId) &&
    (expected.sourceKind === undefined ||
      actual.sourceKind === expected.sourceKind) &&
    (!expected.snapshot ||
      (actual.snapshot.modelId === expected.snapshot.modelId &&
        actual.snapshot.modelDigest === expected.snapshot.modelDigest))
  );
}

type ReadBinding = {
  ref: string;
  storyId: string;
  sourceStoryId?: string;
  stepId: string;
  instanceId?: string;
  routeId: string;
};
export function readStoryRoute<T extends { method: string }>(
  binding: ReadBinding,
  routes: ReadonlyMap<string, T>,
) {
  const { storyId, sourceStoryId, stepId, ref, instanceId } = binding;
  if (instanceId !== undefined) {
    if (
      instanceId !== `${storyId}/${ref}` ||
      ref.indexOf('#') <= 0 ||
      ref.slice(ref.indexOf('#') + 1) !== stepId
    )
      return;
  } else if (
    (sourceStoryId !== undefined && sourceStoryId !== storyId) ||
    canonicalStepRef(storyId, stepId) !== ref
  )
    return;
  const route = routes.get(binding.routeId);
  return route?.method === 'GET' ? route : undefined;
}

/** Object relationships of a visible story occurrence, in reading order. */
export function* storyEntityOccurrences(flow: FlowScenarioTrace) {
  const facts = new Map<string, string>();
  for (const { ref, entityId } of flow.steps) facts.set(ref, entityId);
  for (const { ref, entityId } of flow.fixtures) facts.set(ref, entityId);
  let ordinal = 0;
  for (const step of flow.steps) {
    if (!flow.journey && step.origin !== 'local') continue;
    const related = [
      [step.entityId, 'receipt'],
      [step.actorRef, 'actor'],
      [step.targetActorRef, 'actor'],
      [step.responsibleRoleRef, 'responsible'],
      [step.contextRef, 'context'],
      ...step.basedOn.map((ref) => [facts.get(ref), 'basedOn'] as const),
    ] as const;
    yield { step, ordinal: ++ordinal, related };
  }
}

export function indexStoryFlowSteps<
  F extends { steps: readonly { ref: string }[] },
>(flows: readonly F[], flowIdOf: (flow: F) => string) {
  const byFlow = groupDefinedBy(flows, flowIdOf);
  const byStep = new Map<
    string,
    ReturnType<typeof indexStorySteps<F['steps'][number]>>
  >();
  for (const [id, matches] of byFlow) {
    const flow = uniqueMatch(matches);
    if (flow) byStep.set(id, indexStorySteps<F['steps'][number]>(flow.steps));
  }
  return { byFlow, byStep };
}
