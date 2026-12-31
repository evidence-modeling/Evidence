import {
  storyEvidenceEdges,
  storyEvidenceLocation,
  storyExecutionPlan,
  type StoryExecutionPlan,
  storyExecutionIndex,
} from '@evidence/model-core';
import { canonicalStepRef, type DomainModelDocument } from '@evidence/schema';
import {
  dispatchGapDetail,
  evaluateGraphScenario,
  type ScenarioEvaluation,
  type ScenarioOptions,
} from './graphScenario.js';
import { rehearsePlan, type StoryRehearsalOptions } from './rehearseStory.js';

export type { ScenarioEvaluation } from './graphScenario.js';

/** Raw step observations, including rejections even when the story expects them. */
export function evaluateScenario(
  model: DomainModelDocument,
  flowId: string,
  options?: ScenarioOptions & {
    readPolicy?: (
      plan: StoryExecutionPlan,
    ) => Pick<
      StoryRehearsalOptions,
      'canRead' | 'onPrepared' | 'useActorSlots'
    >;
  },
): readonly ScenarioEvaluation[] {
  const set = storyExecutionIndex(model).sources;
  const plan = storyExecutionPlan(model, flowId, set);
  if (!plan || plan.narrativeOnly) return [];
  if (plan.route === 'graph')
    return evaluateGraphScenario(model, plan, plan.graph!, options);

  const observations: ScenarioEvaluation[] = [];
  const run = rehearsePlan(
    model,
    {
      storyId: flowId,
      simulatedRefs: options?.simulatedRefs,
      ...options?.readPolicy?.(plan),
    },
    set,
    plan,
    ({ scene, step }, { dispatch, status, response }, issue) => {
      // Missing bindings and samples have no operation response to report.
      if (status === undefined) return;
      const ref = canonicalStepRef(scene.id, step.id);
      const observed: ScenarioEvaluation = {
        ref,
        status,
        values: status >= 400 ? {} : (response ?? {}),
        rules: dispatch?.ruleOutcomes ?? [],
        gaps: [],
        nextAffordances: dispatch?.ok ? dispatch.affordances : [],
      };
      if (dispatch && step.operation === 'issue') {
        const location = issue
          ? storyEvidenceLocation(issue.step)
          : {
              storyId: scene.storyRef,
              stepId: step.id,
              entityRef: step.evidenceRef,
            };
        observed.evidence = {
          location: { ...location, stepRef: ref },
          dependencies: issue ? storyEvidenceEdges(issue.step) : [],
          parentInstanceIds: dispatch.ok ? dispatch.instance.parentRefs : [],
          ...(dispatch.ok && { instanceId: dispatch.instance.instanceId }),
          ...(dispatch.ok &&
            dispatch.transitionedRequests.length && {
              requestTransitions: dispatch.transitionedRequests,
            }),
        };
      }
      if (dispatch && !dispatch.ok) {
        observed.gaps.push(`HTTP ${status}。${dispatch.message}`);
        if (dispatch.failedRuleRef)
          observed.rejectedByRuleRef = dispatch.failedRuleRef;
        if (options?.includeGapDetails)
          observed.gapDetails = { 0: dispatchGapDetail(dispatch) };
        const expected = step.expect?.['$.status'];
        if (expected !== undefined && expected !== status)
          observed.gaps.push('$.status 与填写的预期值不一致。');
      }
      observations.push(observed);
    },
  );
  const last = observations.at(-1);
  if (last)
    for (const gap of run.gaps)
      if (
        gap.sceneId &&
        gap.stepId &&
        canonicalStepRef(gap.sceneId, gap.stepId) === last.ref &&
        (!last.gaps.length || gap.code === 'assertion_failed')
      )
        last.gaps.push(gap.message);
  return observations;
}
