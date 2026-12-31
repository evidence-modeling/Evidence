import {
  expectedStoryRejectionStatus,
  type DomainModelDocument,
  type StorySet,
  type StoryStepAST,
} from '@evidence/schema';
import { resolveJourney, resolveStory } from '../trace/storyResolver.js';
import { isGeneratedStoryComposition } from './storySourceBusiness.js';
import { storySources } from './storySources.js';
import type { BusinessStoryStepContext } from './businessStoryPlan.js';

type Source = StorySet[keyof StorySet][number];

/** Schedule the materialized program lazily: a prefix must not require later bindings. */
export function* storyExecutionSteps(
  source: Source,
  set: StorySet,
): Generator<{
  sceneId: string;
  storyId: string;
  step: BusinessStoryStepContext['step'];
  ref: string;
}> {
  if (source.type !== 'business_story') {
    for (const step of source.steps)
      yield {
        sceneId: source.id,
        storyId: source.id,
        step,
        ref: `${source.id}#${step.id}`,
      };
    return;
  }
  const systems = new Map(
    [...set.domainStories, ...set.fulfillmentStories].map((s) => [s.id, s]),
  );
  for (const scene of source.scenes) {
    if (scene.kind === 'narrative') continue;
    const target = systems.get(scene.storyRef);
    if (
      !target ||
      (scene.kind === 'domain') !== (target.type === 'domain_story')
    )
      throw new Error(
        `${source.id}/${scene.id}: unresolved reference '${scene.storyRef}'`,
      );
    for (const step of target.steps)
      yield {
        sceneId: scene.id,
        storyId: target.id,
        step,
        ref: `${scene.id}#${step.id}`,
      };
  }
}
export interface StoryExecutionPlan {
  storyId: string;
  title: string;
  source: Source;
  /** A helper can run within a call but must not be published as a second scenario. */
  authored: boolean;
  route: 'graph' | 'aggregate' | 'query' | 'scenes';
  narrativeOnly: boolean;
  occurrences: readonly {
    sceneId: string;
    storyRef: string;
    bindings: Record<string, string>;
  }[];
}

/** Translate a presentation occurrence only when the engine runs the expanded graph. */
export function storyExecutionRef(
  plan: StoryExecutionPlan,
  ref: string,
): string {
  if (plan.route !== 'graph' || plan.source.type !== 'business_story')
    return ref;
  const split = ref.indexOf('#');
  if (split < 0) return ref;
  const occurrence = plan.occurrences.find(
    (o) => o.sceneId === ref.slice(0, split),
  );
  if (!occurrence) return ref;
  const id = ref.slice(split + 1);
  const owner = occurrence.storyRef;
  const binding = plan.source.assembly?.roleBindings?.find(
    ({ slotStepRef }) =>
      slotStepRef === `${owner}#${id}` ||
      (occurrence.sceneId === 'root' && slotStepRef === id),
  );
  return binding
    ? `${owner}/@${binding.alias ?? id}/${binding.providerStoryId}#${binding.returnStepId}`
    : `${owner}#${id}`;
}

