import {
  storyExecutionIndex,
  type DomainGraph,
  type StoryStateChangeObservation,
} from '@evidence/model-core';
import type {
  FulfillmentRuntime,
  RequestTransition,
} from '@evidence/fulfillment';
import {
  AcceptanceCompileError,
  compilerFail,
  type DiagnoseStoryStep,
} from './storyCompilationDiagnostics.js';
import type { StoryCase } from './storyCompilationLineage.js';
import { collectCapabilityStateChanges } from './storyStateChanges.js';
import type { AcceptanceStep } from './types.js';

type CapabilityResults = NonNullable<AcceptanceStep['capabilityResults']>;

export function createStoryDispatch(
  graph: DomainGraph,
  runtime: Pick<FulfillmentRuntime, 'dispatch'>,
  diagnose: DiagnoseStoryStep,
) {
  const forkRules = new Map(
    storyExecutionIndex(graph.document).issueStories.flatMap((story) =>
      story.forkedFrom?.triggerRuleRef
        ? [[story.id, story.forkedFrom.triggerRuleRef] as const]
        : [],
    ),
  );
  const checkedForks = new Set<string>();
  return (
    { ref, route, source: test }: StoryCase,
    instanceIdForWrite: string,
    parentInstanceIds: readonly string[],
    inputs: Record<string, unknown>,
    capabilityResults: CapabilityResults,
  ) => {
    const expectedBreachRuleRef =
      route.breachBranch && !checkedForks.has(test.storyId)
        ? forkRules.get(test.storyId)
        : undefined;
    if (route.breachBranch) checkedForks.add(test.storyId);
    const call = runtime.dispatch({
      entityRef: route.entityRef,
      routeId: route.id,
      actingRoleRef: test.actorRef,
      callerInputs: inputs,
      asOf: test.asOf,
      parentInstanceIds,
      injectedInstanceId: instanceIdForWrite,
      injectedCapabilityResults: capabilityResults,
      expectedBreachRuleRef,
    });
    if (!call.ok) {
      const ruleId =
        call.code !== 'state.conflict' ? call.failedRuleRef : undefined;
      const message = `Runtime rejected with ${call.status} ${call.code}: ${call.message}${ruleId ? ` (${call.ruleOutcomes.some(({ error }) => error) ? 'Rule evaluation failed' : 'Rule not satisfied'}: ${ruleId}; asOf ${test.asOf})` : ''}`;
      if (ruleId)
        throw new AcceptanceCompileError(
          ref,
          message,
          'rule_failure',
          undefined,
          undefined,
          { ruleId },
          diagnose(ref, route, {
            binding: call.ruleOutcomes.find(({ bindingError }) => bindingError)
              ?.bindingError,
            currentInstanceId: instanceIdForWrite,
          }),
        );
      return compilerFail(ref, message);
    }
    return call;
  };
}

export function createStoryStateChanges(graph: DomainGraph) {
  const stateChanges = new Map<string, StoryStateChangeObservation[]>();
  const requestProducers = new Map<
    string,
    { stepRef: string; entityRef: string }
  >();

  function collect(
    { ref, route }: StoryCase,
    upstreamRefs: readonly string[],
    clockTransitions: readonly RequestTransition[],
    transitionedRequests: readonly RequestTransition[],
    capabilityResults: CapabilityResults,
  ) {
    const changes: StoryStateChangeObservation[] = [];
    for (const [event, transitions] of [
      ['on_deadline', clockTransitions],
      ['on_emit', transitionedRequests],
    ] as const) {
      for (const transition of transitions) {
        const producer = requestProducers.get(transition.requestInstanceId);
        if (
          !producer ||
          (event === 'on_deadline' && !upstreamRefs.includes(producer.stepRef))
        )
          continue;
        changes.push({
          entityRef: producer.entityRef,
          instanceId: transition.requestInstanceId,
          field: 'requestState',
          before: transition.previousState,
          after: transition.nextState,
          source: {
            kind: 'offline-lifecycle',
            stepRef: ref,
            requestStepRef: producer.stepRef,
            event,
            ruleRefs: transition.matchedRuleRefs,
          },
        });
      }
    }
    if (route.method === 'POST')
      collectCapabilityStateChanges(
        graph,
        ref,
        route.capabilities,
        capabilityResults,
        changes,
      );
    if (changes.length) stateChanges.set(ref, changes);
  }

  return {
    stateChanges,
    recordProducer(instanceId: string, stepRef: string, entityRef: string) {
      requestProducers.set(instanceId, { stepRef, entityRef });
    },
    collect,
  };
}
