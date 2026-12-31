import {
  createQueryResolver,
  resolveParticipantAccess,
  operationDependencies,
  selectStoryPlans,
  type StoryExecutionPlan,
} from '@evidence/model-core';
import {
  expectedStoryRejectionStatus,
  isPartyRole,
  isStoryNavigationRead,
  type ResourceProgram,
  type DomainModelDocument,
  type ResourceOperation,
  type QueryProgram,
  type QueryOperation,
} from '@evidence/schema';
import type { DeliveryRoute } from './routes.js';
import { createStoryFlowBinder } from './storyBinding.js';
import { grantsAccess, isCanonicalDetailRoute } from './routeHelpers.js';
import { weaveHypermedia, type HypermediaGraph } from '../hypermedia/weaver.js';
import { errorDiagnostic, type Diagnostic } from '../diagnostics.js';

// A negative authorization example must still locate the operation under test.
// A business failure (e.g. conflict or invalid data) needs an authorized caller.
function expectsDenial(step: Pick<QueryOperation, 'expect' | 'actorSlot'>) {
  const status = expectedStoryRejectionStatus(step);
  return (
    status === 401 ||
    status === 403 ||
    (status === 404 && step.actorSlot === 'foreign')
  );
}

function singleRoute(
  routes: readonly DeliveryRoute[],
  matches: (route: DeliveryRoute) => boolean,
) {
  let selected: DeliveryRoute | undefined;
  for (const route of routes) {
    if (!matches(route)) continue;
    if (selected) return undefined;
    selected = route;
  }
  return selected;
}

function selectQuery(
  routes: readonly DeliveryRoute[],
  contextRef: string,
  entityRef: string,
  kind: QueryOperation['readKind'],
  source: { entityRef: string; id?: string } | undefined,
  rel: string | undefined,
  graph: HypermediaGraph | undefined,
) {
  const poll = kind === 'async_poll_result';
  const contextual = kind === 'contextual_detail';
  if (contextual && (!source || rel)) return undefined;
  const detail = contextual || kind === 'canonical_detail' || poll;
  if (source && !rel && detail && source.entityRef !== entityRef)
    return undefined;
  if (
    poll &&
    !routes.some(
      (route) =>
        route.contextRef === contextRef &&
        route.entityRef === entityRef &&
        route.responses.some(({ status }) => status === 202),
    )
  )
    return undefined;
  return singleRoute(routes, (route) => {
    if (
      route.method !== 'GET' ||
      route.contextRef !== contextRef ||
      route.entityRef !== entityRef
    )
      return false;
    if (detail) {
      // Only an explicit link can select a noncanonical singleton entrance.
      if (
        route.responseShape !== 'item' ||
        (contextual
          ? !route.id.startsWith('route.read-from-')
          : (!rel || poll) && !isCanonicalDetailRoute(route))
      )
        return false;
    } else if (
      route.responseShape !== 'collection' ||
      route.path.includes('{') !== (kind === 'contextual_collection')
    )
      return false;
    if (rel)
      return !!graph?.links.some(
        (link) =>
          link.targetRouteId === route.id &&
          link.rel === rel &&
          (!source ||
            (source.id
              ? link.sourceRouteId === source.id
              : routes.some(
                  (candidate) =>
                    candidate.id === link.sourceRouteId &&
                    candidate.entityRef === source.entityRef,
                ))),
      );
    if (!source || detail) return true;
    if (kind === 'top_level_collection') return false;
    // The canonical item path may have additional parameters. Only the
    // collection entrance (or its implicit singleton parent) selects a list.
    return (
      route.id.startsWith(`route.list-from-${source.entityRef}.`) ||
      route.breachBranch?.breachedRequestRef === source.entityRef ||
      Object.entries(route.parameterEntityRefs).some(
        ([name, ref]) =>
          ref === source.entityRef && route.path.includes(`{${name}}`),
      )
    );
  });
}

type Instance = { entityRef: string; parent?: Instance; deleted?: true };

