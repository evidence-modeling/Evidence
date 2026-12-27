import {
  indexStoryBindings,
  type DomainGraph,
  type RuleExecutionOutcome,
  type StoryBindingDiagnostic,
  type StoryCallFrame,
} from '@evidence/model-core';
import type { BoundStoryFlow, DeliveryRoute } from '@evidence/api/delivery';

export type StoryReadinessGapKind =
  | 'invalid_model_dependency'
  | 'missing_as_of'
  | 'unbound_route'
  | 'missing_causal_dependency'
  | 'missing_required_input'
  | 'missing_required_observation'
  | 'invalid_example_attribute'
  | 'unresolvable_derivation'
  | 'rule_failure';

export interface AcceptanceRuleFailure {
  ruleId: string;
  values?: { actual: unknown; expected: unknown };
}

export class AcceptanceCompileError extends Error {
  constructor(
    readonly ref: string,
    readonly reason: string,
    readonly kind: StoryReadinessGapKind,
    readonly fieldName?: string,
    readonly callStack?: readonly StoryCallFrame[],
    readonly ruleFailure?: AcceptanceRuleFailure,
    readonly bindingDiagnostic?: StoryBindingDiagnostic,
  ) {
    const calls = callStack
      ?.map(({ parentStoryId, slotStepId }) => `${parentStoryId}#${slotStepId}`)
      .join(' > ');
    super(`ACCEPTANCE_INVALID: ${ref}${calls ? ` (${calls})` : ''}: ${reason}`);
  }
}

export const compilerFail = (
  ref: string,
  message: string,
  kind: StoryReadinessGapKind = 'unbound_route',
  fieldName?: string,
): never => {
  throw new AcceptanceCompileError(ref, message, kind, fieldName);
};

interface StoryDiagnosisOptions {
  binding?: RuleExecutionOutcome['bindingError'];
  currentInstanceId?: string;
  unboundPathParameter?: string;
}
export type DiagnoseStoryStep = (
  ref: string,
  route: DeliveryRoute,
  options: StoryDiagnosisOptions,
) => StoryBindingDiagnostic | undefined;

export function createStoryDiagnostics(
  graph: DomainGraph,
  story: BoundStoryFlow,
  emitted: ReadonlyMap<string, string>,
): DiagnoseStoryStep {
  return (
    ref: string,
    route: DeliveryRoute,
    options: StoryDiagnosisOptions,
  ) => {
    if (!options.binding && !options.unboundPathParameter) return;
    const source = story.steps.find((step) => step.ref === ref)!.source;
    return indexStoryBindings(graph, {
      flowId: story.storyId,
      journey: story.journey,
      fixtures: story.fixtures,
      steps: story.steps.map(({ source }) => source),
    }).diagnose(source, { route, instances: emitted, ...options });
  };
}
