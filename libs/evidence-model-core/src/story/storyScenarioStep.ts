import type { StorySet } from '@evidence/schema';
import type { DomainGraph } from '../model/graph.js';
import { resolveStoryTraces } from '../trace/storyResolver.js';
import type { FlowScenarioTrace } from '../trace/types.js';
import {
  storyExecutionPlan,
  type StoryExecutionPlan,
} from './executionPlan.js';
import { storySources } from './storySources.js';

/** Resolve an isolated graph inside a scene without ever making its private
 * instance an addressable root. The caller retains the outer occurrence key. */
export function storyScenarioStep(
  graph: DomainGraph,
  flows: readonly FlowScenarioTrace[],
  sources?: StorySet,
) {
  const { document } = graph;
  const plans = new Map<string, StoryExecutionPlan | undefined>();
  let nested: readonly FlowScenarioTrace[] | undefined;
  function plan(id: string) {
    if (!plans.has(id)) {
      sources ??= storySources(document);
      plans.set(id, storyExecutionPlan(document, id, sources));
    }
    return plans.get(id);
  }
  return (flowId: string, stepRef: string) => {
    const split = stepRef.indexOf('#');
    if (split < 1) return;
    const root = plan(flowId);
    if (!root?.authored || root.route !== 'scenes') return;
    const alias = stepRef.slice(0, split);
    const call = root.occurrences.find(({ sceneId }) => sceneId === alias);
    if (!call || call.storyRef === flowId || Object.keys(call.bindings).length)
      return;
    const target = plan(call.storyRef);
    // External bindings require the full scene engine, not a detached graph.
    if (target?.route !== 'graph') return;
    const candidates = target.authored
      ? flows
      : (nested ??= resolveStoryTraces(document, undefined, graph));
    const flow = candidates.find(({ flowId }) => flowId === call.storyRef);
    const ref = call.storyRef + stepRef.slice(split);
    const step = flow?.steps.find((s) => s.origin === 'local' && s.ref === ref);
    if (!flow || !step) return;
    return { flow, step, title: root.title };
  };
}
