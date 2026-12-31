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
  path: readonly string[];
  stepId: string;
  bindings?: Readonly<Record<string, string>>;
  owner: SourceStory;
  step: System['steps'][number];
  entityId: string;
  provenance?: StoryProvenance;
  dependencies: readonly string[];
}
export interface SourcePath {
  plan: StoryExecutionPlan;
  flow: SourceStory;
  steps: Map<string, SourceStep>;
}

export class SourceStories {
  readonly set;
  readonly plans;
  private readonly byId = new Map<string, StoryExecutionPlan | undefined>();
  private readonly paths = new Map<string, SourcePath>();

  private authoredById?: Map<string, Story>;

  constructor(private readonly doc: DomainModelDocument) {
    this.set = storySources(doc);
    this.plans = storyExecutionPlans(doc, this.set);
    for (const plan of this.plans)
      this.byId.set(
        plan.storyId,
        this.byId.has(plan.storyId) ? undefined : plan,
      );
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
    const path = this.path(key.slice(0, separator), true);
    const item = path?.steps.get(key.slice(separator + 1));
    return path && item ? { path, item } : undefined;
  }

  /** Graph issues keep their trace handles; their resource prerequisites use source handles. */
  path(id: string, includeGraphPrerequisites = false): SourcePath | undefined {
    const plan = this.root(id);
    if (!plan || (plan.route === 'graph' && !includeGraphPrerequisites)) return;
    const cached = this.paths.get(id);
    if (cached) return cached;
    const flow = plan.source;
    const steps = new Map<string, SourceStep>();
    const simulated = 'provenance' in flow && flow.provenance === 'simulation';
    for (const row of plan.rows) {
      const { ref, step, dependencies } = row;
      if ('workObjectRef' in step) continue;
      const definition = this.byId.get(row.storyId);
      const story = definition?.source;
      const simulation =
        simulated ||
        (story && 'provenance' in story && story.provenance === 'simulation') ||
        ('provenance' in step && step.provenance === 'simulation') ||
        dependencies.some((key) => steps.get(key)?.provenance);
      steps.set(ref, {
        key: row.instanceId,
        ref,
        path: row.path,
        stepId: row.stepId,
        bindings: flow.type === 'business_story' ? row.bindings : undefined,
        owner: definition?.authored ? definition.source : flow,
        step,
        dependencies,
        entityId: row.entityRef,
        ...(simulation && { provenance: 'simulation' }),
      });
    }
    const path = { plan, flow, steps };
    this.paths.set(id, path);
    return path;
  }
}
