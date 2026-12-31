import type { WorkspaceAcceptanceConfig } from '@evidence/delivery-contracts';
import type {
  DomainGraph,
  StoryStateChangeObservation,
} from '@evidence/model-core';
import {
  exampleCapabilityResults,
  type FulfillmentRuntime,
  type RequestTransition,
} from '@evidence/fulfillment';
import type {
  BoundStoryFlow,
  DeliveryRoute,
  HypermediaGraph,
} from '@evidence/api/delivery';
import { requirementsOf } from './hypermediaRequirements.js';
import { bindCompiledExample } from './compiledExamples.js';
import {
  AcceptanceCompileError,
  compilerFail,
  createStoryDiagnostics,
} from './storyCompilationDiagnostics.js';
import {
  compileFixtureReads,
  compileStorySeeds,
} from './storyCompilationFixtures.js';
import {
  createStoryDispatch,
  createStoryStateChanges,
} from './storyCompilationLifecycle.js';
import {
  createStoryLineage,
  indexStoryCases,
} from './storyCompilationLineage.js';
import { createStoryNavigation } from './storyCompilationNavigation.js';
import { bindStoryPath, captureStoryValues } from './storyCompilationPaths.js';
import { compileStoryPolling } from './storyCompilationPolling.js';
import {
  deriveStoryRequest,
  hasRepresentation,
  prepareStoryValues,
  requireHttpValues,
} from './storyCompilationValues.js';
import type {
  AcceptanceFlow,
  AcceptanceStep,
  CompiledExample,
  HypermediaRequirements,
  RuleObserver,
} from './types.js';

export {
  AcceptanceCompileError,
  compilerFail,
  type AcceptanceRuleFailure,
  type StoryReadinessGapKind,
} from './storyCompilationDiagnostics.js';
export { acceptanceDependenciesOf } from './storyCompilationLineage.js';
export {
  resolveDerivationRule,
  storyStepValueGap,
  storyStepValueIssues,
} from './storyCompilationValues.js';

export function projectStory(...args: Parameters<typeof projectStoryInternal>) {
  try {
    return projectStoryInternal(...args);
  } catch (error) {
    if (error instanceof AcceptanceCompileError) {
      const calls = args[1].steps.find(
        ({ ref }) => ref === error.ref,
      )?.callStack;
      if (calls)
        throw new AcceptanceCompileError(
          error.ref,
          error.reason,
          error.kind,
          error.fieldName,
          calls,
          error.ruleFailure,
          error.bindingDiagnostic,
        );
    }
    throw error;
  }
}

