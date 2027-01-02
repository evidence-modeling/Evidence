import {
  expectedStoryRejectionStatus,
  isEvidenceCreation,
  isQuery,
  isStoryNavigationRead,
  resolveStoryReadKind,
  createQueryResolver,
  resolveParticipantAccess,
  operationDependencies,
  selectStoryPlans,
  type StoryExecutionPlan,
  type ResourceProgram,
  type ResourceOperation,
  type QueryProgram,
  type QueryOperation,
} from '@evidence/model-core';
import { isPartyRole, type DomainModelDocument } from '@evidence/schema';
import type { DeliveryRoute } from './routes.js';
import { createStoryFlowBinder } from './storyBinding.js';
import { grantsAccess, isCanonicalDetailRoute } from './routeHelpers.js';
import { weaveHypermedia, type HypermediaGraph } from '../hypermedia/weaver.js';
import { errorDiagnostic, type Diagnostic } from '../diagnostics.js';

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
        !candidate.targetRef &&
        candidate.readKind === 'canonical_detail')
    ) {
      prior.set(candidate.id, {
        entityRef: candidate.objectRef,
        parent: lookup(candidate.parentRef),
      });
      continue;
    }
    const target = lookup(candidate.targetRef);
    if (target?.entityRef !== candidate.objectRef) continue;
    if (candidate.operation === 'delete') target.deleted = true;
    else prior.set(candidate.id, target);
  }
  return lookup;
}