function liveInstance(value?: Instance) {
  for (let current = value; current; current = current.parent)
    if (current.deleted) return undefined;
  return value;
}

/** Resolve references in authored order, not the optional display sequence. */
function domainReferences(
  model: DomainModelDocument,
  story: ResourceProgram,
  step: ResourceOperation,
) {
  const prior = new Map<string, Instance>();
  if (story.prerequisites?.length) {
    const imported = new Map<string, Instance>();
    for (const [name, output] of operationDependencies(model, story.id)) {
      const value = imported.get(output.ref) ?? { entityRef: output.type };
      imported.set(output.ref, value);
      prior.set(name, value);
    }
  }
  for (const input of story.inputs ?? [])
    prior.set(`input.${input.sourceId ?? input.id}`, {
      entityRef: input.entityRef,
    });
  const lookup = (ref: string | undefined) => {
    if (!ref) return undefined;
    const instance = prior.get(
      ref.startsWith(`${story.id}#`) ? ref.slice(story.id.length + 1) : ref,
    );
    return liveInstance(instance);
  };
  for (const candidate of story.steps) {
    if (candidate.id === step.id) break;
    if (
      expectedStoryRejectionStatus(candidate) !== undefined ||
      candidate.operation === 'list'
    )
      continue;
    if (
      candidate.operation === 'create' ||
      isStoryNavigationRead(candidate) ||
      (candidate.operation === 'read' &&
        !candidate.targetStepRef &&
        candidate.readKind === 'canonical_detail')
    ) {
      prior.set(candidate.id, {
        entityRef: candidate.entityRef,
        parent: lookup(candidate.parentStepRef),
      });
      continue;
    }
    const target = lookup(candidate.targetStepRef);
    if (target?.entityRef !== candidate.entityRef) continue;
    if (candidate.operation === 'delete') target.deleted = true;
    else prior.set(candidate.id, target);
  }
  return lookup;
}

/** Return the selected type along with the route; a scene reference is not a policy key. */
function domainBinding(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
  story: Pick<
    ResourceProgram,
    'contextRef' | 'rootEntityRef' | 'prerequisites'
  >,
  step: ResourceOperation,
  lookup: (ref?: string) => Instance | undefined,
  navigation: () => HypermediaGraph,
  sourceRoute?: DeliveryRoute,
) {
  const { operation, entityRef, actingRoleRef, halRel } = step;
  const query = operation === 'list' || operation === 'read';
  const actor = model.entities.find(({ id }) => id === actingRoleRef);
  if (!isPartyRole(actor) || (!query && actor.contextRef !== story.contextRef))
    return undefined;
  const parent = operation === 'create' || operation === 'list';
  if (parent ? step.targetStepRef : step.parentStepRef) return undefined;
  const ref = parent ? step.parentStepRef : step.targetStepRef;
  const source = lookup(ref);
  if (
    (ref && !source) ||
    (step.entitlementRef && !lookup(step.entitlementRef)) ||
    (step.uses && Object.values(step.uses).some((name) => !lookup(name)))
  )
    return undefined;
  if (parent) {
    if (
      entityRef === story.rootEntityRef
        ? source
        : !source && !halRel && !story.prerequisites?.length
    )
      return undefined;
  } else if (
    !isStoryNavigationRead(step) &&
    !(operation === 'read' && !ref && step.readKind === 'canonical_detail') &&
    source?.entityRef !== entityRef
  )
    return undefined;

  let route: DeliveryRoute | undefined;
  if (query) {
    const kind =
      step.readKind ??
      (operation === 'read'
        ? 'canonical_detail'
        : ref
          ? 'contextual_collection'
          : 'top_level_collection');
    if ((operation === 'list') !== kind.endsWith('_collection'))
      return undefined;
    route = selectQuery(
      routes,
      story.contextRef,
      entityRef,
      kind,
      sourceRoute ?? source,
      halRel,
      halRel ? navigation() : undefined,
    );
  } else {
    route = singleRoute(
      routes,
      (candidate) =>
        candidate.contextRef === story.contextRef &&
        candidate.entityRef === entityRef &&
        candidate.domainWrite?.rootRef === story.rootEntityRef &&
        candidate.purpose === operation,
    );
  }
  if (
    !route ||
    !Object.values(route.parameterEntityRefs).includes(story.rootEntityRef)
  )
    return undefined;
  const entitlementTypeRef = lookup(step.entitlementRef)?.entityRef;
  const entity = model.entities.find((e) => e.id === entityRef);
  if (entity?.category !== 'participant') return;
  if (!expectsDenial(step)) {
    const grant = resolveParticipantAccess(
      entity,
      operation,
      actingRoleRef,
      entitlementTypeRef,
    );
    if (
      !grant ||
      (query && grant.scope !== (step.scope ?? 'authorized')) ||
      (grant.scope !== 'public' &&
        !route.allowedPartyRoleRefs.includes(actingRoleRef))
    )
      return;
    if (
      route.operationUses &&
      !route.operationUses.some(
        (use) =>
          use.origin === 'explicit' &&
          use.operation === operation &&
          use.actorRef === actingRoleRef &&
          use.entitlementTypeRef === entitlementTypeRef &&
          (!query || use.scope === grant.scope) &&
          grantsAccess(use),
      )
    )
      return;
  }
  return { route, entitlementTypeRef };
}