/** Match within one root. A repeated local ID is not a request for the first call. */
export function storyTarget(
  model: DomainModelDocument,
  storyId: string,
  stepId: string,
  sources?: StorySet,
):
  | {
      ref: string;
      stepId: string;
      storyId: string;
      step: StoryStepAST | BusinessStoryStepContext['step'];
    }
  | undefined {
  try {
    const set = sources ?? storySources(model);
    const plan = storyExecutionPlan(model, storyId, set);
    if (
      !plan?.authored ||
      (plan.source.type === 'business_story' &&
        plan.source.assembly?.status === 'NEEDS_REBIND')
    )
      return;
    const steps =
      plan.route === 'graph'
        ? (plan.source.type === 'business_story'
            ? resolveJourney(model, storyId)
            : resolveStory(model, storyId)
          ).steps
        : storyExecutionSteps(plan.source, set);
    let found: ReturnType<typeof storyTarget>;
    for (const entry of steps) {
      const step = 'step' in entry ? entry.step : entry;
      if (stepId !== entry.ref && stepId !== step.id) continue;
      if (found) return;
      found = { ref: entry.ref, storyId: entry.storyId, stepId: step.id, step };
    }
    return found;
  } catch (error) {
    // Incomplete lineages get their own validation issues, never a guessed occurrence.
    if (
      !(error instanceof Error) ||
      error instanceof TypeError ||
      error instanceof RangeError
    )
      throw error;
    return undefined;
  }
}
function planner(model: DomainModelDocument) {
  const generated = new Set(model.storyCatalog?.generated);
  const queries = new Set(
    model.readStories.filter((s) => !s.fulfillmentStoryRef).map((s) => s.id),
  );
  const mixed = new Set(
    model.readStories.flatMap((s) => s.fulfillmentStoryRef ?? []),
  );
  const issuers = new Set(model.stories.map((s) => s.id));
  const needsMaterialization = (step: StoryStepAST) =>
    !!step.uses || expectedStoryRejectionStatus(step) !== undefined;
  const inspectLineage = model.stories.some((s) =>
    s.steps.some(needsMaterialization),
  );
  function route(source: Source): StoryExecutionPlan['route'] {
    if (Object.keys(source.inputs).length) return 'scenes';
    if (source.type === 'business_story') {
      const assembly = source.assembly;
      if (
        !assembly ||
        !isGeneratedStoryComposition(model, source) ||
        mixed.has(assembly.rootStoryRef) ||
        model.domainStories?.some(
          (s) =>
            assembly.prerequisites?.includes(s.id) &&
            (s.prerequisites?.length ||
              s.inputs?.length ||
              s.steps.some((step) => step.entitlementRef || step.uses)),
        )
      )
        return 'scenes';
    } else {
      if (source.steps.some((s) => 'entitlementRef' in s && s.entitlementRef))
        return 'scenes';
      if (queries.has(source.id)) return 'query';
      if (source.type === 'domain_story')
        return source.prerequisites?.length ? 'scenes' : 'aggregate';
      if (
        !issuers.has(source.id) ||
        mixed.has(source.id) ||
        source.steps.some(
          (s) =>
            s.operation !== 'issue' ||
            s.uses ||
            expectedStoryRejectionStatus(s) !== undefined,
        )
      )
        return 'scenes';
    }
    if (inspectLineage) {
      try {
        const resolved =
          source.type === 'business_story'
            ? resolveJourney(model, source.id)
            : resolveStory(model, source.id);
        if (resolved.steps.some(needsMaterialization)) return 'scenes';
      } catch {
        // Let the materializer report the specific unresolved dependency with its call site.
        return 'scenes';
      }
    }
    return 'graph';
  }
  return (source: Source): StoryExecutionPlan => {
    const occurrences =
      source.type === 'business_story'
        ? source.scenes.flatMap((scene) =>
            scene.kind === 'narrative'
              ? []
              : [
                  {
                    sceneId: scene.id,
                    storyRef: scene.storyRef,
                    bindings: scene.bindings,
                  },
                ],
          )
        : [{ sceneId: source.id, storyRef: source.id, bindings: {} }];
    return {
      storyId: source.id,
      title: source.title,
      source,
      authored: !generated.has(source.id),
      route: route(source),
      narrativeOnly:
        source.type === 'business_story' &&
        !source.assembly &&
        !occurrences.length,
      occurrences,
    };
  };
}

export function storyExecutionPlans(
  model: DomainModelDocument,
  set = storySources(model),
): StoryExecutionPlan[] {
  const compile = planner(model);
  return [
    ...set.businessStories,
    ...set.domainStories,
    ...set.fulfillmentStories,
  ].map(compile);
}

export function storyExecutionPlan(
  model: DomainModelDocument,
  storyId: string,
  set = storySources(model),
): StoryExecutionPlan | undefined {
  let source: Source | undefined;
  for (const group of [
    set.businessStories,
    set.domainStories,
    set.fulfillmentStories,
  ])
    for (const story of group)
      if (story.id === storyId) {
        if (source) return;
        source = story;
      }
  return source && planner(model)(source);
}
