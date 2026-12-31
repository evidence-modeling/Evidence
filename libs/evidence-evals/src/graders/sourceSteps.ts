import { evaluateGraphScenario, evaluateScenario } from '@evidence/fulfillment';
import {
  storyPlanTarget,
  type StoryExecutionPlan,
  type StoryExecutionRow,
} from '@evidence/model-core';
import type {
  DomainModelDocument,
  OperationStep,
  Story,
  StoryContent,
} from '@evidence/schema';

/** The graph engine stores issue fields on the resolved step itself. */
export function operationAt({ step, issue }: StoryExecutionRow) {
  if ('workObjectRef' in step)
    return {
      ...step,
      operation: 'issue' as const,
      evidenceRef: step.workObjectRef,
    };
  if (step.operation === 'issue' && issue)
    return { ...step, values: issue.values };
  return step;
}
type CreateStep = Extract<OperationStep, { operation: { action: 'create' } }>;

export function isCreate(step: StoryContent): step is CreateStep {
  return step.kind === 'operation' && step.operation.action === 'create';
}

export function sourceCreate(story: Story, id: string) {
  for (const scene of story.scenes) {
    const step = scene.steps.find((item) => item.id === id);
    if (step && isCreate(step)) return step;
  }
  return undefined;
}

/** Change only the selected occurrence. Never edit a shared template. */
export function probePrefix(
  document: DomainModelDocument,
  plan: StoryExecutionPlan,
  through: string,
  ref: string,
  change: Pick<CreateStep, 'asOf' | 'values'>,
) {
  const row = storyPlanTarget(plan, ref);
  if (!row) throw new Error('Missing issue: ' + ref);
  if (plan.graph) {
    const { steps, fixtures } = plan.graph;
    const last = steps.findIndex((step) => step.ref === through);
    const at = steps.findIndex((step) => step.ref === ref);
    if (at < 0 || at > last) throw new Error('Missing issue in prefix: ' + ref);
    const prefix = steps.slice(0, last + 1);
    prefix[at] = { ...steps[at]!, ...change };
    return evaluateGraphScenario(document, plan, { steps: prefix, fixtures });
  }
  const edited = structuredClone(plan.source);
  const local = row.storyId === plan.storyId;
  const id = local ? row.stepId : row.path[0];
  const target = edited.scenes
    .flatMap((s) => s.steps)
    .find((step) => step.id === id);
  if (!target) throw new Error('Missing operation: ' + ref);
  if (local && isCreate(target)) Object.assign(target, change);
  else if (!local && target.kind === 'reference') {
    const path = [...row.path.slice(1), row.stepId].join('.');
    const overrides = (target.overrides ??= {});
    const steps = (overrides.steps ??= {});
    const key = Object.hasOwn(steps, row.stepId) ? row.stepId : path;
    steps[key] = { ...steps[key], ...change };
  } else throw new Error('Cannot isolate operation: ' + ref);
  const trial = evaluateScenario(
    {
      ...document,
      stories: document.stories.map((story) =>
        story.id === plan.storyId ? edited : story,
      ),
    },
    plan.storyId,
  );
  const last = trial.findIndex((result) => result.ref === through);
  return last < 0 ? trial : trial.slice(0, last + 1);
}