export function bindDomainOperation(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
  story: ResourceProgram,
  step: ResourceOperation,
): DeliveryRoute | undefined {
  return domainBinding(
    model,
    routes,
    story,
    step,
    domainReferences(model, story, step),
    () => weaveHypermedia(model, routes, routes),
  )?.route;
}

function queryBinder(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
  results: Map<string, DeliveryRoute[]>,
) {
  const entities = new Map(model.entities.map((e) => [e.id, e]));
  let graph: HypermediaGraph | undefined;
  return (
    contextRef: string,
    step: Omit<QueryOperation, 'sequence'>,
    carrier: { entityRef: string; id?: string } | undefined,
    rightType: string | undefined,
  ) => {
    if (step.sourceStepRef && !carrier) return;
    const poll = step.readKind === 'async_poll_result';
    if (step.halRel || poll) graph ??= weaveHypermedia(model, routes, routes);
    const route = selectQuery(
      routes,
      contextRef,
      step.targetEntityRef,
      step.readKind,
      carrier,
      step.halRel,
      graph,
    );
    const actor = entities.get(step.actorRef);
    const entity = entities.get(step.targetEntityRef);
    const operation = step.readKind.endsWith('_collection') ? 'list' : 'read';
    const right = rightType && entities.get(rightType);
    if (
      !route ||
      !isPartyRole(actor) ||
      (step.entitlementRef &&
        (!right ||
          right.category !== 'participant' ||
          entity?.category !== 'participant')) ||
      (!expectsDenial(step) &&
        ((entity?.category === 'participant' &&
          resolveParticipantAccess(entity, operation, step.actorRef, rightType)
            ?.scope !== (step.scope ?? 'authorized')) ||
          (route.allowedPartyRoleRefs.length > 0 &&
            !route.allowedPartyRoleRefs.includes(step.actorRef)) ||
          (entity?.category === 'evidence' &&
            !route.allowedPartyRoleRefs.length &&
            step.scope !== 'public')))
    )
      return;
    if (poll && graph && !results.has(route.id)) {
      const linked = new Set(
        graph.links
          .filter((l) => l.sourceRouteId === route.id && l.rel === 'ev:result')
          .map((l) => l.targetRouteId),
      );
      results.set(
        route.id,
        routes.filter((r) => r.method === 'GET' && linked.has(r.id)),
      );
    }
    return route;
  };
}

