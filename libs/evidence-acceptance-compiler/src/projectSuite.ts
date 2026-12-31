import {
  strictValidateDomainModel,
  DomainModelValidationError,
  createDomainGraph,
  digestOf,
  resourcePrograms,
  selectStoryPlans,
} from '@evidence/model-core';
import { DEFAULT_WORKSPACE_CONFIG } from '@evidence/delivery-contracts';
import {
  compareText,
  compactCanonicalJson,
  canonicalStepRef,
  type DomainModelDocument,
  type IssuanceProgram,
  type Story,
} from '@evidence/schema';
import {
  bindStoryFlowsToRoutes,
  buildApiNetwork,
  buildDeliveryContract,
  buildDeliveryRoutes,
  itemResponseSchemaOf,
  resolveEffectiveRoutes,
  weaveHypermedia,
  withoutContractExamples,
  type ApiNetwork,
  type HypermediaLink,
  type DeliveryContract,
  type DeliveryRoute,
} from '@evidence/api/delivery';
import {
  createFulfillmentRuntime,
  type FulfillmentRuntime,
} from '@evidence/fulfillment';
import {
  compileResourceProgram,
  followDomainActions,
  prependResourcePrograms,
} from './resourceCompiler.js';
import {
  compileSceneFlow,
  type StoryExecutionInputs,
} from './sceneCompiler.js';
import { compileQueryPrograms } from './queryCompiler.js';
import { deriveDomainNegativeFlows } from './deriveDomainNegativeFlows.js';
import { networkCoverageOf } from './networkCoverage.js';
import { createHypermediaNavigation } from './hypermediaRequirements.js';
import { deriveNegativeFlows } from './deriveNegativeFlows.js';
import { ruleCases, sceneRuleCases } from './ruleCounterexample.js';
import { deriveHttpFlows } from './deriveHttpFlows.js';
import { compilerFail, projectStory } from './storyCompiler.js';
import { bindCompiledExample } from './compiledExamples.js';
import { prefixValidation } from './prefixValidation.js';
import { compileStoryPrefix } from './storyReadiness.js';
import {
  acceptanceTiers,
  negativeDerivationRules,
  type AcceptanceFlow,
  type AcceptanceExecutionPolicy,
  type CompiledExample,
  type SkippedDerivation,
  type AcceptanceProjection,
} from './types.js';
import type { StoryReadinessReport } from './storyReadiness.js';

type FlowDependencies = (flow: AcceptanceFlow) => readonly string[];

// Bare keys belong to the root of each composition, which changes across a fork.
function compositionBindingKeys(
  composition: NonNullable<Story['composition']>,
) {
  return [
    ...(composition.roleBindings ?? []).map((binding) =>
      compactCanonicalJson({
        ...binding,
        slotStepRef: canonicalStepRef(
          composition.rootStoryRef,
          binding.slotStepRef,
        ),
      }),
    ),
    ...(composition.prerequisiteBindings ?? []).map((binding) =>
      compactCanonicalJson({
        ...binding,
        targetRef: canonicalStepRef(
          composition.rootStoryRef,
          binding.targetRef,
        ),
      }),
    ),
  ];
}

function selectSmokeFlows(
  flows: readonly AcceptanceFlow[],
  dependenciesOf: FlowDependencies,
) {
  const byContext = new Map<string, AcceptanceFlow>();
  for (const flow of flows) {
    if (
      flow.origin !== 'authored' ||
      flow.storyKind !== 'primary' ||
      dependenciesOf(flow).length > 0
    )
      continue;
    const context = flow.primaryContextRef ?? flow.steps[0]!.contextRef;
    const selected = byContext.get(context);
    if (!selected || compareCost(flow, selected) < 0)
      byContext.set(context, flow);
  }
  return byContext.values();
}

const asyncCost = (flow: AcceptanceFlow) =>
  Number(flow.steps.some(({ asyncPoll }) => asyncPoll !== undefined));

