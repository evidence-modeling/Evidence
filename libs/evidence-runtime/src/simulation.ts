import {
  projectModelStories,
  storyExecutionPlan,
  storyPlanTarget,
} from '@evidence/model-core';
import { rehearsePlan } from '@evidence/fulfillment';
import type { DomainModelDocument } from '@evidence/schema';
import { StoryReader, storyReadinessFor } from './storyService.js';
import { simulationOptions } from './sceneSimulation.js';

export function verifyStory(
  root: string,
  document: DomainModelDocument,
  flowId: string,
  through?: string,
  omit?: string[],
  plan = storyExecutionPlan(document, flowId),
) {
  if (!plan || plan.storyId !== flowId) throw Error('FLOW_NOT_FOUND');
  const executionRef = (ref: string) => {
    const row = storyPlanTarget(plan, ref);
    if (row) return row.ref;
    // A valid exact prefix may precede a broken binding later in this draft.
    if (plan.diagnostics.length) return ref;
    throw Error('STEP_NOT_FOUND');
  };
  return rehearsePlan(
    document,
    {
      ...simulationOptions(root, document, plan),
      through: through === undefined ? undefined : executionRef(through),
      omit: omit?.map(executionRef),
    },
    plan,
  );
}

export function projectFlow(
  root: string,
  model: DomainModelDocument,
  flowId: string,
) {
  const { selected } = projectModelStories(model, {
    preferredFlowId: flowId,
    readiness: storyReadinessFor(root, model),
  });
  if (!selected || selected.flow.flowId !== flowId)
    throw Error('FLOW_NOT_FOUND');
  return selected;
}

/** CLI simulations require an authored root. The editor may also target structural flows. */
export function simulateSourceStory(
  root: string,
  model: DomainModelDocument,
  flowId: string,
  stepRef: string,
  triggerId?: string,
) {
  return simulateStory(root, model, flowId, stepRef, triggerId, 'authored');
}

export function simulateStory(
  root: string,
  model: DomainModelDocument,
  flowId: string,
  stepRef: string,
  triggerId?: string,
  scope: 'authored' | 'editor' = 'editor',
) {
  return new StoryReader(model, root).simulation(
    flowId,
    stepRef,
    triggerId,
    scope,
  );
}
