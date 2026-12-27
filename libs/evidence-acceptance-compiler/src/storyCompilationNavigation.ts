import {
  bindRuntimeHypermedia,
  type DeliveryRoute,
  type HypermediaGraph,
} from '@evidence/api/delivery';
import type {
  FulfillmentRuntime,
  RequestTransition,
} from '@evidence/fulfillment';
import { bindCompiledExample } from './compiledExamples.js';
import { requirementsOf } from './hypermediaRequirements.js';
import type { CaptureStoryValue } from './storyCompilationPaths.js';
import type { StoryCase } from './storyCompilationLineage.js';
import { requireHttpValues } from './storyCompilationValues.js';
import type { AcceptanceStep, CompiledExample } from './types.js';

type Provenance = NonNullable<AcceptanceStep['provenance']>;

export interface StoryNavigation {
  available: Map<string, HypermediaGraph>;
  bind(
    instanceId: string,
    route: DeliveryRoute,
    role: string,
    asOf: string,
  ): HypermediaGraph;
  discoverAction(
    item: StoryCase,
    upstream: readonly StoryCase[],
    provenance: Provenance,
    steps: ReadonlyMap<string, AcceptanceStep>,
  ): {
    discovered: AcceptanceStep['navigation'] | undefined;
    hasReader: boolean;
  };
  appendFollowUps(
    item: StoryCase,
    instanceId: string | undefined,
    transitionedRequests: readonly RequestTransition[],
    provenance: Provenance,
  ): void;
}

interface StoryRoutes {
  readonly routes: readonly DeliveryRoute[];
  readonly readRoutes: ReadonlyMap<string, DeliveryRoute>;
  navigationOf(routeId: string): HypermediaGraph;
  responseSchemaOf(entityKey: string): string | undefined;
}

