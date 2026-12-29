import { createReadStoryResolver, storySources } from '@evidence/model-core';
import {
  expectedStoryRejectionStatus,
  isPartyRole,
  isStoryNavigationRead,
  storyDependencyOutputs,
  type AggregateStory,
  type DomainModelDocument,
  type DomainStoryStep,
  type ReadStoryStep,
} from '@evidence/schema';
import type { DeliveryRoute } from './routes.js';
import { isCanonicalDetailRoute } from './routeHelpers.js';
import { weaveHypermedia, type HypermediaGraph } from '../hypermedia/weaver.js';
import { errorDiagnostic, type Diagnostic } from '../diagnostics.js';

// A negative authorization example must still locate the operation under test.
// A business failure (e.g. conflict or invalid data) needs an authorized caller.
function expectsDenial(step: DomainStoryStep | ReadStoryStep) {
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
  kind: ReadStoryStep['readKind'],
  source: { entityRef: string; id?: string } | undefined,
  rel: string | undefined,
  graph: HypermediaGraph | undefined,
) {
  const poll = kind === 'async_poll_result';
  const detail = kind === 'canonical_detail' || poll;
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
        ((!rel || poll) && !isCanonicalDetailRoute(route))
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

/** Resolve references in authored order, not the optional display sequence. */
function domainReferences(
  model: DomainModelDocument,
  story: AggregateStory,
  step: DomainStoryStep,
) {
  type Instance = { entityRef: string; parent?: Instance; deleted?: true };
  const prior = new Map<string, Instance>();
  if (story.prerequisites?.length) {
    const set = storySources(model);
    const systems = new Map(
      [...set.domainStories, ...set.fulfillmentStories].map(
        (item) => [item.id, item] as const,
      ),
    );
    const owner = systems.get(story.id);
    if (owner) {
      const imported = new Map<string, Instance>();
      for (const [name, output] of storyDependencyOutputs(owner, systems)) {
        const value = imported.get(output.ref) ?? { entityRef: output.type };
        imported.set(output.ref, value);
        prior.set(name, value);
      }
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
    for (let value = instance; value; value = value.parent)
      if (value.deleted) return undefined;
    return instance;
  };
  for (const candidate of story.steps) {
    if (candidate.id === step.id) break;
    if (
      expectedStoryRejectionStatus(candidate) !== undefined ||
      candidate.operation === 'list'
    )
      continue;
    if (candidate.operation === 'create' || isStoryNavigationRead(candidate)) {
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

/** Select a candidate without granting it to the caller. */
export function bindDomainOperation(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
  story: AggregateStory,
  step: DomainStoryStep,
): DeliveryRoute | undefined {
  const { operation, entityRef, actingRoleRef, halRel } = step;
  const query = operation === 'list' || operation === 'read';
  const actor = model.entities.find(({ id }) => id === actingRoleRef);
  if (!isPartyRole(actor) || (!query && actor.contextRef !== story.contextRef))
    return undefined;
  const parent = operation === 'create' || operation === 'list';
  if (parent ? step.targetStepRef : step.parentStepRef) return undefined;
  const ref = parent ? step.parentStepRef : step.targetStepRef;
  const lookup = domainReferences(model, story, step);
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
  } else if (!isStoryNavigationRead(step) && source?.entityRef !== entityRef)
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
      source,
      halRel,
      halRel ? weaveHypermedia(model, routes, routes) : undefined,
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
  if (
    !expectsDenial(step) &&
    (!query || route.allowedPartyRoleRefs.length) &&
    !route.allowedPartyRoleRefs.includes(actingRoleRef)
  )
    return undefined;
  return route;
}

export function bindReadStories(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
) {
  const diagnostics: Diagnostic[] = [];
  const bindings = new Map<string, DeliveryRoute>();
  const results = new Map<string, DeliveryRoute[]>();
  const entities = new Map(model.entities.map((e) => [e.id, e]));
  const resolveReadStory = createReadStoryResolver(model);
  let graph: HypermediaGraph | undefined;
  for (const story of model.readStories) {
    const { steps, prerequisiteIssues } = resolveReadStory(story);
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
    for (const { step, index, source } of steps) {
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
      const poll = step.readKind === 'async_poll_result';
      if (step.halRel || poll) graph ??= weaveHypermedia(model, routes, routes);
      const route = selectQuery(
        routes,
        story.primaryContextRef,
        step.targetEntityRef,
        step.readKind,
        carrier,
        step.halRel,
        graph,
      );
      const actor = entities.get(step.actorRef);
      if (
        !route ||
        !isPartyRole(actor) ||
        (!expectsDenial(step) &&
          route.allowedPartyRoleRefs.length &&
          !route.allowedPartyRoleRefs.includes(step.actorRef))
      ) {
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
      if (poll && graph && !results.has(route.id)) {
        const linked = new Set(
          graph.links
            .filter(
              (l) => l.sourceRouteId === route.id && l.rel === 'ev:result',
            )
            .map((l) => l.targetRouteId),
        );
        results.set(
          route.id,
          routes.filter((r) => r.method === 'GET' && linked.has(r.id)),
        );
      }
      bound.set(index, route);
      bindings.set(key, route);
    }
  }
  return { bindings, diagnostics, results };
}
