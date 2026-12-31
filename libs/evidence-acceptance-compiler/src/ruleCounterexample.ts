import { problemAssertions } from './problemAssertions.js';
import {
  storyExecutionIndex,
  storyTarget,
  type StoryExecutionPlan,
  type StoryExecutionRow,
} from '@evidence/model-core';
import { problemBody } from '@evidence/api/delivery';
import {
  readResponsePath,
  type AggregateResult,
  type DispatchResult,
} from '@evidence/fulfillment';
import {
  equalJsonData,
  ruleRejectionContract,
  type DomainModelDocument,
  type RuleCounterexample,
  type RuleRejectionContract,
  type StorySet,
} from '@evidence/schema';
import { compilerFail } from './storyCompiler.js';
import type { AcceptanceStep } from './types.js';

export interface RuleCase {
  ruleRef: string;
  example: RuleCounterexample;
  target: StoryExecutionRow;
  rejection: RuleRejectionContract;
}

export function ruleCases(
  model: DomainModelDocument,
  sources?: StorySet,
): RuleCase[] {
  return model.rules.flatMap(({ id, kind, counterexamples }) => {
    const rejection = ruleRejectionContract(kind);
    if (!rejection || !counterexamples) return [];
    return counterexamples.map((example) => {
      sources ??= storyExecutionIndex(model).sources;
      const target = storyTarget(
        model,
        example.storyId,
        example.atStepId,
        sources,
      );
      if (!target)
        return compilerFail(
          `${id}/${example.id}`,
          `unknown or ambiguous step '${example.atStepId}' in story '${example.storyId}'`,
        );
      return { ruleRef: id, example, target, rejection };
    });
  });
}

/** Calls supply the inputs of a bound template. A standalone case, in contrast,
 * belongs to its own root and must not be multiplied across callers. */
export function sceneRuleCases(
  plan: StoryExecutionPlan,
  rules: readonly RuleCase[],
  plans: ReadonlyMap<string, StoryExecutionPlan>,
): RuleCase[] {
  return rules.flatMap((rule) => {
    if (rule.target.rootId === plan.storyId) return [rule];
    const template = plans.get(rule.target.rootId)!;
    if (
      template.source.type === 'business_story' ||
      !Object.keys(template.source.inputs).length ||
      rule.target.storyId !== template.storyId
    )
      return [];
    return plan.rows.flatMap((target) =>
      target.storyId === template.storyId &&
      target.stepId === rule.target.stepId
        ? [{ ...rule, target }]
        : [],
    );
  });
}

const slug = (value: string) => encodeURIComponent(value).replace(/_/g, '%5F');

/** A counterexample proves the named rule rejects the write at the selected prefix. */
export function compileRuleRejection(
  { ruleRef, example, rejection }: RuleCase,
  source: AcceptanceStep,
  result: DispatchResult | AggregateResult,
) {
  const { status, code } = rejection;
  const ref = `${ruleRef}/${example.id}`;
  if (!source.route.responses.some((response) => response.status === status))
    compilerFail(ref, `status ${status} is not declared by ${source.route.id}`);
  if (result.ok)
    return compilerFail(ref, 'runtime accepted the counterexample');
  if (
    result.status !== status ||
    result.code !== code ||
    result.failedRuleRef !== ruleRef
  )
    compilerFail(
      ref,
      `runtime returned ${result.status} ${result.code}${result.failedRuleRef ? ` (${result.failedRuleRef})` : ''}, expected ${status} ${code} (${ruleRef})`,
    );
  if (example.expect) {
    const response = problemBody(
      result.status,
      result.code,
      source.route.path,
      {
        failedRuleRef: result.failedRuleRef,
        detail: 'message' in result ? result.message : undefined,
      },
    );
    for (const [path, expected] of Object.entries(example.expect))
      if (!equalJsonData(readResponsePath(response, path), expected))
        compilerFail(
          ref,
          `runtime response disagrees with assertion '${path}'`,
        );
  }
  return {
    id: `rule__${slug(ruleRef)}__${slug(example.id)}`,
    counterexample: {
      ruleRef,
      counterexampleId: example.id,
      title: example.title,
      sourceFlowId: example.storyId,
      sourceStepRef: source.ref,
    },
    status,
    assertions: {
      ...example.expect,
      ...problemAssertions({ ...rejection, failedRuleRef: ruleRef }),
    },
  };
}