function projectStoryInternal(
  graph: DomainGraph,
  story: BoundStoryFlow,
  runtime: FulfillmentRuntime,
  tags: readonly string[] | undefined,
  responseSchemaOf: (entityKey: string) => string | undefined,
  navigationOf: (routeId: string) => HypermediaGraph,
  routes: readonly DeliveryRoute[],
  readRoutes: ReadonlyMap<string, DeliveryRoute>,
  seedRoutes: ReadonlyMap<string, DeliveryRoute>,
  asyncPoll: WorkspaceAcceptanceConfig['asyncPoll'],
  includeStoryStateChanges = false,
  observeRules?: RuleObserver,
): {
  flow: AcceptanceFlow;
  examples: ReadonlyMap<string, CompiledExample>;
  stateChanges?: ReadonlyMap<string, readonly StoryStateChangeObservation[]>;
} {
  const examples = new Map<string, CompiledExample>();
  const changes = includeStoryStateChanges
    ? createStoryStateChanges(graph)
    : undefined;
  const cases = indexStoryCases(story.steps);
  const lineage = createStoryLineage(cases);
  const { ancestors, emitted, facts, seeds } = lineage;
  const steps = new Map<string, AcceptanceStep>();
  const flow: AcceptanceFlow = {
    id: story.storyId,
    origin: 'authored',
    storyKind: story.kind,
    tier: 'happy',
    primaryContextRef: story.primaryContextRef,
    ...(story.forkedFrom && { parentFlowId: story.forkedFrom.storyId }),
    ...(tags && { tags: [...tags] }),
    domainSeeds: [],
    steps: [],
  };
  const capture = captureStoryValues(flow.steps);
  const diagnose = createStoryDiagnostics(graph, story, emitted);
  const appendStep = (step: AcceptanceStep): void => {
    steps.set(step.ref, step);
    flow.steps.push(step);
  };

  const fixtureOrigins = compileStorySeeds(story, runtime, seedRoutes, lineage);
  flow.domainSeeds = [...seeds.values()];
  compileFixtureReads(
    flow.domainSeeds,
    fixtureOrigins,
    lineage,
    readRoutes,
    responseSchemaOf,
    examples,
    appendStep,
    capture,
  );

  const { available, bind, discoverAction, appendFollowUps } =
    createStoryNavigation(
      runtime,
      { navigationOf, routes, readRoutes, responseSchemaOf },
      flow.steps,
      examples,
      emitted,
      capture,
    );
  const dispatch = createStoryDispatch(graph, runtime, diagnose);
  const pollRequirements = new Map<string, HypermediaRequirements>();
  for (const item of cases.values()) {
    const { ref, route, source: test, status, dependencies } = item;
    const provenance = {
      kind: 'story' as const,
      storyId: test.storyId,
      stepRef: test.id,
      sourceKind: test.origin,
      rootStoryId: story.composed ? story.storyId : undefined,
      prerequisiteAlias: test.prerequisiteAlias,
      callStack: test.callStack,
    };
    const prepared = prepareStoryValues(graph, item);
    const { values, instanceIdForWrite, generatedId } = prepared;
    const upstreamRefs = ancestors(dependencies);
    const upstream = upstreamRefs.flatMap((ref) => cases.get(ref) ?? []);
    const parentInstanceIds = dependencies.flatMap(
      (ref) => emitted.get(ref) ?? [],
    );
    const causalFacts = lineage.causalFacts(
      route,
      test.values,
      parentInstanceIds,
    );
    const { inputs, assertions } = deriveStoryRequest(
      graph,
      item,
      prepared,
      causalFacts,
      diagnose,
    );
    const clockTransitions = runtime.advanceClock(test.asOf);
    let instanceId = parentInstanceIds.find(
      (id) => runtime.get(id)?.entityRef === route.entityRef,
    );
    const capabilityResults = exampleCapabilityResults(
      route.capabilities,
      values,
    );
    let discovered: AcceptanceStep['navigation'] | undefined;
    let transitionedRequests: RequestTransition[] = [];
    if (route.method === 'POST') {
      const discovery = discoverAction(item, upstream, provenance, steps);
      discovered = discovery.discovered;
      const call = dispatch(
        item,
        instanceIdForWrite,
        parentInstanceIds,
        inputs,
        capabilityResults,
      );
      // An ingress without a readable owner (for example a delegated callback)
      // is an explicit entry. An advertised transition must never fall back to it.
      if (discovery.hasReader && !discovered)
        compilerFail(
          ref,
          `no ready HAL action for ${route.id} on an authorized predecessor`,
        );
      instanceId = call.instance.instanceId;
      if (call.instance.requestState)
        changes?.recordProducer(instanceId, ref, route.entityRef);
      transitionedRequests = call.transitionedRequests;
      observeRules?.(story.storyId, ref, call.ruleOutcomes, clockTransitions);
    } else if (clockTransitions.length) {
      observeRules?.(story.storyId, ref, [], clockTransitions);
    }
    changes?.collect(
      item,
      upstreamRefs,
      clockTransitions,
      transitionedRequests,
      capabilityResults,
    );
    const possible = navigationOf(route.id);
    const navigation = instanceId
      ? bind(instanceId, route, test.actorRef, test.asOf)
      : { links: [], affordances: [] };
    const detail = readRoutes.get(route.entityRef);
    if (status === 202 && instanceId && detail)
      pollRequirements.set(
        ref,
        requirementsOf(bind(instanceId, detail, test.actorRef, test.asOf)),
      );
    available.set(ref, navigation);
    if (instanceId) emitted.set(ref, instanceId);
    const responseSchemaRef = responseSchemaOf(route.entityKey);
    const step: AcceptanceStep = {
      ref,
      provenance,
      ...(test.instanceLabel && { instanceLabel: test.instanceLabel }),
      contextRef: route.contextRef,

      route,
      navigation: discovered ?? { kind: 'entry', path: route.path },
      dependencies:
        discovered?.kind === 'follow-hal' &&
        !dependencies.includes(discovered.fromStepRef)
          ? [...dependencies, discovered.fromStepRef]
          : dependencies,
      asOf: test.asOf,
      actingRoleRef: test.actorRef,
      status,
      ...((status === 201 || status === 202) && { requiresLocation: true }),
      ...(generatedId !== undefined && { generatedId }),
      ...(hasRepresentation(status)
        ? requirementsOf(navigation, possible.affordances)
        : { requiredLinkRels: [] }),
      inputs,
      assertions,
      ...(route.capabilities.length > 0 && { capabilityResults }),
      ...(responseSchemaRef !== undefined && { responseSchemaRef }),
      parameters: {},
      captures: {},
    };
    bindStoryPath(
      step,
      item,
      upstreamRefs,
      upstream,
      lineage,
      steps,
      available,
      capture,
      diagnose,
    );
    const representation = instanceId ? runtime.get(instanceId) : undefined;
    // A read aliases an existing instance; it must not replace the emitted fact.
    const merged = { ...representation?.values, ...values };
    if (hasRepresentation(status)) {
      requireHttpValues(ref, merged, route.outputFields, 'response');
      bindCompiledExample(
        examples,
        step,
        representation?.requestState
          ? { ...merged, requestState: representation.requestState }
          : merged,
      );
    }
    if (representation && route.method === 'POST')
      facts.set(representation.instanceId, {
        instanceId: representation.instanceId,
        entityRef: representation.entityRef,
        parentRefs: representation.parentRefs,
        values: merged,
        order: facts.size,
      });
    appendStep(step);
    appendFollowUps(item, instanceId, transitionedRequests, provenance);
  }
  compileStoryPolling(
    flow.steps,
    lineage,
    readRoutes,
    navigationOf,
    asyncPoll,
    pollRequirements,
    capture,
  );
  const stateChanges = changes?.stateChanges;
  return { flow, examples, ...(stateChanges?.size && { stateChanges }) };
}
