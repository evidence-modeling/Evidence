import {
  strictValidateDomainModel,
  DomainModelValidationError,
  buildStoryDependencyGraph,
  createDomainGraph,
  digestOf,
  isGeneratedStoryComposition,
  storyCompositions,
  storySources,
} from '@evidence/model-core';
import { DEFAULT_WORKSPACE_CONFIG } from '@evidence/delivery-contracts';
import {
  compareText,
  compactCanonicalJson,
  canonicalStepRef,
  type DomainJourneyAST,
  type DomainModelDocument,
  type DomainStoryAST,
} from '@evidence/schema';
import {
  bindReadStories,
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
  compileDomainStory,
  followDomainActions,
  prependDomainStories,
} from './domainStoryCompiler.js';
import {
  compileSceneFlow,
  type StoryExecutionInputs,
} from './businessStoryCompiler.js';
import { compileReadStories } from './readStoryCompiler.js';
import { deriveDomainNegativeFlows } from './deriveDomainNegativeFlows.js';
import { networkCoverageOf } from './networkCoverage.js';
import { createHypermediaNavigation } from './hypermediaRequirements.js';
import { deriveNegativeFlows } from './deriveNegativeFlows.js';
import { ruleCases } from './ruleCounterexample.js';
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

// Bare keys belong to the root of each journey, which changes across a fork.
function journeyBindingKeys(journey: DomainJourneyAST) {
  return [
    ...(journey.roleBindings ?? []).map((binding) =>
      compactCanonicalJson({
        ...binding,
        slotStepRef: canonicalStepRef(journey.rootStoryId, binding.slotStepRef),
      }),
    ),
    ...(journey.prerequisiteBindings ?? []).map((binding) =>
      compactCanonicalJson({
        ...binding,
        targetRef: canonicalStepRef(journey.rootStoryId, binding.targetRef),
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
  routes: readonly DeliveryRoute[] = resolveEffectiveRoutes(
    model,
    buildDeliveryRoutes(model),
  ).effectiveRoutes,
  storyId?: string,
  contract: DeliveryContract = buildDeliveryContract(model, routes),
  {
    includeDerivedNegative = storyId === undefined,
    readinessOnly = false,
    isolatePrefixes = false,
    includeStoryStateChanges = false,
    storyInputs,
    authorizeEntitlement,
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
  const bound = bindStoryFlowsToRoutes(model, routes);
  // Resolve gaps against every candidate so an invalid actor or branch keeps its modeling diagnostic.
  if (bound.some((flow) => flow.steps.some((step) => !step.route))) {
    const full = bindStoryFlowsToRoutes(model, candidates);
    const byFlow = new Map(
      full.map((flow) => [
        flow.storyId,
        new Map(flow.steps.map((step) => [step.ref, step])),
      ]),
    );
    for (const flow of bound)
      for (const step of flow.steps) {
        const candidate = byFlow.get(flow.storyId)?.get(step.ref);
        if (!step.route && candidate?.bindingError) {
          step.bindingError = candidate.bindingError;
          step.candidateRoute = candidate.candidateRoute;
          step.referenceIssues = candidate.referenceIssues;
        }
      }
  }
  const seedRoutes = new Map(
    candidates
      .filter((route) => route.id === `route.read.${route.entityRef}`)
      .map((route) => [
        route.entityRef,
        readRoutes.get(route.entityRef) ?? route,
      ]),
  );
  const set = storySources(model);
  const compositions = storyCompositions(model);
  const domainsWithPrerequisites = new Set(
    model.domainStories
      ?.filter((s) => s.prerequisites?.length)
      .map((s) => s.id),
  );
  const mixed = new Set(
    model.readStories.flatMap((s) => s.fulfillmentStoryRef ?? []),
  );
  const sceneSources = [
    ...set.businessStories.filter(
      (s) =>
        !s.assembly ||
        mixed.has(s.assembly.rootStoryRef) ||
        !isGeneratedStoryComposition(model, s),
    ),
    ...set.domainStories.filter(
      (s) =>
        domainsWithPrerequisites.has(s.id) ||
        Object.keys(s.inputs).length ||
        s.steps.some((step) => 'entitlementRef' in step && step.entitlementRef),
    ),
    ...set.fulfillmentStories.filter(
      (s) =>
        mixed.has(s.id) ||
        Object.keys(s.inputs).length ||
        s.steps.some(
          (step) =>
            step.operation === 'issue' &&
            (step.uses || Number(step.expect?.['$.status']) >= 400),
        ),
    ),
  ];
  const sceneIds = new Set(sceneSources.map((s) => s.id));
  const reading = model.readStories.some(
    (s) => !s.fulfillmentStoryRef && s.id === storyId && !sceneIds.has(s.id),
  );
  const selected = bound.filter(
    (flow) =>
      !sceneIds.has(flow.storyId) &&
      (storyId === undefined || reading || flow.storyId === storyId),
  );
  const domainStories = model.domainStories ?? [];
  const journeys = new Map(compositions.map((plan) => [plan.id, plan]));
  const required = new Set(
    storyId === undefined ? undefined : journeys.get(storyId)?.prerequisites,
  );
  if (
    storyId !== undefined &&
    !reading &&
    !sceneIds.has(storyId) &&
    !selected.length &&
    !domainStories.some((story) => story.id === storyId)
  )
    compilerFail(storyId, 'unknown story');
  const tags = new Map(
    [...model.stories, ...compositions].map((story) => [story.id, story.tags]),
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
  const domains = domainStories
    .filter((story) => !sceneIds.has(story.id))
    .filter(
      (story) =>
        !storyId || reading || story.id === storyId || required.has(story.id),
    )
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
    .map((story) => compileDomainStory(model, story, routes, responseSchemaOf));
  const domainById = new Map(domains.map((entry) => [entry.story.id, entry]));
  const compiled = selected
    .sort((a, b) => compareText(a.storyId, b.storyId))
    .map((flow) => {
      const missingDomain =
        isolatePrefixes &&
        journeys
          .get(flow.storyId)
          ?.prerequisites?.some((id) => !domainById.has(id));
      return compileStoryPrefix(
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
            tags.get(flow.storyId),
            responseSchemaOf,
            navigationOf,
            routes,
            readRoutes,
            seedRoutes,
            execution.acceptance.asyncPoll,
            readinessOnly && includeStoryStateChanges,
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
                      message: '流程依赖的前置领域故事需要先通过模型校验。',
                    },
                  ]
                : []
          : validatePrefixStep,
      );
    });
  const flows = compiled.flatMap(({ flow }) => (flow ? [flow] : []));
  const standalone = domains.filter(
    ({ story }) => !storyId || reading || story.id === storyId,
  );
  flows.push(...standalone.map((entry) => entry.flow));
  const examples = new Map<string, CompiledExample>();
  const businessReadiness: StoryReadinessReport[] = [];
  const scenes: AcceptanceFlow[] = [];
  const denials: AcceptanceFlow[] = [];
  if (sceneSources.length && validation.valid) {
    const { bindings: queries } = bindReadStories(model, routes);
    // Flat and mixed stories already have a standalone rejection replay below.
    const sceneRules = readinessOnly
      ? []
      : ruleCases(model).filter(
          ({ example }) =>
            sceneIds.has(example.storyId) && !mixed.has(example.storyId),
        );
    for (const story of sceneSources) {
      if (storyId !== undefined && !reading && storyId !== story.id) continue;
      const entry = compileSceneFlow(
        story,
        {
          model,
          set,
          routes,
          readRoutes,
          queries,
          navigationOf,
          responseSchemaOf,
          asyncPoll: execution.acceptance.asyncPoll,
          examples,
          negative: includeDerivedNegative && !readinessOnly,
          sceneRules: sceneRules.filter(({ example }) =>
            story.type === 'business_story'
              ? story.scenes.some(
                  (scene) =>
                    scene.kind === 'fulfillment' &&
                    scene.storyRef === example.storyId,
                )
              : story.id === example.storyId,
          ),
        },
        storyInputs?.[story.id],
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
    const journey = journeys.get(flow.id);
    if (!journey) continue;
    const bindings = new Set(journeyBindingKeys(journey));
    const parentJourney = compositions.find(
      (other) =>
        other.rootStoryId === parent &&
        executable.has(other.id) &&
        journeyBindingKeys(other).every((binding) => bindings.has(binding)),
    );
    if (parentJourney) flow.parentFlowId = parentJourney.id;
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
  const storyGraph = buildStoryDependencyGraph(model.stories);
  const dependenciesOf: FlowDependencies = (flow) => {
    if (flow.origin === 'authored') {
      const read = model.readStories.find(
        (s) => !s.fulfillmentStoryRef && s.id === flow.id,
      );
      if (read) return read.prerequisites?.map((p) => p.storyId) ?? [];
      if (storyGraph.hasNode(flow.id)) return storyGraph.inNeighbors(flow.id);
      const journey = selected.find(({ storyId }) => storyId === flow.id);
      return journey
        ? [
            journey.rootStoryId,
            ...(journeys.get(flow.id)?.prerequisites ?? []),
            ...(flow.parentFlowId ? [flow.parentFlowId] : []),
          ]
        : [];
    }
    return flow.parentFlowId === undefined ? [] : [flow.parentFlowId];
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
  const business = flows.filter(
    (flow) =>
      !sceneIds.has(flow.id) &&
      !standalone.some((entry) => entry.flow === flow),
  );
  if (!readinessOnly && validation.valid)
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
      ),
    );
  for (const flow of new Set([...flows, ...domains.map((d) => d.flow)]))
    if (flow.steps.some((s) => s.route.domainWrite))
      followDomainActions(flow, routes, navigationOf);
  for (const flow of business) {
    const prerequisites = journeys.get(flow.id)?.prerequisites;
    if (prerequisites?.length)
      prependDomainStories(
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
    model.readStories.length
  ) {
    const incomplete = new Set(
      storyReadiness.filter((r) => !r.fullyReady).map((r) => r.storyId),
    );
    const readyReads = model.readStories.filter(
      (s) =>
        !sceneIds.has(s.id) &&
        !s.fulfillmentStoryRef &&
        !s.prerequisites?.some((p) => incomplete.has(p.storyId) && !p.stepId),
    );
    const reads = compileReadStories(
      { ...model, readStories: readyReads },
      routes,
      flows,
      responseSchemaOf,
      includeDerivedNegative,
      storyId,
    );
    if (reading) {
      flows.length = 0;
      skippedDerivations.length = 0;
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
  // A scoped read may only keep a prefix of the compiled prerequisite flows.
  if (storyId !== undefined) {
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
    ...(!readinessOnly && { modelDigest: digestOf(model) }),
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
  story: DomainStoryAST,
  routes: readonly DeliveryRoute[],
  contract: DeliveryContract,
) {
  return projectAcceptanceTests(model, routes, story.id, contract, {
    readinessOnly: true,
  }).storyReadiness[0]!;
}
