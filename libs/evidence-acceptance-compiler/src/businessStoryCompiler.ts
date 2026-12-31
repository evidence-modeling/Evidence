import {
  allowedCallerRoleRefs,
  bindDomainOperation,
  SHARED_REQUEST_IDS,
  type DeliveryRoute,
  type HypermediaGraph,
} from '@evidence/api/delivery';
import { isProblemCode, problemTypeUri } from '@evidence/delivery-contracts';
import {
  rehearsePlan,
  type RehearsalSeed,
  type StoryRehearsalOptions,
} from '@evidence/fulfillment';
import {
  aggregateTree,
  type BusinessStoryInstance,
  type BusinessStoryStepContext,
  type StoryExecutionPlan,
} from '@evidence/model-core';
import type { DomainModelDocument, StorySet } from '@evidence/schema';
import { copyAcceptancePrefix } from './acceptancePrefix.js';
import { hasStrongDomainETag } from './domainStoryCompiler.js';
import { bindCompiledExample } from './compiledExamples.js';
import { requirementsOf } from './hypermediaRequirements.js';
import { derivedNegativeContract } from './negativeContracts.js';
import { expandPath } from './pathValues.js';
import { problemAssertions } from './problemAssertions.js';
import { compileRuleRejection, type RuleCase } from './ruleCounterexample.js';
import { sceneCounterexamples } from './sceneCounterexamples.js';
import { compilerFail } from './storyCompilationDiagnostics.js';
import {
  createStoryLineage,
  type StoryCase,
} from './storyCompilationLineage.js';
import {
  createStoryNavigation,
  type StoryNavigation,
} from './storyCompilationNavigation.js';
import { captureStoryValues } from './storyCompilationPaths.js';
import { compileStoryPolling } from './storyCompilationPolling.js';
import {
  applyStoryExpectations,
  fieldPath,
  requireHttpValues,
} from './storyCompilationValues.js';
import type { StoryReadinessReport } from './storyReadiness.js';
import type {
  AcceptanceExecutionPolicy,
  AcceptanceFlow,
  AcceptanceStep,
  AcceptanceStepOrigin,
  CompiledExample,
  DomainSeed,
  HypermediaRequirements,
} from './types.js';

type Source = StorySet[keyof StorySet][number];
type Observer = NonNullable<StoryRehearsalOptions['onStep']>;
type Producer = AcceptanceStep | DomainSeed;

export interface StoryExecutionInputs {
  storyInputs?: Readonly<
    Record<string, Readonly<Record<string, RehearsalSeed>>>
  >;
  authorizeEntitlement?: StoryRehearsalOptions['authorizeEntitlement'];
}

interface SceneCompilation {
  model: DomainModelDocument;
  set: StorySet;
  routes: readonly DeliveryRoute[];
  readRoutes: ReadonlyMap<string, DeliveryRoute>;
  queries: ReadonlyMap<string, DeliveryRoute>;
  responseSchemaOf: (key: string) => string | undefined;
  navigationOf: (id: string) => HypermediaGraph;
  asyncPoll: AcceptanceExecutionPolicy['acceptance']['asyncPoll'];
  examples: Map<string, CompiledExample>;
  negative: boolean;
  sceneRules: readonly RuleCase[];
}

