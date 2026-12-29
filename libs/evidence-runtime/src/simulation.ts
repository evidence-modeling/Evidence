import {
  createDomainGraph,
  projectModelStories,
  storySources,
} from '@evidence/model-core';
import {
  buildDeterministicWhatIfTriggers,
  evaluateWhatIfTrigger,
  rehearseStory,
  useGraphStoryReplay,
} from '@evidence/fulfillment';
import { canonicalStepRef, type DomainModelDocument } from '@evidence/schema';
import { storyReadinessFor } from './storyService.js';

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
export function runJourney(
  root: string,
  model: DomainModelDocument,
  flowId: string,
) {
  const selected = projectFlow(root, model, flowId);
  if (!selected.flow.journey) throw Error('NOT_A_JOURNEY');
  return selected;
}
export function simulateStory(
  root: string,
  model: DomainModelDocument,
  flowId: string,
  stepRef: string,
  triggerId?: string,
) {
  const { flow } = projectFlow(root, model, flowId);
  const step = flow.steps.find((step) => step.ref === stepRef);
  if (!step) throw Error('STEP_NOT_FOUND');
  const graph = createDomainGraph(model);
  const triggers = buildDeterministicWhatIfTriggers(graph, flow, step);
  if (!triggerId) return { triggers };
  const trigger = triggers.find((t) => t.id === triggerId);
  if (!trigger) throw Error('TRIGGER_NOT_FOUND');
  return {
    triggers,
    evaluation: evaluateWhatIfTrigger(graph, flow, step, trigger),
  };
}

/** Resolve the selected public story before entering either replay engine. */
export function simulateSourceStory(
  root: string,
  model: DomainModelDocument,
  flowId: string,
  stepRef: string,
  triggerId?: string,
  system = false,
) {
  const set = storySources(model);
  const matches = ({ id }: { id: string }) => id === flowId;
  const story = system
    ? (set.domainStories.find(matches) ?? set.fulfillmentStories.find(matches))
    : set.businessStories.find(matches);
  if (!story) throw Error('FLOW_NOT_FOUND');
  if (useGraphStoryReplay(model, story)) {
    if (
      story.type === 'business_story' &&
      story.assembly?.prerequisites?.some((id) =>
        set.domainStories
          .find((s) => s.id === id)
          ?.steps.some((step) => canonicalStepRef(id, step.id) === stepRef),
      )
    ) {
      if (triggerId) throw Error('TRIGGER_NOT_FOUND');
      return { triggers: [] };
    }
    return simulateStory(root, model, flowId, stepRef, triggerId);
  }
  const trigger = { id: 'missing_evidence', label: '缺少这份凭证', stepRef };
  const triggers: (typeof trigger)[] = [];
  const baseline = rehearseStory(
    model,
    {
      storyId: flowId,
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
  const replay = rehearseStory(
    model,
    { storyId: flowId, omit: [stepRef] },
    set,
  );
  return { triggers, evaluation: { trigger, ...replay } };
}