export function createStoryNavigation(
  runtime: FulfillmentRuntime,
  { navigationOf, routes, readRoutes, responseSchemaOf }: StoryRoutes,
  orderedSteps: AcceptanceStep[],
  examples: Map<string, CompiledExample>,
  emitted: Map<string, string>,
  capture: CaptureStoryValue,
): StoryNavigation {
  const available = new Map<string, HypermediaGraph>();
  const bind = (
    instanceId: string,
    route: DeliveryRoute,
    role: string,
    asOf: string,
  ) =>
    bindRuntimeHypermedia(
      navigationOf(route.id),
      runtime,
      instanceId,
      role,
      asOf,
      { route, routes },
    );
  const observe = (
    producer: AcceptanceStep,
    route: DeliveryRoute,
    instanceId: string,
    role: string,
    asOf: string,
    ref: string,
    dependencies: readonly string[],
    provenance: NonNullable<AcceptanceStep['provenance']>,
    assertions: Record<string, unknown> = {},
  ): AcceptanceStep => {
    const navigation = bind(instanceId, route, role, asOf);
    const responseSchemaRef = responseSchemaOf(route.entityKey);
    const step: AcceptanceStep = {
      ref,
      contextRef: route.contextRef,
      route,
      provenance: { purpose: 'follow-up', ...provenance },
      navigation: { kind: 'follow-location', fromStepRef: producer.ref },
      dependencies: [...new Set([...dependencies, producer.ref])],
      actingRoleRef: role,
      asOf,
      status: 200,
      ...requirementsOf(navigation, navigationOf(route.id).affordances),
      ...(responseSchemaRef !== undefined && { responseSchemaRef }),
      inputs: {},
      assertions,
      parameters: {},
      captures: {},
    };
    for (const [, name] of route.path.matchAll(/\{([^{}]+)\}/g)) {
      if (route.parameterEntityRefs[name!] === route.entityRef)
        step.parameters[name!] = capture(producer, '$.id');
    }
    const { values, requestState } = runtime.get(instanceId)!;
    requireHttpValues(producer.ref, values, route.outputFields, 'response');
    bindCompiledExample(
      examples,
      step,
      requestState ? { ...values, requestState } : values,
    );
    emitted.set(ref, instanceId);
    available.set(ref, navigation);
    orderedSteps.push(step);
    return step;
  };

  function discoverAction(
    { ref, route, source: test, dependencies }: StoryCase,
    upstream: readonly StoryCase[],
    provenance: Provenance,
    steps: ReadonlyMap<string, AcceptanceStep>,
  ) {
    let discovered: AcceptanceStep['navigation'] | undefined;
    const actionOf = (navigation: HypermediaGraph | undefined) =>
      navigation?.affordances.find(
        ({ targetRouteId }) => targetRouteId === route.id,
      );
    const sources = upstream.toSorted(
      (a, b) =>
        Number(dependencies.includes(b.ref)) -
        Number(dependencies.includes(a.ref)),
    );
    const reuse = sources.find((source) => {
      const parent = emitted.get(source.ref);
      const advertised = actionOf(available.get(source.ref));
      return (
        source.source.actorRef === test.actorRef &&
        parent &&
        advertised &&
        actionOf(bind(parent, source.route, test.actorRef, test.asOf))
          ?.target === advertised.target
      );
    });
    let hasReader = false;
    if (reuse) {
      discovered = {
        kind: 'follow-hal',
        fromStepRef: reuse.ref,
        rel: actionOf(available.get(reuse.ref))!.rel,
      };
    } else {
      for (const source of sources) {
        const producer = steps.get(source.ref)!;
        const detail = readRoutes.get(source.route.entityRef);
        const parent = emitted.get(source.ref);
        if (
          !producer.requiresLocation ||
          !detail ||
          !parent ||
          !canRead(detail, test.actorRef)
        )
          continue;
        if (!actionOf(navigationOf(detail.id))) continue;
        hasReader = true;
        const action = actionOf(bind(parent, detail, test.actorRef, test.asOf));
        if (!action) continue;
        const state = runtime.get(parent)?.requestState;
        const discovery = observe(
          producer,
          detail,
          parent,
          test.actorRef,
          test.asOf,
          `${ref}#discover`,
          dependencies,
          { ...provenance, purpose: 'discovery' },
          state ? { '$.requestState': state } : {},
        );
        discovered = {
          kind: 'follow-hal',
          fromStepRef: discovery.ref,
          rel: action.rel,
        };
        break;
      }
    }
    return { discovered, hasReader };
  }

  function appendFollowUps(
    { ref, route, source: test }: StoryCase,
    instanceId: string | undefined,
    transitionedRequests: readonly RequestTransition[],
    provenance: Provenance,
  ) {
    if (route.breachBranch && route.method === 'POST') {
      const parent =
        instanceId &&
        runtime
          .get(instanceId)
          ?.parentRefs.find(
            (id) =>
              runtime.get(id)?.entityRef ===
              route.breachBranch!.breachedRequestRef,
          );
      const producer =
        parent &&
        orderedSteps.find(
          (prior) =>
            prior.requiresLocation && emitted.get(prior.ref) === parent,
        );
      const detail = readRoutes.get(route.breachBranch.breachedRequestRef);
      if (producer && parent && detail && canRead(detail, test.actorRef))
        observe(
          producer,
          detail,
          parent,
          test.actorRef,
          test.asOf,
          `${ref}#remedies`,
          [ref],
          provenance,
          { '$.requestState': 'breached' },
        );
    }
    for (const transition of transitionedRequests) {
      if (transition.nextState !== 'completed') continue;
      const parent = transition.requestInstanceId;
      const producer = orderedSteps.find(
        (prior) => prior.requiresLocation && emitted.get(prior.ref) === parent,
      );
      const detail = producer && readRoutes.get(producer.route.entityRef);
      if (!producer || !detail) continue;
      const role = [test.actorRef, producer.actingRoleRef].find((role) =>
        canRead(detail, role),
      );
      if (!role) continue;
      observe(
        producer,
        detail,
        parent,
        role,
        test.asOf,
        `${ref}#completed-${producer.ref}`,
        [ref],
        provenance,
        { '$.requestState': 'completed' },
      );
    }
  }

  return { available, bind, discoverAction, appendFollowUps };
}

const canRead = (route: DeliveryRoute, role: string) =>
  route.allowedPartyRoleRefs.length === 0 ||
  route.allowedPartyRoleRefs.includes(role);