function missingInputs(
  story: Source,
  set: StorySet,
  message: string,
): StoryReadinessReport {
  const scenes =
    story.type === 'business_story'
      ? story.scenes.flatMap((scene) => {
          if (scene.kind === 'narrative') return [];
          const systems =
            scene.kind === 'domain'
              ? set.domainStories
              : set.fulfillmentStories;
          return [
            {
              id: scene.id,
              story: systems.find((s) => s.id === scene.storyRef)!,
            },
          ];
        })
      : [{ id: story.id, story }];
  const items = scenes.flatMap(({ id, story }) =>
    story.steps.map((step) => ({ id, step })),
  );
  const frontier =
    gap.sceneId === undefined
      ? 0
      : items.findIndex(
          ({ id, step }) => id === gap.sceneId && step.id === gap.stepId,
        );
  if (frontier < 0) return compilerFail(story.id, gap.message);
  return {
    storyId: story.id,
    ...(story.type !== 'business_story' && { template: true }),
    totalSteps: items.length,
    compiledPrefixLength: 0,
    fullyReady: false,
    modelingReadyPrefixLength: items.length,
    frontierCategory: 'example',
    frontierStepId: items[0]!.step.id,
    frontierStepSequence: 1,
    frontierStepId: items[frontier]!.step.id,
    steps: items.map(({ id, step }, index) => ({
      stepKey: `${id}#${step.id}`,
      stepId: step.id,
      stepSequence: index + 1,
      status: index === 0 ? 'frontier' : 'waiting_upstream',
      ownGaps: index
        ? []
        : [
            {
              storyId: story.id,
              stepId: step.id,
              stepSequence: 1,
              entityId: 'entityRef' in step ? step.entityRef : step.evidenceRef,
              kind: 'missing_required_input',
              category: 'example',
              message,
            },
          ],
                stepId: step.id,
                entityId:
                  'entityRef' in step ? step.entityRef : step.evidenceRef,
    })),
  };
}

function observedAssertions(
  ref: string,
  route: DeliveryRoute,
  result: Parameters<Observer>[1],
  expected: BusinessStoryStepContext['step']['expect'],
) {
  const assertions: Record<string, unknown> = {};
  if (result && 'kind' in result) {
    const code = result.data?.code;
    if (!isProblemCode(code))
      return compilerFail(ref, 'Missing observed rejection code');
    assertions['$.status'] = result.status;
    assertions['$.code'] = code;
    assertions['$.type'] = problemTypeUri(code);
    if (result.data?.failedRuleRef)
      assertions['$.failedRuleRef'] = result.data.failedRuleRef;
  } else if (result && 'id' in result) {
    for (const [name, value] of Object.entries(result.data ?? {}))
      assertions[fieldPath(name)] = value;
    if (route.outputFields.some((field) => field.name === 'id'))
      assertions[fieldPath('id')] = result.id;
  } else if (result && route.pagination?.style !== 'cursor') {
    assertions['$.total'] = result.length;
  }
  return applyStoryExpectations(
    ref,
    route,
    result && 'kind' in result ? result.status : 200,
    expected,
    assertions,
  );
}

/** Reuse the same isolated aggregate store and fulfillment ledger as rehearsal.
 * Instance IDs select earlier occurrences, never the last occurrence of a type. */