/** Bind each operation against preceding successful outputs in this invocation only. */
export function createPlanBinder(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
) {
  const bindFlow = createStoryFlowBinder(model, routes);
  const results = new Map<string, DeliveryRoute[]>();
  const query = queryBinder(model, routes, results);
  let graph: HypermediaGraph | undefined;
  const navigation = () => (graph ??= weaveHypermedia(model, routes, routes));
  return (plan: StoryExecutionPlan) => {
    const diagnostics: Diagnostic[] = [];
    const bindings = new Map<string, DeliveryRoute>();
    const entitlementTypes = new Map<string, string>();
    const flow = bindFlow(plan);
    const commands = new Map(flow?.steps.map((step) => [step.ref, step]));
    const prior = new Map<string, Instance>();
    for (const [name, entityRef] of Object.entries(plan.source.inputs))
      prior.set('input.' + name, { entityRef });
    const fixtures =
      flow?.fixtures ??
      plan.graph?.fixtures ??
      (plan.diagnostics.length ? [] : plan.program().fixtures);
    for (const fixture of fixtures)
      prior.set(fixture.ref, { entityRef: fixture.workObjectRef });
    const lookup = (ref?: string) =>
      ref ? liveInstance(prior.get(ref)) : undefined;
    for (const diagnostic of plan.diagnostics) {
      const reads = plan.source.scenes.some((scene) =>
        scene.steps.some(
          (s) => s.kind === 'operation' && s.operation.action === 'read',
        ),
      );
      if (
        reads &&
        plan.source.prerequisites?.length &&
        (diagnostic.code.includes('prerequisite') ||
          diagnostic.code === 'story_unavailable')
      )
        diagnostics.push(
          errorDiagnostic(
            'API_READ_PREREQUISITE_INVALID',
            diagnostic.message,
            plan.storyId,
          ),
        );
      diagnostics.push(
        errorDiagnostic(
          reads ? 'API_READ_STORY_INVALID' : 'API_STORY_PLAN_INVALID',
          diagnostic.message,
          plan.storyId,
          diagnostic.path.join('/'),
        ),
      );
    }
    for (const row of plan.rows) {
      const { ref, step, actorRef, entityRef, contextRef, rootEntityRef } = row;
      const target = lookup(row.targetRef);
      const parent = lookup(row.parentRef);
      const rightType = lookup(row.entitlementRef)?.entityRef;
      const sourceStepRef = row.targetRef ?? row.parentRef;
      const sourceRoute =
        sourceStepRef && (target || parent)
          ? bindings.get(sourceStepRef)
          : undefined;
      let route: DeliveryRoute | undefined;
      if ('workObjectRef' in step || step.operation === 'issue') {
        const command = commands.get(ref);
        const status = expectedStoryRejectionStatus(step);
        route =
          command?.route ??
          ((status === 401 || status === 403) && !command?.referenceIssues
            ? command?.candidateRoute
            : undefined);
        if (!route) continue;
      } else if ('entityRef' in step) {
        if (contextRef && rootEntityRef) {
          const operation: ResourceOperation = {
            ...step,
            actingRoleRef: actorRef,
            parentStepRef: row.parentRef,
            targetStepRef: row.targetRef,
            uses: row.uses,
            entitlementRef: row.entitlementRef,
            values: 'values' in step ? (step.values ?? {}) : {},
          };
          route = domainBinding(
            model,
            routes,
            { contextRef, rootEntityRef },
            operation,
            lookup,
            navigation,
            sourceRoute,
          )?.route;
        }
        if (!route) {
          diagnostics.push(
            errorDiagnostic(
              'API_DOMAIN_OPERATION_INVALID',
              `领域操作 ${row.instanceId} 未匹配唯一且授权的接口`,
              plan.storyId,
              row.instanceId,
            ),
          );
          continue;
        }
        if (
          step.operation === 'delete' &&
          target &&
          expectedStoryRejectionStatus(step) === undefined
        )
          target.deleted = true;
      } else {
        const readKind =
          step.readKind ??
          (step.operation === 'read'
            ? 'canonical_detail'
            : sourceStepRef
              ? 'contextual_collection'
              : 'top_level_collection');
        const carrier = sourceRoute ?? target ?? parent;
        if (
          contextRef &&
          (step.operation === 'list') === readKind.endsWith('_collection')
        )
          route = query(
            contextRef,
            {
              ...step,
              targetEntityRef: entityRef,
              readKind,
              sourceStepRef,
              entitlementRef: row.entitlementRef,
            },
            carrier,
            rightType,
          );
        if (!route) {
          diagnostics.push(
            errorDiagnostic(
              'API_READ_STORY_INVALID',
              `查阅步骤 ${row.instanceId} 未匹配唯一且授权的 GET`,
              plan.storyId,
              row.instanceId,
            ),
          );
          continue;
        }
      }
      bindings.set(ref, route);
      if (rightType) entitlementTypes.set(ref, rightType);
      if (row.output?.cardinality === 'one') {
        const instance =
          target && 'operation' in step && !isStoryNavigationRead(step)
            ? target
            : { entityRef, parent };
        prior.set(ref, instance);
      }
    }
    return { bindings, diagnostics, entitlementTypes, results, flow };
  };
}

