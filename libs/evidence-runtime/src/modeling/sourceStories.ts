import {
  storyExecutionPlans,
  type StoryExecutionPlan,
} from '@evidence/model-core';
import type {
  DomainModelDocument,
  DomainStory,
  FulfillmentStory,
  Story,
  StoryProvenance,
} from '@evidence/schema';

type System = DomainStory | FulfillmentStory;

export interface SourceStep {
  key: string;
  ref: string;
  path: readonly string[];
  stepId: string;
  bindings?: Readonly<Record<string, string>>;
  owner: Story;
  step: System['steps'][number];
  entityId: string;
  provenance?: StoryProvenance;
  dependencies: readonly string[];
}
export interface SourcePath {
  plan: StoryExecutionPlan;
  flow: Story;
  steps: Map<string, SourceStep>;
}

export class SourceStories {
  readonly plans;
  private readonly byId = new Map<string, StoryExecutionPlan | undefined>();
  private readonly paths = new Map<string, SourcePath>();

  private authoredById?: Map<string, Story>;

  constructor(private readonly doc: DomainModelDocument) {
    this.plans = storyExecutionPlans(doc);
    for (const plan of this.plans)
      this.byId.set(
        plan.storyId,
        this.byId.has(plan.storyId) ? undefined : plan,
      );
  }

  authored(id: string) {
    this.authoredById ??= new Map(
      this.doc.stories.map((story) => [story.id, story]),
    );
    return this.authoredById.get(id);
  }

  root(id: string) {
    const plan = this.byId.get(id);
    return plan;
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
        bindings: plan.composite ? row.bindings : undefined,
        owner: story ?? flow,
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