function domainBinding(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
  story: Pick<
    ResourceProgram,
    'contextRef' | 'rootEntityRef' | 'prerequisites'
  >,
  step: Pick<
    ResourceOperation,
    | 'operation'
    | 'objectRef'
    | 'actorRef'
    | 'halRel'
    | 'readKind'
    | 'scope'
    | 'expect'
    | 'actorSlot'
  >,
  refs: Readonly<
    Pick<
      ResourceOperation,
      'parentRef' | 'targetRef' | 'entitlementRef' | 'uses'
    >
  >,
  lookup: (ref?: string) => Instance | undefined,
  navigation: () => HypermediaGraph,
  sourceRoute?: DeliveryRoute,
) {
  const { operation, objectRef, actorRef, halRel } = step;
  const { parentRef, targetRef, entitlementRef, uses } = refs;
  const query = operation === 'list' || operation === 'read';
  const actor = model.entities.find(({ id }) => id === actorRef);
  if (!isPartyRole(actor) || (!query && actor.contextRef !== story.contextRef))
    return undefined;
  const parent = operation === 'create' || operation === 'list';
  if (parent ? targetRef : parentRef) return undefined;
  const ref = parent ? parentRef : targetRef;
  const source = lookup(ref);
  if (
    (ref && !source) ||
    (entitlementRef && !lookup(entitlementRef)) ||
    (uses && Object.values(uses).some((name) => !lookup(name)))
  )
    return undefined;
  if (parent) {
    if (
      objectRef === story.rootEntityRef
        ? source
        : !source && !halRel && !story.prerequisites?.length
    )
      return undefined;
  } else if (
    !isStoryNavigationRead(step) &&
    !(operation === 'read' && !ref && step.readKind === 'canonical_detail') &&
    source?.entityRef !== objectRef
  )
    return undefined;

  let route: DeliveryRoute | undefined;
  if (query) {
    const kind = resolveStoryReadKind(operation, step.readKind, parentRef);
    if ((operation === 'list') !== kind.endsWith('_collection'))
      return undefined;
    route = selectQuery(
      routes,
      story.contextRef,
      objectRef,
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
        candidate.entityRef === objectRef &&
        candidate.domainWrite?.rootRef === story.rootEntityRef &&
        candidate.purpose === operation,
    );
  }
  if (
    !route ||
    !Object.values(route.parameterEntityRefs).includes(story.rootEntityRef)
  )
    return undefined;
  const entitlementTypeRef = lookup(entitlementRef)?.entityRef;
  const entity = model.entities.find((e) => e.id === objectRef);
  if (entity?.category !== 'participant') return;
  if (!expectsDenial(step)) {
    const grant = resolveParticipantAccess(
      entity,
      operation,
      actorRef,
      entitlementTypeRef,
    );
    if (
      !grant ||
      (query && grant.scope !== (step.scope ?? 'authorized')) ||
      (grant.scope !== 'public' &&
        !route.allowedPartyRoleRefs.includes(actorRef))
    )
      return;
    if (
      route.operationUses &&
      !route.operationUses.some(
        (use) =>
          use.origin === 'explicit' &&
          use.operation === operation &&
          use.actorRef === actorRef &&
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
    step: Pick<
      QueryOperation,
      | 'operation'
      | 'objectRef'
      | 'actorRef'
      | 'halRel'
      | 'scope'
      | 'expect'
      | 'actorSlot'
    > & { readKind?: QueryOperation['readKind'] | undefined },
    refs: Readonly<
      Pick<QueryOperation, 'parentRef' | 'targetRef' | 'entitlementRef'>
    >,
    carrier: { entityRef: string; id?: string } | undefined,
    rightType: string | undefined,
  ) => {
    const { operation } = step;
    const { parentRef, targetRef, entitlementRef } = refs;
    if ((operation === 'list' ? targetRef : parentRef) !== undefined) return;
    if (
      (operation === 'list' ? parentRef : targetRef) !== undefined &&
      !carrier
    )
      return;
    const kind = resolveStoryReadKind(operation, step.readKind, parentRef);
    if ((operation === 'list') !== kind.endsWith('_collection')) return;
    const poll = kind === 'async_poll_result';
    if (step.halRel || poll) graph ??= weaveHypermedia(model, routes, routes);
    const route = selectQuery(
      routes,
      contextRef,
      step.objectRef,
      kind,
      carrier,
      step.halRel,
      graph,
    );
    const actor = entities.get(step.actorRef);
    const entity = entities.get(step.objectRef);
    const right = rightType && entities.get(rightType);
    if (
      !route ||
      !isPartyRole(actor) ||
      (entitlementRef &&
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

function hasReadOperation(plan: StoryExecutionPlan) {
  return plan.source.scenes.some((scene) =>
    scene.steps.some(
      (step) => step.kind === 'operation' && step.operation.action === 'read',
    ),
  );
}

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
      prior.set(fixture.ref, { entityRef: fixture.objectRef });
    const lookup = (ref?: string) =>
      ref ? liveInstance(prior.get(ref)) : undefined;
    for (const diagnostic of plan.diagnostics) {
      if (
        plan.source.prerequisites?.length &&
        (diagnostic.code.includes('prerequisite') ||
          diagnostic.code === 'story_unavailable') &&
        hasReadOperation(plan)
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
          'API_STORY_PLAN_INVALID',
          diagnostic.message,
          plan.storyId,
          diagnostic.path.join('/'),
        ),
      );
    }
    for (const row of plan.rows) {
      const { ref, step, contextRef, rootEntityRef } = row;
      const target = lookup(row.targetRef);
      const parent = lookup(row.parentRef);
      const rightType = lookup(row.entitlementRef)?.entityRef;
      const sourceRef = row.targetRef ?? row.parentRef;
      const sourceRoute =
        sourceRef && (target || parent) ? bindings.get(sourceRef) : undefined;
      let route: DeliveryRoute | undefined;
      if (isEvidenceCreation(step)) {
        const command = commands.get(ref);
        const status = expectedStoryRejectionStatus(step);
        route =
          command?.route ??
          ((status === 401 || status === 403) && !command?.referenceIssues
            ? command?.candidateRoute
            : undefined);
        if (!route) continue;
      } else if (step.objectKind === 'resource') {
        if (contextRef && rootEntityRef) {
          route = domainBinding(
            model,
            routes,
            { contextRef, rootEntityRef },
            step,
            row,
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
        if (contextRef)
          route = query(
            contextRef,
            step,
            row,
            sourceRoute ?? target ?? parent,
            rightType,
          );
        if (!route) {
          diagnostics.push(
            errorDiagnostic(
              'API_READ_OPERATION_INVALID',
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
          target && !isStoryNavigationRead(step)
            ? target
            : { entityRef: step.objectRef, parent };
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
        if (
          diagnostic.code.startsWith('API_READ_') ||
          (diagnostic.code === 'API_STORY_PLAN_INVALID' &&
            hasReadOperation(plan))
        )
          diagnostics.push(diagnostic);
      for (const row of plan.rows) {
        if (!isQuery(row.step)) continue;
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
      const sourceRef =
        step.operation === 'list' ? step.parentRef : step.targetRef;
      if (sourceRef !== undefined && !carrier) {
        diagnostics.push(
          errorDiagnostic(
            'API_READ_OPERATION_INVALID',
            `查阅步骤 ${key} 的来源 ${sourceRef} 未能绑定`,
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
      const route = query(
        story.primaryContextRef,
        step,
        step,
        carrier,
        rightType,
      );
      if (!route) {
        diagnostics.push(
          errorDiagnostic(
            'API_READ_OPERATION_INVALID',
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
