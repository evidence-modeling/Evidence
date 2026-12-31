import {
  authoredStories,
  storyExecutionPlans,
  storySources,
  type StoryExecutionPlan,
} from '@evidence/model-core';
import type {
  BusinessStory,
  DomainModelDocument,
  DomainStory,
  FulfillmentStory,
  Story,
  StoryProvenance,
} from '@evidence/schema';

type System = DomainStory | FulfillmentStory;
type SourceStory = BusinessStory | System;
export interface SourceStep {
  key: string;
  ref: string;
  sceneId: string;
  bindings?: Readonly<Record<string, string>>;
  owner: SourceStory;
  step: System['steps'][number];
  entityId: string;
  provenance?: StoryProvenance;
  dependencies: Set<string>;
}
export interface SourcePath {
  flow: SourceStory;
  steps: Map<string, SourceStep>;
}

/** Keep the opaque handle namespace separate from graph trace and fixture keys. */
export const sourceStepKey = (flowId: string, ref: string) =>
  `${flowId}/${ref}`;

export class SourceStories {
  readonly set;
  readonly plans;
  private readonly byId = new Map<string, StoryExecutionPlan>();
  private readonly paths = new Map<string, SourcePath>();

  private authoredById?: Map<string, Story>;

  constructor(private readonly doc: DomainModelDocument) {
    this.set = storySources(doc);
    this.plans = storyExecutionPlans(doc, this.set);
    for (const plan of this.plans) this.byId.set(plan.storyId, plan);
  }

  authored(id: string) {
    this.authoredById ??= new Map(
      authoredStories(this.doc).map((story) => [story.id, story]),
    );
    return this.authoredById.get(id);
  }

  root(id: string) {
    const plan = this.byId.get(id);
    return plan?.authored ? plan : undefined;
  }

  occurrence(key: string) {
    const separator = key.indexOf('/');
    if (separator < 0) return;
    const path = this.path(key.slice(0, separator));
    const item = path?.steps.get(key.slice(separator + 1));
    return path && item ? { path, item } : undefined;
  }

  path(id: string): SourcePath | undefined {
    const cached = this.paths.get(id);
    if (cached) return cached;
    const plan = this.root(id);
    if (!plan || plan.route === 'graph') return;
    const flow = plan.source;
    const steps = new Map<string, SourceStep>();
    const simulated = 'provenance' in flow && flow.provenance === 'simulation';
    for (const occurrence of plan.occurrences) {
      const { sceneId, storyRef } = occurrence;
      const definition = this.byId.get(storyRef);
      if (!definition || definition.source.type === 'business_story') continue;
      const story = definition.source;
      const bindings =
        flow.type === 'business_story' ? occurrence.bindings : undefined;
      for (const step of story.steps) {
        const ref = `${sceneId}#${step.id}`;
        const dependencies = new Set<string>();
        const add = (input?: string) => {
          if (!input) return;
          const local = input.startsWith(`${story.id}#`)
            ? input.slice(story.id.length + 1)
            : input;
          const target = local.startsWith('input.')
            ? bindings?.[local.slice(6)]
            : `${sceneId}#${local}`;
          if (target && steps.has(target)) dependencies.add(target);
        };
        if ('targetRef' in step) add(step.targetRef);
        if ('parentRef' in step) add(step.parentRef);
        if ('entitlementRef' in step) add(step.entitlementRef);
        if ('uses' in step) Object.values(step.uses ?? {}).forEach(add);
        if (step.operation === 'issue') {
          step.basedOn?.forEach(add);
          for (const value of Object.values(step.pathParameters ?? {}))
            add(value.stepRef);
        }
        const simulation =
          simulated ||
          ('provenance' in story && story.provenance === 'simulation') ||
          ('provenance' in step && step.provenance === 'simulation') ||
          [...dependencies].some((key) => steps.get(key)?.provenance);
        steps.set(ref, {
          key: sourceStepKey(id, ref),
          ref,
          sceneId,
          bindings,
          owner: definition.authored ? story : flow,
          step,
          dependencies,
          entityId: 'entityRef' in step ? step.entityRef : step.evidenceRef,
          ...(simulation && { provenance: 'simulation' }),
        });
      }
    }
    const path = { flow, steps };
    this.paths.set(id, path);
    return path;
  }
}
