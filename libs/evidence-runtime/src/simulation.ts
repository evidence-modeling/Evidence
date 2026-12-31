import {
  createDomainGraph,
  projectModelStories,
  storyExecutionPlan,
  storySources,
} from '@evidence/model-core';
import {
  buildDeterministicWhatIfTriggers,
  evaluateWhatIfTrigger,
  rehearseStory,
} from '@evidence/fulfillment';
import { canonicalStepRef, type DomainModelDocument } from '@evidence/schema';
import { storyReadinessFor } from './storyService.js';
import { simulationReadPolicy } from '@evidence/delivery-pipeline';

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

/** The CLI selects a public source view; editor requests may also target structural flows. */
export function simulateSourceStory(
  root: string,
  model: DomainModelDocument,
  flowId: string,
  stepRef: string,
  triggerId?: string,
  system = false,
) {
  return simulateStory(root, model, flowId, stepRef, triggerId, system);
}

export function simulateStory(
  root: string,
  model: DomainModelDocument,
  flowId: string,
  stepRef: string,
  triggerId?: string,
  system?: boolean,
) {
  const set = storySources(model);
  const plan = storyExecutionPlan(model, flowId, set);
  if (
    (plan && !plan.authored) ||
    (system !== undefined &&
      (!plan || system !== (plan.source.type !== 'business_story')))
  )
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
  const story = plan.source;
  const trigger = { id: 'missing_evidence', label: '缺少这份凭证', stepRef };
  const triggers: (typeof trigger)[] = [];
  const options = {
    storyId: flowId,
    authorizeEntitlement: simulationReadPolicy(root),
    useActorSlots:
      story.type === 'business_story' && story.provenance === 'simulation',
  };
  const baseline = rehearseStory(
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
  const replay = rehearseStory(model, { ...options, omit: [stepRef] }, set);
  return { triggers, evaluation: { trigger, ...replay } };
}
