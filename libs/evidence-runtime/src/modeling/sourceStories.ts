import { useGraphStoryReplay } from '@evidence/fulfillment';
import { storySources } from '@evidence/model-core';
import type {
  BusinessStory,
  DomainModelDocument,
  DomainStory,
  FulfillmentStory,
  StoryProvenance,
} from '@evidence/schema';

type System = DomainStory | FulfillmentStory;
type SourceStory = BusinessStory | System;
export interface SourceStep {
  key: string;
  ref: string;
  sceneId: string;
  bindings?: Readonly<Record<string, string>>;
  story: System;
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
  readonly stories = new Map<string, SourceStory>();
  private readonly paths = new Map<string, SourcePath | undefined>();

  constructor(private readonly doc: DomainModelDocument) {
    this.set = storySources(doc);
    for (const group of Object.values(this.set))
      for (const story of group) this.stories.set(story.id, story);
  }

  occurrence(key: string) {
    const separator = key.indexOf('/');
    if (separator < 0) return;
    const path = this.path(key.slice(0, separator));
    const item = path?.steps.get(key.slice(separator + 1));
    return path && item ? { path, item } : undefined;
  }

  path(id: string): SourcePath | undefined {
    if (this.paths.has(id)) return this.paths.get(id);
    const flow = this.stories.get(id);
    if (!flow || useGraphStoryReplay(this.doc, flow)) {
      this.paths.set(id, undefined);
      return;
    }
    const steps = new Map<string, SourceStep>();
    const simulated = 'provenance' in flow && flow.provenance === 'simulation';
    const append = (
      story: System,
      sceneId: string,
      bindings?: Record<string, string>,
    ) => {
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
          story,
          step,
          dependencies,
          entityId: 'entityRef' in step ? step.entityRef : step.evidenceRef,
          ...(simulation && { provenance: 'simulation' }),
        });
      }
    };
    if (flow.type === 'business_story') {
      for (const scene of flow.scenes) {
        if (scene.kind === 'narrative') continue;
        const story = this.stories.get(scene.storyRef);
        if (story && story.type !== 'business_story')
          append(story, scene.id, scene.bindings);
      }
    } else append(flow, flow.id);
    const path = { flow, steps };
    this.paths.set(id, path);
    return path;
  }
}