const compareCost = (a: AcceptanceFlow, b: AcceptanceFlow) =>
  asyncCost(a) - asyncCost(b) ||
  a.steps.length - b.steps.length ||
  compareText(a.id, b.id);

const tierRank = (flow: AcceptanceFlow) => acceptanceTiers.indexOf(flow.tier);
const rulePriority = (flow: AcceptanceFlow) =>
  flow.derivation ? negativeDerivationRules.indexOf(flow.derivation.rule) : -1;

function computeDagDepth(
  flows: readonly AcceptanceFlow[],
  dependenciesOf: FlowDependencies,
) {
  const byId = new Map(flows.map((flow) => [flow.id, flow]));
  const depths = new Map<string, number>();
  function depth(flow: AcceptanceFlow): number {
    const known = depths.get(flow.id);
    if (known !== undefined) return known;
    let result = 0;
    for (const id of dependenciesOf(flow)) {
      const dependency = byId.get(id);
      // A single-story preview inlines dependencies without exporting their flows.
      if (!dependency) continue;
      if (tierRank(dependency) > tierRank(flow))
        compilerFail(
          flow.id,
          `dependency flow '${id}' belongs to a later acceptance tier`,
        );
      result = Math.max(result, depth(dependency) + 1);
    }
    depths.set(flow.id, result);
    return result;
  }
  flows.forEach(depth);
  return depths;
}

