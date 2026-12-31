import {
  createDomainGraph,
  projectModelStories,
  storyExecutionPlan,
  type StoryExecutionPlan,
  storySources,
} from '@evidence/model-core';
import {
  buildDeterministicWhatIfTriggers,
  evaluateWhatIfTrigger,
  rehearsePlan,
} from '@evidence/fulfillment';
import { canonicalStepRef, type DomainModelDocument } from '@evidence/schema';
import { storyReadinessFor } from './storyService.js';
import {
  simulationReadPolicy,
  storyReplayPolicy,
} from '@evidence/delivery-pipeline';
import { buildDelivery } from '@evidence/api';
import {
  readWorkspaceConfig,
  resolveWorkspaceConfig,
} from '@evidence/model-io';

function simulationOptions(
  root: string,
  model: DomainModelDocument,
  plan: StoryExecutionPlan,
) {
  const policy = storyReplayPolicy(() => {
    const { delivery } = resolveWorkspaceConfig(readWorkspaceConfig(root));
    return buildDelivery(model, delivery, () => false);
  });
  return {
    storyId: plan.storyId,
    authorizeEntitlement: simulationReadPolicy(root),
    ...policy(plan),
  };
}

export function verifyStory(
  root: string,
  document: DomainModelDocument,
  flowId: string,
  through?: string,
  omit?: string[],
  set = storySources(document),
  plan = storyExecutionPlan(document, flowId, set),
) {
  if (!plan?.authored) throw Error('FLOW_NOT_FOUND');
  return rehearsePlan(
    document,
    {
      ...simulationOptions(root, document, plan),
      through,
      omit,
    },
    set,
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
  const set = storySources(model);
  const plan = storyExecutionPlan(model, flowId, set);
  if (plan ? !plan.authored : scope === 'authored')
    throw Error('FLOW_NOT_FOUND');
  if (!plan || plan.route === 'graph') {
    const story = plan?.source;
    if (
      story?.type === 'business_story' &&
      story.assembly?.prerequisites?.some((id) =>
        set.domainStories
          .find((s) => s.id === id)
          ?.steps.some((step) => canonicalStepRef(id, step.id) === stepRef),
      )
    ) {
      if (triggerId) throw Error('TRIGGER_NOT_FOUND');
      return { triggers: [] };
    }
    const { flow } = projectFlow(root, model, flowId);
    if (!plan && flow.source !== 'structural') throw Error('FLOW_NOT_FOUND');
    const step = flow.steps.find((step) => step.ref === stepRef);
    if (!step) throw Error('STEP_NOT_FOUND');
    const graph = createDomainGraph(model);
    const triggers = buildDeterministicWhatIfTriggers(graph, flow, step);
    if (!triggerId) return { triggers };
    const trigger = triggers.find((t) => t.id === triggerId);
    if (!trigger) throw Error('TRIGGER_NOT_FOUND');
    return {
      triggers,
      evaluation: {
        ...evaluateWhatIfTrigger(graph, flow, step, trigger),
        observation: 'simulation' as const,
      },
    };
  }
  const trigger = { id: 'missing_evidence', label: '缺少这份凭证', stepRef };
  const triggers: (typeof trigger)[] = [];
  const options = simulationOptions(root, model, plan);
  const baseline = rehearsePlan(
    model,
    {
      ...options,
      through: stepRef,
      onStep({ scene, step }, result) {
        if (
          canonicalStepRef(scene.id, step.id) === stepRef &&
          step.operation === 'issue' &&
          result &&
          'id' in result
        )
          triggers.push(trigger);
      },
    },
    set,
    plan,
  );
  if (
    !baseline.steps.some(
      ({ sceneId, stepId }) => canonicalStepRef(sceneId, stepId) === stepRef,
    )
  )
    throw Error('STEP_NOT_FOUND');
  if (!triggerId) return { triggers };
  if (triggerId !== trigger.id || !triggers.length)
    throw Error('TRIGGER_NOT_FOUND');
  const replay = rehearsePlan(
    model,
    { ...options, omit: [stepRef] },
    set,
    plan,
  );
  return { triggers, evaluation: { trigger, ...replay } };
}