export function compileSceneFlow(
  plan: StoryExecutionPlan,
  {
    model,
    set,
    routes,
    readRoutes,
    queries,
    navigationOf,
    responseSchemaOf,
    asyncPoll,
    examples,
    negative,
    sceneRules,
  }: SceneCompilation,
  inputs?: Readonly<Record<string, RehearsalSeed>>,
  authorizeEntitlement?: StoryRehearsalOptions['authorizeEntitlement'],
): {
  flow?: AcceptanceFlow;
  readiness?: StoryReadinessReport;
  denials?: AcceptanceFlow[];
} {
  const { source, rows } = plan;
  if (plan.diagnostics.length)
    return compilerFail(source.id, plan.diagnostics[0]!.message);
  let position = 0;
  const business = source.type === 'business_story';
  const steps: AcceptanceStep[] = [];
  const cases = new Map<string, StoryCase>();
  const lineage = createStoryLineage(cases);
  const capture = captureStoryValues(steps);
  const flow: AcceptanceFlow = {
    id: source.id,
    origin: 'authored',
    storyKind:
      source.type === 'fulfillment_story'
        ? (source.kind ?? 'primary')
        : 'primary',
    tier: 'happy',
    tags: source.tags,
    domainSeeds: [],
    steps,
  };
  const byRef = new Map<string, AcceptanceStep>();
  const byInstance = new Map<string, Producer>();
  const versions = new Map<string, string>();
  const roots = new Map<string, string>();
  const parents = new Map<string, string>();
  const probes = sceneRules.length
    ? sceneCounterexamples(
        plan,
        sceneRules,
        steps,
        lineage,
        byInstance,
        capture,
        roots,
        parents,
        operationOf,
      )
    : undefined;
  const owners = new Map<string, string>();
  const pollRequirements = new Map<string, HypermediaRequirements>();
  const denied = new Map<AcceptanceStep, readonly string[]>();
  let navigation: StoryNavigation | undefined;
  let discovery:
    | { discovered?: AcceptanceStep['navigation']; hasReader: boolean }
    | undefined;
  const refOf = ({ scene, step }: BusinessStoryStepContext) => {
    const row = rows[position];
    if (row?.ref !== `${scene.id}#${step.id}`)
      return compilerFail(
        source.id,
        `Unexpected story occurrence '${scene.id}#${step.id}'`,
      );
    return business ? row.instanceId : row.ref;
  };
  let templates: ReadonlyMap<string, string>;
  const onPrepared: StoryRehearsalOptions['onPrepared'] = (
    supplied,
    templateIds,
    runtime,
  ) => {
    templates = templateIds;
    probes?.checkpoint(runtime);
    if (!supplied || !Object.keys(supplied).length) return;
    const aggregates = aggregateTree(model);
    const byId = new Map(
      Object.entries(supplied).map(([name, seed]) => [seed.id, { name, seed }]),
    );
    function add(id: string): Producer {
      const existing = byInstance.get(id);
      if (existing) return existing;
      const { name, seed } =
        byId.get(id) ?? compilerFail(source.id, `Missing input '${id}'`);
      const ref = `${source.id}#input.${name}`;
      const upstream =
        seed.evidence?.parentRefs ?? (seed.parentId ? [seed.parentId] : []);
      const dependsOn = upstream.map((parent) => add(parent).ref);
      const route = seed.evidence ? undefined : readRoutes.get(seed.type);
      const parameters = new Map<string, string>();
      for (const [key, entity] of Object.entries(
        route?.parameterEntityRefs ?? {},
      )) {
        let current: RehearsalSeed | undefined = seed;
        while (current && current.type !== entity)
          current = current.parentId
            ? byId.get(current.parentId)?.seed
            : undefined;
        if (current) parameters.set(key, current.id);
      }
      const item: DomainSeed = {
        ref,
        entityRef: seed.type,
        dependsOn,
        captures: {},
        ...(seed.owner && { owner: seed.owner }),
        ...(aggregates.has(seed.type) && { aggregate: true }),
        ...(seed.evidence && {
          evidence: {
            ...seed.evidence,
            parentRefs: [...seed.evidence.parentRefs],
            matchedRuleRefs: seed.evidence.matchedRuleRefs && [
              ...seed.evidence.matchedRuleRefs,
            ],
          },
        }),
        path: route ? expandPath(route.path, parameters) : null,
        values: { ...seed.data, id: seed.id },
      };
      lineage.seeds.set(ref, item);
      lineage.emitted.set(ref, id);
      byInstance.set(id, item);
      roots.set(id, seed.parentId ? roots.get(seed.parentId)! : id);
      if (seed.owner) owners.set(id, seed.owner);
      if (seed.parentId) parents.set(id, seed.parentId);
      return item;
    }
    for (const id of byId.keys()) add(id);
    flow.domainSeeds = [...lineage.seeds.values()];
  };
  function operationOf(
    { scene, step }: BusinessStoryStepContext,
    commandRouteId?: string,
  ) {
    const storyId = templates.get(scene.story.id) ?? scene.story.id;
    const domain =
      'entityRef' in step && model.domainStories?.find((s) => s.id === storyId);
    const operation = domain && domain.steps.find((s) => s.id === step.id);
    if (domain && operation)
      return bindDomainOperation(model, routes, domain, operation);
    return commandRouteId
      ? routes.find(({ id }) => id === commandRouteId)
      : queries.get(`${storyId}#${step.id}`);
  }
  const beforeIssue: StoryRehearsalOptions['beforeIssue'] = (
    context,
    command,
    runtime,
    delivery,
  ) => {
    const ref = refOf(context);
    const route =
      routes.find(({ id }) => id === command.routeId) ??
      compilerFail(ref, 'Missing selected issue operation');
    navigation ??= createStoryNavigation(
      runtime,
      { routes, readRoutes, navigationOf, responseSchemaOf },
      steps,
      examples,
      lineage.emitted,
      capture,
    );
    const dependencies = command.parentInstanceIds.flatMap(
      (id) => byInstance.get(id)?.ref ?? [],
    );
    const upstream = lineage.ancestors(dependencies).flatMap((key) => {
      const item = cases.get(key);
      return item && !item.route.domainWrite && item.route.method === 'POST'
        ? [item]
        : [];
    });
    const { step } = context;
    const origin: AcceptanceStepOrigin = {
      kind: 'story',
      storyId: rows[position]!.storyId,
      stepRef: rows[position]!.stepId,
      ...(business && { journeyId: source.id }),
    };
    discovery = navigation.discoverAction(
      {
        ref,
        route,
        dependencies,
        status: 0,
        source: {
          id: step.id,
          actorRef: step.actorRef,
          asOf: command.asOf!,
          storyId: origin.storyId,
          values: command.callerInputs,
          origin: 'local',
        },
      },
      upstream,
      origin,
      byRef,
    );
    probes?.probe(ref, context, command, runtime, delivery, route);
  };
  const onStep: Observer = (context, result, observation) => {
    const { step, target, parent, uses, entitlement, pathParameters, basedOn } =
      context;
    const { effects, issue } = observation;
    const { command } = effects;
    const ref = refOf(context);
    const query = step.operation === 'read' || step.operation === 'list';
    const domain = 'entityRef' in step;
    const route =
      operationOf(context, command?.routeId) ??
      compilerFail(ref, 'Missing selected story operation');
    const status =
      result && 'kind' in result ? result.status : (effects.status ?? 200);
    if (effects.actor === '' && route.requiresAuth !== false)
      return compilerFail(
        ref,
        `Missing unambiguous actor for ${step.actorRef}`,
      );
    const instance = result && 'id' in result ? result : undefined;
    const created = instance && (status === 201 || status === 202);
    if (
      status < 400 &&
      !query &&
      !allowedCallerRoleRefs(route).includes(step.actorRef)
    )
      return compilerFail(ref, `Role cannot call ${route.id}`);
    if (status === 202 && !readRoutes.has(route.entityRef))
      return compilerFail(ref, 'Accepted request needs a detail route');
    if (
      command &&
      status < 400 &&
      discovery?.hasReader &&
      !discovery.discovered
    )
      return compilerFail(ref, `No ready HAL action for ${route.id}`);
    const producer = ({ id }: BusinessStoryInstance) =>
      byInstance.get(id) ?? compilerFail(ref, `Unbound instance '${id}'`);
    const dependencies = new Set<string>();
    for (const item of [
      target,
      parent,
      entitlement,
      ...(basedOn ?? []),
      ...Object.values(uses ?? {}),
      ...Object.values(pathParameters ?? {}).map(({ instance }) => instance),
    ])
      if (item) dependencies.add(producer(item).ref);
    const carrier = target ?? parent;
    const rootId = carrier && (roots.get(carrier.id) ?? carrier.id);
    const previous = rootId ? versions.get(rootId) : undefined;
    const strong =
      domain &&
      hasStrongDomainETag(
        route,
        step.actorRef,
        !rootId || owners.get(rootId) === effects.actor,
      );
    if (domain && previous) dependencies.add(previous);
    const causal = [...dependencies];
    const upstream = lineage.ancestors(causal);
    const parameters: Record<string, string> = {};
    for (const [, name] of route.path.matchAll(/\{([^{}]+)\}/g)) {
      const explicit = pathParameters?.[name!];
      const owner = route.parameterEntityRefs[name!];
      const candidates = new Map<string, Producer>();
      for (const key of upstream) {
        if (lineage.entityOf(key) !== owner) continue;
        const id = lineage.emitted.get(key);
        if (id) candidates.set(id, byInstance.get(id)!);
      }
      let address = carrier?.id;
      while (
        address &&
        lineage.entityOf(byInstance.get(address)!.ref) !== owner
      )
        address = parents.get(address);
      const from = explicit
        ? producer(explicit.instance)
        : address
          ? byInstance.get(address)
          : candidates.size === 1
            ? candidates.values().next().value
            : undefined;
      if (!from)
        return compilerFail(ref, `Missing unique resource for ${name}`);
      parameters[name!] = capture(from, explicit?.jsonpath ?? '$.id');
      dependencies.add(from.ref);
    }
    const asOf = effects.asOf!;
    const author = issue?.step;
    const provenance: AcceptanceStepOrigin = {
      kind: query ? 'read' : domain ? 'aggregate' : 'story',
      storyId: rows[position]!.storyId,
      stepRef: rows[position]!.stepId,
      ...(author && {
        sourceKind: author.origin,
        callStack: author.callStack,
        prerequisiteAlias: author.prerequisiteAlias,
      }),
      ...(business && { journeyId: source.id }),
    };
    const suffix = query
      ? new URLSearchParams(
          Object.entries(step.queryParams ?? {}).map(
            ([key, value]): [string, string] => [key, String(value)],
          ),
        ).toString()
      : '';
    const path = suffix ? `${route.path}?${suffix}` : route.path;
    let navigationStep: AcceptanceStep['navigation'] = { kind: 'entry', path };
    if (command && discovery?.discovered) navigationStep = discovery.discovered;
    if (query && step.halRel && carrier && !suffix)
      navigationStep = {
        kind: 'follow-hal',
        fromStepRef: producer(carrier).ref,
        rel: step.halRel,
      };
    if (navigationStep.kind !== 'entry')
      dependencies.add(navigationStep.fromStepRef);
    const assertions = observedAssertions(ref, route, result, step.expect);
    let inputs = command?.callerInputs ?? effects.domainInputs ?? {};
    if (
      command &&
      route.requestRefs &&
      !Object.hasOwn(inputs, SHARED_REQUEST_IDS)
    ) {
      // A confirmation can cite another confirmation (e.g. receipt of payment).
      // Stop at the nearest matching request on each branch, not every past bill.
      const pending = new Set(command.parentInstanceIds);
      const ids: string[] = [];
      for (const id of pending) {
        const fact = observation.runtime.get(id);
        if (!fact) continue;
        if (route.requestRefs.includes(fact.entityRef)) {
          ids.push(id);
          dependencies.add(producer({ id, type: fact.entityRef }).ref);
        } else if (
          fact.emittedAt !== undefined &&
          fact.requestState === undefined
        ) {
          for (const parent of fact.parentRefs) pending.add(parent);
        }
      }
      if (!ids.length)
        return compilerFail(
          ref,
          'Missing request instances for shared confirmation',
        );
      inputs = { ...inputs, [SHARED_REQUEST_IDS]: ids };
    }
    if (status < 400) {
      requireHttpValues(ref, inputs, route.fields, 'request');
      if (instance?.data)
        requireHttpValues(ref, instance.data, route.outputFields, 'response');
    }
    const item: AcceptanceStep = {
      ref,
      route,
      provenance,
      asOf,
      status,
      parameters,
      inputs,
      assertions,
      contextRef: route.contextRef,
      navigation: navigationStep,
      dependencies: [...dependencies],
      actingRoleRef: step.actorRef,
      captures: {},
      requiredLinkRels: status < 300 && status !== 204 ? ['self'] : [],
      ...(command?.basedOn?.length && {
        basedOn: (basedOn ?? []).map((item) => producer(item).ref),
      }),
      ...(entitlement && { entitlementRef: producer(entitlement).ref }),
      ...(effects.actor &&
        effects.actor !== 'primary' &&
        effects.actor !== 'foreign' && { actor: effects.actor }),
      ...(effects.recipient && { recipient: effects.recipient }),
      ...(uses &&
        Object.keys(uses).length && {
          factBindings: Object.fromEntries(
            Object.entries(uses).map(([key, value]) => [
              key,
              producer(value).ref,
            ]),
          ),
        }),
      ...(domain && step.actorSlot && { actorSlot: step.actorSlot }),
      ...(strong && { stepKind: query ? 'aggregate_read' : 'domain_write' }),
      ...(route.domainWrite?.requiresIfMatch &&
        previous && { ifMatchFrom: previous }),
      ...(query && route.requiresAuth === false && { omitAuth: true }),
      ...(instance && { responseSchemaRef: responseSchemaOf(route.entityKey) }),
      ...(created && { requiresLocation: true }),
      ...(created &&
        (domain || route.serviceIds.length) && { generatedId: instance.id }),
      ...(created &&
        domain &&
        route.shape === 'singleton' && { singletonLocation: true }),
      ...(command?.injectedCapabilityResults &&
        route.capabilities.length && {
          capabilityResults: command.injectedCapabilityResults,
        }),
    };
    if (negative && status < 300 && step.deniedActorRefs?.length)
      denied.set(item, step.deniedActorRefs);
    const storyCase: StoryCase = {
      ref,
      route,
      status,
      dependencies: causal,
      source: {
        id: provenance.stepRef,
        storyId: provenance.storyId,
        values: inputs,
        asOf,
        actorRef: step.actorRef,
        origin: author?.origin ?? 'local',
      },
    };
    cases.set(ref, storyCase);
    byRef.set(ref, item);
    steps.push(item);
    if (strong && status === 204 && rootId) versions.set(rootId, ref);
    if (instance) {
      lineage.emitted.set(ref, instance.id);
      byInstance.set(instance.id, item);
      if (domain) {
        const root = rootId ?? instance.id;
        roots.set(instance.id, root);
        if (parent) parents.set(instance.id, parent.id);
        if (!rootId && effects.actor) owners.set(root, effects.actor);
        if (strong) versions.set(root, ref);
      }
      if (!query)
        bindCompiledExample(examples, item, {
          ...instance.data,
          ...(domain || route.serviceIds.length ? { id: instance.id } : {}),
        });
      if (command && navigation) {
        const links = navigation.bind(instance.id, route, step.actorRef, asOf);
        navigation.available.set(ref, links);
        Object.assign(
          item,
          requirementsOf(links, navigationOf(route.id).affordances),
        );
        if (status === 202)
          pollRequirements.set(
            ref,
            requirementsOf(
              navigation.bind(
                instance.id,
                readRoutes.get(route.entityRef)!,
                step.actorRef,
                asOf,
              ),
            ),
          );
        navigation.appendFollowUps(
          storyCase,
          instance.id,
          effects.dispatchedTransitions ?? [],
          provenance,
        );
      }
    }
    probes?.checkpoint(
      observation.runtime,
      item,
      strong && status < 300 ? (rootId ?? instance?.id) : undefined,
    );
    position++;
    discovery = undefined;
  };
  const replay = rehearsePlan(
    model,
    {
      storyId: source.id,
      inputs,
      onPrepared,
      beforeIssue,
      beforeDomainWrite: probes?.beforeDomainWrite,
      onStep,
      authorizeEntitlement,
      useActorSlots: true,
      canRead: (context) => {
        const route = operationOf(context);
        return (
          !!route &&
          (!route.allowedPartyRoleRefs.length ||
            route.allowedPartyRoleRefs.includes(context.step.actorRef))
        );
      },
    },
    set,
    plan,
  );
  if (!replay.passed) {
    const gap = replay.gaps[0]!;
    if (gap.code === 'input_missing')
      return { readiness: missingInputs(source, set, gap.message) };
      return { readiness: missingInputs(source, set, gap) };
    return compilerFail(
      [source.id, gap.sceneId, gap.stepId].filter(Boolean).join('#'),
      gap.message,
    );
  }
  if (
    position !== rows.length ||
    (probes && probes.results.length !== sceneRules.length)
  )
    return compilerFail(source.id, 'Incomplete story or counterexample replay');
  flow.primaryContextRef = steps[0]!.contextRef;
  compileStoryPolling(
    steps,
    lineage,
    readRoutes,
    navigationOf,
    asyncPoll,
    pollRequirements,
    capture,
  );
  const denials: AcceptanceFlow[] = [];
  function reject(
    item: AcceptanceStep,
    id: string,
    status: number,
    assertions: AcceptanceStep['assertions'],
    patch: Partial<AcceptanceStep>,
    prefix = steps.indexOf(item),
  ): AcceptanceStep[] {
    return [
      ...copyAcceptancePrefix(steps, prefix),
      {
        ...item,
        ref: `${id}#reject`,
        status,
        provenance: { ...item.provenance!, purpose: 'negative' },
        navigation: { kind: 'entry', path: item.route.path },
        captures: {},
        assertions,
        requiredLinkRels: [],
        forbiddenLinkRels: undefined,
        responseSchemaRef: undefined,
        exampleRef: undefined,
        requiresLocation: undefined,
        generatedId: undefined,
        singletonLocation: undefined,
        asyncPoll: undefined,
        ...patch,
      },
    ];
  }
  for (const { ref, rule, result, prefix, patch } of probes?.results ?? []) {
    const item = byRef.get(ref)!;
    const checked = compileRuleRejection(rule, item, result);
    const id = `${checked.id}__${encodeURIComponent(ref)}`;
    denials.push({
      ...flow,
      id,
      origin: 'rule_counterexample',
      tier: 'rule_counterexample',
      parentFlowId: flow.id,
      counterexample: { ...checked.counterexample, sourceFlowId: flow.id },
      steps: reject(
        item,
        id,
        checked.status,
        checked.assertions,
        { ...patch, inputs: { ...item.inputs, ...rule.example.inputs } },
        prefix,
      ),
    });
  }
  for (const [item, actors] of denied) {
    for (const actor of actors) {
      const id = `${source.id}__${encodeURIComponent(item.ref)}__forbidden-${actor}`;
      const contract = derivedNegativeContract('auth.forbidden_role');
      denials.push({
        ...flow,
        id,
        origin: 'derived',
        tier: 'derived_negative',
        parentFlowId: flow.id,
        derivation: {
          rule: 'auth.forbidden_role',
          sourceFlowId: flow.id,
          sourceStepRef: item.ref,
          distinguishingKey: actor,
        },
        steps: reject(item, id, contract.status, problemAssertions(contract), {
          actingRoleRef: actor,
          actor: undefined,
          recipient: undefined,
        }),
      });
    }
  }
  const issued = steps.flatMap(({ ref, provenance }) =>
    provenance?.kind === 'story' && !provenance.purpose
      ? [
          {
            stepKey: ref,
            stepId: provenance.stepRef,
            callStack: provenance.callStack,
          },
        ]
      : [],
  );
  if (!issued.length) return { flow, denials };
  const readiness: StoryReadinessReport = {
    storyId: source.id,
    fullyReady: true,
    totalSteps: issued.length,
    compiledPrefixLength: issued.length,
    modelingReadyPrefixLength: issued.length,
    steps: issued.map((item, i) => ({
      ...item,
      stepSequence: i + 1,
      status: 'compiled',
      ownGaps: [],
    })),
  };
  return { flow, denials, readiness };
}