/** Compile each selected story with its inherited steps and its own response captures. */
export function projectAcceptanceTests(
  model: DomainModelDocument,
  selectedRoutes?: readonly DeliveryRoute[],
  storyId?: string,
  selectedContract?: DeliveryContract,
  {
    includeDerivedNegative = storyId === undefined,
    readinessOnly = false,
    isolatePrefixes = false,
    includeStoryStateChanges = false,
    storyInputs,
    authorizeEntitlement,
    observeRules,
    delivery,
    execution = {
      auth: DEFAULT_WORKSPACE_CONFIG.delivery.auth,
      acceptance: DEFAULT_WORKSPACE_CONFIG.acceptance,
    },
  }: {
    includeDerivedNegative?: boolean;
    readinessOnly?: boolean;
    isolatePrefixes?: boolean;
    includeStoryStateChanges?: boolean;
    execution?: AcceptanceExecutionPolicy;
    delivery?: { network: ApiNetwork; hypermedia: readonly HypermediaLink[] };
  } & StoryExecutionInputs = {},
): AcceptanceProjection {
  const validation = strictValidateDomainModel(model);
  if (!validation.valid && !isolatePrefixes)
    throw new DomainModelValidationError(validation.issues);
  const domainContexts = new Set(
    model.entities
      .filter(
        (entity) => entity.category === 'context' && entity.kind === 'domain',
      )
      .map((entity) => entity.id),
  );
  const candidates = buildDeliveryRoutes(model);
  const routes =
    selectedRoutes ?? resolveEffectiveRoutes(model, candidates).effectiveRoutes;
  const contract = selectedContract ?? buildDeliveryContract(model, routes);
  const projection =
    delivery ??
    (() => {
      const graph = weaveHypermedia(model, routes, candidates);
      return {
        network: buildApiNetwork(model, routes, routes, graph),
        hypermedia: graph.links,
      };
    })();
  const navigationOf = createHypermediaNavigation(
    projection.hypermedia,
    projection.network,
  );
  const readRoutes = new Map(
    routes
      .filter((route) => route.id === `route.read.${route.entityRef}`)
      .map((route) => [route.entityRef, route]),
  );
  const seedRoutes = new Map(
    candidates
      .filter((route) => route.id === `route.read.${route.entityRef}`)
      .map((route) => [
        route.entityRef,
        readRoutes.get(route.entityRef) ?? route,
      ]),
  );
  const plans = selectStoryPlans(model, {
    rootId: storyId,
    includePrerequisites: true,
  });
  const byId = new Map(plans.map((plan) => [plan.storyId, plan]));
  const root = storyId === undefined ? undefined : byId.get(storyId);
  if (storyId !== undefined && !root) compilerFail(storyId, 'unknown story');
  const reading = root?.route === 'query';
  const queries = plans.filter(
    (plan) => (!root || reading) && plan.route === 'query',
  );
  // Only a read borrows complete HTTP flows. Other plans already carry their
  // inherited rows, except for explicit aggregate prerequisites of a graph.
  const providers = new Set(
    queries.flatMap(({ source }) =>
      (source.prerequisites ?? []).map((entry) => entry.storyId),
    ),
  );
  const selectedPlans = plans.filter(
    (plan) => !root || plan === root || providers.has(plan.storyId),
  );
  const scenePlans = selectedPlans.filter(
    (plan) => plan.route === 'scenes' && !plan.narrativeOnly,
  );
  const graphPlans = selectedPlans.filter((plan) => plan.route === 'graph');
  const graphFlows = new Map(
    graphPlans.length
      ? bindStoryFlowsToRoutes(model, routes).map((flow) => [
          flow.storyId,
          flow,
        ])
      : [],
  );
  const selected = graphPlans.flatMap(
    ({ storyId }) => graphFlows.get(storyId) ?? [],
  );
  if (root?.route === 'graph' && !graphFlows.has(root.storyId))
    compilerFail(root.storyId, 'unknown story');
  const draftPrefixes = new Set<string>();
  // Resolve gaps against every candidate so an invalid actor or branch keeps its modeling diagnostic.
  if (selected.some((flow) => flow.steps.some((step) => !step.route))) {
    const full = bindStoryFlowsToRoutes(model, candidates);
    const byFlow = new Map(
      full.map((flow) => [
        flow.storyId,
        new Map(flow.steps.map((step) => [step.ref, step])),
      ]),
    );
    for (const flow of selected) {
      const plan = byId.get(flow.storyId)!;
      const preview =
        (readinessOnly ||
          (!selectedRoutes &&
            !selectedContract &&
            !delivery &&
            (root === plan || isolatePrefixes))) &&
        plan.diagnostics.length > 0;
      for (const step of flow.steps) {
        if (step.route) continue;
        const candidate = byFlow.get(flow.storyId)?.get(step.ref);
        if (candidate?.bindingError) {
          step.bindingError = candidate.bindingError;
          step.candidateRoute = candidate.candidateRoute;
          step.referenceIssues = candidate.referenceIssues;
        } else if (preview && candidate?.route) {
          // A broken plan grants no operation. Rehearse the authorized draft
          // prefix for diagnostics only; never emit it as a request or sample.
          step.route = candidate.route;
          step.expectedStatus = candidate.expectedStatus;
          draftPrefixes.add(flow.storyId);
        }
      }
    }
  }
  const required = new Set(
    graphPlans.flatMap(({ source }) => source.composition?.prerequisites ?? []),
  );
  const graph = createDomainGraph(model);
  const validatePrefixStep = isolatePrefixes
    ? prefixValidation(graph, validation.issues)
    : undefined;
  let runtime: FulfillmentRuntime | undefined;
  const schemas = new Map<string, Record<string, unknown> | undefined>();
  const responseSchemaOf = (entityKey: string) => {
    if (!schemas.has(entityKey)) {
      const schema = itemResponseSchemaOf(contract, entityKey);
      schemas.set(
        entityKey,
        withoutContractExamples(schema, 'schema') as typeof schema,
      );
    }
    return schemas.get(entityKey) === undefined ? undefined : entityKey;
  };
  const aggregatePlans = plans.filter(
    (plan) =>
      plan.route === 'aggregate' &&
      (!root ||
        plan === root ||
        providers.has(plan.storyId) ||
        required.has(plan.storyId)),
  );
  const programs = Map.groupBy(
    aggregatePlans.length ? resourcePrograms(model) : [],
    ({ id }) => id,
  );
  const domains = aggregatePlans
    .map(({ storyId }) => {
      const matches = programs.get(storyId);
      if (matches?.length !== 1)
        return compilerFail(storyId, 'Missing unique aggregate program');
      return matches[0]!;
    })
    .filter((story) => {
      if (!isolatePrefixes || validation.valid) return true;
      const refs = new Set([
        story.id,
        story.contextRef,
        story.rootEntityRef,
        ...story.steps.flatMap(({ entityRef, actingRoleRef }) => [
          entityRef,
          actingRoleRef,
        ]),
      ]);
      return !validation.issues.some(
        ({ objectId }) => objectId === undefined || refs.has(objectId),
      );
    })
    .map((story) =>
      compileResourceProgram(
        model,
        story,
        routes,
        responseSchemaOf,
        observeRules,
      ),
    );
  const domainById = new Map(domains.map((entry) => [entry.story.id, entry]));
  let draftContract: DeliveryContract | undefined;
  const compiled = selected.map((flow) => {
    const { source } = byId.get(flow.storyId)!;
    const draft = draftPrefixes.has(flow.storyId);
    const missingDomain =
      isolatePrefixes &&
      source.composition?.prerequisites?.some((id) => !domainById.has(id));
    const entry = compileStoryPrefix(
      flow,
      (slice) => {
        runtime ??= createFulfillmentRuntime(model, {
          clock: () => {
            throw new Error(
              'Story compilation requires an explicit business clock.',
            );
          },
          idGenerator: (key, n) => `${key}-${n}`,
        });
        return projectStory(
          graph,
          slice,
          runtime.fork(),
          source.tags,
          draft
            ? (key) => {
                draftContract ??= buildDeliveryContract(model, candidates);
                itemResponseSchemaOf(draftContract, key);
                return key;
              }
            : responseSchemaOf,
          navigationOf,
          routes,
          readRoutes,
          seedRoutes,
          execution.acceptance.asyncPoll,
          readinessOnly && includeStoryStateChanges,
          observeRules,
        );
      },
      (entityId) => readRoutes.has(entityId),
      graph,
      missingDomain
        ? (step) =>
            step === flow.steps[0]
              ? [
                  {
                    code: 'story.reference',
                    path: '',
                    message: '流程依赖的前置故事需要先通过模型校验。',
                  },
                ]
              : []
        : validatePrefixStep,
    );
    return draft
      ? { readiness: entry.readiness, flow: undefined, examples: undefined }
      : entry;
  });
  const flows = compiled.flatMap(({ flow }) => (flow ? [flow] : []));
  const standalone = domains.filter(
    ({ story }) =>
      !root || story.id === root.storyId || providers.has(story.id),
  );
  flows.push(...standalone.map((entry) => entry.flow));
  const examples = new Map<string, CompiledExample>();
  const businessReadiness: StoryReadinessReport[] = [];
  const scenes: AcceptanceFlow[] = [];
  const denials: AcceptanceFlow[] = [];
  const checkWrites = !reading && !readinessOnly && validation.valid;
  const rules = checkWrites ? ruleCases(model) : [];
  const casesByRoute = Map.groupBy(
    rules,
    ({ target }) => byId.get(target.rootId)?.route,
  );
  const mixed = new Set<string>();
  if (scenePlans.length && validation.valid) {
    const stories = new Map(model.stories.map((story) => [story.id, story]));
    for (const plan of scenePlans) {
      if (
        !plan.composite &&
        plan.rows.some(
          ({ step }) => 'operation' in step && step.operation === 'issue',
        ) &&
        plan.rows.some(
          ({ step }) =>
            'operation' in step &&
            (step.operation === 'read' || step.operation === 'list'),
        )
      )
        mixed.add(plan.storyId);
      const entry = compileSceneFlow(
        plan,
        {
          model,
          routes,
          readRoutes,
          navigationOf,
          responseSchemaOf,
          asyncPoll: execution.acceptance.asyncPoll,
          examples,
          negative: includeDerivedNegative && checkWrites,
          sceneRules: sceneRuleCases(plan, rules, stories),
          observeRules,
        },
        storyInputs?.[plan.storyId],
        authorizeEntitlement,
      );
      if (entry.flow) scenes.push(entry.flow);
      if (entry.denials) denials.push(...entry.denials);
      if (entry.readiness) businessReadiness.push(entry.readiness);
    }
  }
  flows.push(...scenes);
  const executable = new Set(flows.map(({ id }) => id));

  for (const flow of flows) {
    const parent = flow.parentFlowId;
    if (!parent || executable.has(parent)) continue;
    const composition = byId.get(flow.id)?.source.composition;
    if (!composition) continue;
    const bindings = new Set(compositionBindingKeys(composition));
    const parentJourney = plans.find(
      ({ source }) =>
        source.composition?.rootStoryRef === parent &&
        executable.has(source.id) &&
        compositionBindingKeys(source.composition).every((binding) =>
          bindings.has(binding),
        ),
    );
    if (parentJourney) flow.parentFlowId = parentJourney.storyId;
    else delete flow.parentFlowId;
  }
  for (const entry of compiled)
    if (entry.examples)
      for (const [ref, fact] of entry.examples) examples.set(ref, fact);
  // Bind before inserting discovery steps or copying prerequisites and negatives.
  for (const { flow, trace } of domains)
    for (const [index, { result }] of trace.entries())
      if (result.ok && result.id !== undefined && result.status !== 204)
        bindCompiledExample(examples, flow.steps[index]!, result.values);
  const storyReadiness = [
    ...compiled.map(({ readiness }) => readiness),
    ...businessReadiness,
  ];
  const dependenciesOf: FlowDependencies = (flow) => {
    if (flow.origin !== 'authored')
      return flow.parentFlowId === undefined ? [] : [flow.parentFlowId];
    const { composition, prerequisites, forkedFrom } = byId.get(
      flow.id,
    )!.source;
    return [
      ...(prerequisites ?? []).map((entry) => entry.storyId),
      ...(forkedFrom ? [forkedFrom.storyId] : []),
      ...(composition
        ? [composition.rootStoryRef, ...(composition.prerequisites ?? [])]
        : []),
      ...(flow.parentFlowId ? [flow.parentFlowId] : []),
    ];
  };
  for (const flow of selectSmokeFlows(flows, dependenciesOf))
    flow.tier = 'smoke';
  const sortFlows = () => {
    const depths = computeDagDepth(flows, dependenciesOf);
    const asyncCosts = new Map(flows.map((flow) => [flow.id, asyncCost(flow)]));
    flows.sort(
      (a, b) =>
        tierRank(a) - tierRank(b) ||
        depths.get(a.id)! - depths.get(b.id)! ||
        asyncCosts.get(a.id)! - asyncCosts.get(b.id)! ||
        a.steps.length - b.steps.length ||
        rulePriority(a) - rulePriority(b) ||
        compareText(a.id, b.id),
    );
  };
  sortFlows();
  const skippedDerivations: SkippedDerivation[] = [];
  const business = flows.filter((flow) => byId.get(flow.id)?.route === 'graph');
  if (checkWrites)
    flows.push(
      ...denials,
      ...deriveNegativeFlows(
        model,
        [...business, ...scenes.filter((flow) => mixed.has(flow.id))],
        routes,
        includeDerivedNegative,
        execution.acceptance,
        skippedDerivations,
        execution.auth.scheme !== 'none',
        new Set(
          storyReadiness
            .filter(({ fullyReady }) => !fullyReady)
            .map(({ storyId }) => storyId),
        ),
        casesByRoute.get('graph') ?? [],
      ),
      ...(includeDerivedNegative
        ? deriveHttpFlows(
            [...business, ...standalone.map((entry) => entry.flow), ...scenes],
            routes,
            readRoutes,
            execution.acceptance,
            skippedDerivations,
          )
        : []),
      ...deriveDomainNegativeFlows(
        model,
        standalone,
        execution.auth.scheme !== 'none',
        execution.acceptance.ownership.rejectionStatus,
        includeDerivedNegative,
        casesByRoute.get('aggregate') ?? [],
      ),
    );
  for (const flow of new Set([...flows, ...domains.map((d) => d.flow)]))
    if (flow.steps.some((s) => s.route.domainWrite))
      followDomainActions(flow, routes, navigationOf);
  for (const flow of business) {
    const prerequisites = byId.get(flow.id)?.source.composition?.prerequisites;
    if (prerequisites?.length)
      prependResourcePrograms(
        model,
        flow,
        prerequisites.map((id) => domainById.get(id)!),
        examples,
      );
  }
  if (
    !isolatePrefixes &&
    !readinessOnly &&
    validation.valid &&
    queries.length
  ) {
    const incomplete = new Set(
      storyReadiness.filter((r) => !r.fullyReady).map((r) => r.storyId),
    );
    const readyReads = queries.filter(
      ({ source }) =>
        !source.prerequisites?.some(
          (p) => incomplete.has(p.storyId) && !p.stepId,
        ),
    );
    const reads = compileQueryPrograms(
      model,
      readyReads,
      routes,
      flows,
      responseSchemaOf,
      includeDerivedNegative,
      storyId,
    );
    if (reading) {
      flows.length = 0;
      storyReadiness.length = 0;
    }
    flows.push(...reads);
    if (includeDerivedNegative)
      flows.push(
        ...deriveHttpFlows(
          reads
            .filter((f) => f.origin === 'authored')
            .map((flow) => ({ ...flow, steps: flow.steps })),
          routes,
          readRoutes,
          { ...execution.acceptance, verifyConditionalGet: true },
          skippedDerivations,
          true,
        ),
      );
  }
  sortFlows();
  const flowIds = new Set(flows.map(({ id }) => id));
  for (const flow of flows) {
    flow.dependsOnFlows = [...new Set(dependenciesOf(flow))].filter((id) =>
      flowIds.has(id),
    );
  }
  // A scoped read or an incomplete scene can leave examples without an HTTP flow.
  if (
    storyId !== undefined ||
    standalone.length !== domains.length ||
    businessReadiness.some((r) => !r.fullyReady)
  ) {
    const unused = new Set(examples.keys());
    for (const flow of flows)
      for (const step of flow.steps)
        if (step.exampleRef) unused.delete(step.exampleRef);
    for (const ref of unused) examples.delete(ref);
  }
  const responseSchemas = Object.fromEntries(
    [...schemas].filter(
      (entry): entry is [string, Record<string, unknown>] =>
        entry[1] !== undefined,
    ),
  );
  return {
    ...(Object.keys(responseSchemas).length && { responseSchemas }),
    modelId: model.manifest.id,
    openApi: contract,
    ...(!readinessOnly &&
      !draftPrefixes.size && { modelDigest: digestOf(model) }),
    execution: {
      ...execution,
      curieHrefTemplate:
        routes[0]?.hypermedia?.curieHrefTemplate ?? execution.curieHrefTemplate,
    },
    ...(skippedDerivations.length && { skippedDerivations }),
    stages: acceptanceTiers.map((tier) => ({
      tier,
      bailOnFailure: tier === 'smoke',
    })),
    flows,
    examples,
    storyReadiness,
    partialStories: storyReadiness.filter(
      (story) =>
        !story.template && !story.fullyReady && story.compiledPrefixLength > 0,
    ),
    incompleteStories: storyReadiness.filter(
      (story) => !story.template && story.compiledPrefixLength === 0,
    ),
    networkCoverage: networkCoverageOf(
      projection.network,
      flows,
      routes.filter(
        (route) =>
          domainContexts.has(route.contextRef) && route.method === 'GET',
      ),
      routes.filter((route) => route.domainWrite),
    ),
  };
}

export function evaluateStoryReadiness(
  model: DomainModelDocument,
  story: IssuanceProgram,
  routes: readonly DeliveryRoute[],
  contract: DeliveryContract,
) {
  return projectAcceptanceTests(model, routes, story.id, contract, {
    readinessOnly: true,
  }).storyReadiness[0]!;
}