export function bindPlanOperations(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
  plan: StoryExecutionPlan,
) {
  return createPlanBinder(model, routes)(plan);
}

export function bindQueryPrograms(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
  reads?: readonly QueryProgram[],
) {
  const diagnostics: Diagnostic[] = [];
  const bindings = new Map<string, DeliveryRoute>();
  const entitlementTypes = new Map<string, string>();
  const results = new Map<string, DeliveryRoute[]>();
  if (!reads) {
    const bind = createPlanBinder(model, routes);
    for (const plan of selectStoryPlans(model)) {
      const bound = bind(plan);
      for (const diagnostic of bound.diagnostics)
        if (diagnostic.code.startsWith('API_READ_'))
          diagnostics.push(diagnostic);
      for (const row of plan.rows) {
        if (row.action.action !== 'read') continue;
        const route = bound.bindings.get(row.ref);
        if (!route) continue;
        const key =
          plan.composite || row.storyId !== plan.storyId
            ? row.instanceId
            : row.ref;
        bindings.set(key, route);
        const right = bound.entitlementTypes.get(row.ref);
        if (right) entitlementTypes.set(key, right);
        const linked = bound.results.get(route.id);
        if (linked) results.set(route.id, linked);
      }
    }
    return { bindings, diagnostics, results, entitlementTypes };
  }
  const query = queryBinder(model, routes, results);
  const resolveQuery = createQueryResolver(model);
  for (const story of reads) {
    const { steps, prerequisiteIssues } = resolveQuery(story);
    for (const { storyId, prefix, reason } of prerequisiteIssues)
      diagnostics.push(
        errorDiagnostic(
          'API_READ_PREREQUISITE_INVALID',
          reason === 'invalid'
            ? `无效前置故事引用 ${prefix}`
            : `缺少前置故事 ${storyId}`,
          story.id,
        ),
      );
    const bound = new Map<number, DeliveryRoute>();
    for (const { step, index, source, entitlement } of steps) {
      const key = `${story.id}#${step.id}`;
      const carrier =
        source?.kind === 'read' ? bound.get(source.index) : source;
      if (step.sourceStepRef !== undefined && !carrier) {
        diagnostics.push(
          errorDiagnostic(
            'API_READ_STORY_INVALID',
            `查阅步骤 ${key} 的来源 ${step.sourceStepRef} 未能绑定`,
            story.id,
            key,
          ),
        );
        continue;
      }
      const rightType =
        entitlement?.kind === 'read'
          ? bound.get(entitlement.index)?.entityRef
          : entitlement?.entityRef;
      const route = query(story.primaryContextRef, step, carrier, rightType);
      if (!route) {
        diagnostics.push(
          errorDiagnostic(
            'API_READ_STORY_INVALID',
            `查阅步骤 ${key} 未匹配唯一且授权的 GET`,
            story.id,
            key,
          ),
        );
        continue;
      }
      bound.set(index, route);
      bindings.set(key, route);
      if (rightType) entitlementTypes.set(key, rightType);
    }
  }
  return { bindings, diagnostics, results, entitlementTypes };
}
