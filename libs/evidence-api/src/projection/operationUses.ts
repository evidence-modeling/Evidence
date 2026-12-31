import {
  expectedStoryRejectionStatus,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  aggregateTree,
  storyExecutionIndex,
  storyExecutionPlans,
  type StoryExecutionRow,
  resolveParticipantAccess,
} from '@evidence/model-core';
import { errorDiagnostic } from '../diagnostics.js';
import { grantsAccess } from './routeHelpers.js';
import { weaveHypermedia } from '../hypermedia/weaver.js';
import type { HypermediaGraph } from '../hypermedia/format.js';
import type { OperationUse } from '../schemas/apiProjectionSchema.js';
import { domainBinding, bindReadStories } from './readStoryBinding.js';
import type { DeliveryRoute } from './routes.js';
import { bindStoryFlowsToRoutes, type BoundStoryStep } from './storyBinding.js';

type Dependency = Extract<
  OperationUse,
  { origin: 'required_dependency' }
>['dependency'];

/** Only actual operations, not every step of a referenced template (a prefix can stop early). */
function sceneInstances(model: DomainModelDocument) {
  const projected = new Map(
    storyExecutionIndex(model).businessStories.map((s) => [
      s.id,
      new Map(
        s.scenes.flatMap((scene) =>
          scene.kind === 'narrative'
            ? []
            : [[scene.id, scene.storyRef] as const],
        ),
      ),
    ]),
  );
  const instances = new Map<string, StoryExecutionRow[]>();
  for (const plan of storyExecutionPlans(model)) {
    if (!plan.composite) continue;
    for (const row of plan.rows) {
      const template = projected.get(plan.storyId)?.get(row.sceneId);
      const key =
        (template &&
        !row.issue?.callStack &&
        (!row.issue || row.issue.origin === 'local')
          ? template
          : row.storyId) +
        '#' +
        row.stepId;
      const group = instances.get(key);
      if (group) group.push(row);
      else instances.set(key, [row]);
    }
  }
  return instances;
}

function contextualize(
  use: OperationUse,
  row: StoryExecutionRow,
): OperationUse {
  const { rootId: businessStoryId, sceneId } = row;
  function target(key: string) {
    if (use.origin === 'explicit' || use.dependency === 'strong-etag')
      return row.targetRef ?? row.parentRef;
    if (!key.includes('#')) return sceneId + '#' + key;
    if (key.startsWith(row.storyId + '#'))
      return sceneId + key.slice(row.storyId.length);
    return key;
  }
  const targetRef = use.targetRef && target(use.targetRef);
  return {
    ...use,
    storyId: row.storyId,
    businessStoryId,
    sceneId,
    ...(targetRef && { targetRef: businessStoryId + '/' + targetRef }),
    ...(row.entitlementRef &&
      use.entitlementRef && {
        entitlementRef: businessStoryId + '/' + row.entitlementRef,
      }),
  };
}

function dependencies({ source }: BoundStoryStep) {
  return [
    ...source.basedOn,
    ...Object.values(source.pathParameters ?? {}).map(({ stepRef }) => stepRef),
  ];
}

function resultOf(
  request: BoundStoryStep,
  steps: readonly BoundStoryStep[],
  entityRef: string,
) {
  const descendants = new Set([request.ref]);
  for (const step of steps) {
    if (
      !step.route ||
      !dependencies(step).some((ref) => descendants.has(ref)) ||
      expectedStoryRejectionStatus(step.source)
    )
      continue;
    descendants.add(step.ref);
    if (
      step.route.purpose === 'confirm' &&
      step.workObjectRef === entityRef &&
      [200, 201, 202].includes(step.expectedStatus)
    )
      return step;
  }
  return undefined;
}

/** Bind once per source operation. Repeated scene invocations retain separate provenance. */
export function compileOperationUses(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
) {
  const byId = new Map(routes.map((route) => [route.id, route]));
  const { businessStories, readStories, domainStories } =
    storyExecutionIndex(model);
  const instances = businessStories.length ? sceneInstances(model) : undefined;
  const byRoute = new Map<string, OperationUse[]>();
  const active = new Set<string>();
  const { bindings, diagnostics, results, entitlementTypes } = bindReadStories(
    model,
    routes,
    readStories,
  );
  const domains = new Set(
    model.entities
      .filter((e) => e.category === 'context' && e.kind === 'domain')
      .map((e) => e.id),
  );
  function add(route: DeliveryRoute, use: OperationUse) {
    active.add(route.entityRef);
    const entries = byRoute.get(route.id) ?? [];
    const scenes = instances?.get(use.storyId + '#' + use.stepId);
    if (scenes)
      for (const scene of scenes) entries.push(contextualize(use, scene));
    else entries.push(use);
    byRoute.set(route.id, entries);
  }
  const dependenciesSeen = new Set<string>();
  function requireRead(
    route: DeliveryRoute | undefined,
    source: Pick<OperationUse, 'storyId' | 'stepId' | 'actorRef'>,
    dependency: Dependency,
    targetRef?: string,
  ) {
    const isDomain = route && domains.has(route.contextRef);
    const grant =
      isDomain &&
      route.access?.find(
        (g) =>
          !('entitlementTypeRef' in g) &&
          (g.scope === 'public' || g.roleRefs.includes(source.actorRef)),
      );
    if (
      !route ||
      (isDomain && !grant) ||
      (route.allowedPartyRoleRefs.length &&
        !route.allowedPartyRoleRefs.includes(source.actorRef))
    ) {
      diagnostics.push(
        errorDiagnostic(
          'API_READ_DEPENDENCY_INVALID',
          `缺少已授权的必要读取 ${dependency}`,
          source.storyId,
          source.stepId,
        ),
      );
      return;
    }
    const key = `${source.storyId}#${source.stepId}:${source.actorRef}:${route.id}:${dependency}:${targetRef ?? ''}`;
    if (dependenciesSeen.has(key)) return;
    dependenciesSeen.add(key);
    add(route, {
      storyId: source.storyId,
      stepId: source.stepId,
      actorRef: source.actorRef,
      origin: 'required_dependency',
      system: domains.has(route.contextRef) ? 'domain' : 'fulfillment',
      operation: 'read',
      dependency,
      scope:
        dependency === 'strong-etag'
          ? 'own'
          : grant && grant.scope !== 'global'
            ? grant.scope
            : 'actor',
      ...(targetRef && { targetRef }),
    });
  }
  for (const story of readStories) {
    for (const step of story.steps) {
      const key = `${story.id}#${step.id}`;
      const route = bindings.get(key);
      const entitlementTypeRef = entitlementTypes.get(key);
      if (!route) continue;
      const use: OperationUse = {
        origin: 'explicit',
        system: domains.has(route.contextRef) ? 'domain' : 'fulfillment',
        operation: step.readKind.endsWith('_collection') ? 'list' : 'read',
        storyId: story.fulfillmentStoryRef ?? story.id,
        stepId: step.id,
        actorRef: step.actorRef,
        scope: step.scope ?? 'authorized',
        ...(step.actorSlot && { actorSlot: step.actorSlot }),
        ...(step.sourceStepRef && { targetRef: step.sourceStepRef }),
        ...(entitlementTypeRef && { entitlementTypeRef }),
        ...(step.queryParams && { queryParams: step.queryParams }),
        ...(step.entitlementRef && { entitlementRef: step.entitlementRef }),
        ...(step.deniedActorRefs && { deniedActorRefs: step.deniedActorRefs }),
        ...(step.expect && {
          expectedStatus: expectedStoryRejectionStatus(step),
        }),
      };
      add(route, use);
      if (step.readKind === 'async_poll_result' && grantsAccess(use))
        for (const result of results.get(route.id) ?? [])
          requireRead(result, use, 'async-result');
    }
  }
  const forest = domainStories.length ? aggregateTree(model) : undefined;
  for (const story of domainStories) {
    for (const step of story.steps) {
      active.add(step.entityRef);
      const binding = domainBinding(model, routes, story, step);
      if (!binding) {
        diagnostics.push(
          errorDiagnostic(
            'API_DOMAIN_OPERATION_INVALID',
            `领域操作 ${story.id}#${step.id} 未匹配唯一且授权的接口`,
            story.id,
            step.id,
          ),
        );
        continue;
      }
      const { route, entitlementTypeRef } = binding;
      const targetRef = step.targetStepRef ?? step.parentStepRef;
      const use: OperationUse = {
        origin: 'explicit',
        system: 'domain',
        operation: step.operation,
        storyId: story.id,
        stepId: step.id,
        actorRef: step.actingRoleRef,
        scope: route.method === 'GET' ? (step.scope ?? 'authorized') : 'actor',
        ...(entitlementTypeRef && { entitlementTypeRef }),
        ...(step.actorSlot && { actorSlot: step.actorSlot }),
        ...(targetRef && { targetRef }),
        ...(step.queryParams && { queryParams: step.queryParams }),
        ...(step.entitlementRef && { entitlementRef: step.entitlementRef }),
        ...(step.deniedActorRefs && { deniedActorRefs: step.deniedActorRefs }),
        ...(step.expect && {
          expectedStatus: expectedStoryRejectionStatus(step),
        }),
      };
      add(route, use);
      if (route.domainWrite?.requiresIfMatch && grantsAccess(use)) {
        const resource =
          step.operation === 'create'
            ? forest?.get(step.entityRef)?.parentRef
            : step.entityRef;
        const node = resource && forest?.get(resource);
        const grant =
          node && resolveParticipantAccess(node.entity, 'read', use.actorRef);
        // A write can reuse an earlier version. It must not invent a GET,
        // nor replace a conditional read by a weaker owner check.
        if (!grant || ('condition' in grant && grant.condition)) continue;
        requireRead(
          byId.get(`route.read.${resource}`),
          use,
          'strong-etag',
          targetRef,
        );
      }
    }
  }
  const flows = bindStoryFlowsToRoutes(model, routes);
  const seen = new Set<string>();
  let graph: HypermediaGraph | undefined;
  const navigation = () => (graph ??= weaveHypermedia(model, routes, routes));
  for (const flow of flows) {
    const facts = new Map(flow.steps.map((step) => [step.ref, step]));
    const fixtures = new Map(
      flow.fixtures.map((fixture) => [fixture.ref, fixture]),
    );
    for (const step of flow.steps) {
      const { source, storyId, stepId, actorRef } = step;
      const status = expectedStoryRejectionStatus(source);
      const route =
        step.route ??
        (status === 403 && !step.referenceIssues
          ? step.candidateRoute
          : undefined);
      active.add(step.workObjectRef);
      if (!route) continue;
      const key = `${storyId}#${stepId}:${route.id}:${actorRef}`;
      const use: OperationUse = {
        origin: 'explicit',
        system: 'fulfillment',
        operation: 'issue',
        scope: 'actor',
        storyId,
        stepId,
        actorRef,
        ...(source.deniedActorRefs && {
          deniedActorRefs: source.deniedActorRefs,
        }),
        ...(status && { expectedStatus: status }),
      };
      if (!seen.has(key)) {
        seen.add(key);
        add(route, use);
      }
      if (!grantsAccess(use)) continue;
      if (route.breachBranch) {
        const remedy = byId.get(`route.read.${route.entityRef}`);
        if (remedy?.allowedPartyRoleRefs.includes(actorRef))
          requireRead(remedy, use, 'hal', stepId);
      }
      if (step.expectedStatus === 202) {
        const poll = byId.get(`route.read.${route.entityRef}`);
        requireRead(poll, use, 'async-poll', stepId);
        for (const link of navigation().links) {
          if (link.sourceRouteId !== poll?.id || link.rel !== 'ev:result')
            continue;
          const result = byId.get(link.targetRouteId)!;
          const confirmation = resultOf(step, flow.steps, result.entityRef);
          if (!confirmation) continue;
          const reader = result.allowedPartyRoleRefs.includes(actorRef)
            ? actorRef
            : confirmation.actorRef;
          requireRead(
            result,
            { storyId, stepId, actorRef: reader },
            'async-result',
            confirmation.storyId === storyId
              ? confirmation.stepId
              : confirmation.ref,
          );
        }
      }
      // Follow the issuing response directly within a role. A hand-off needs
      // the upstream representation only when it actually advertises the action.
      const parents = new Set(dependencies(step));
      for (const ref of parents) {
        const fixture = fixtures.get(ref);
        if (fixture) {
          for (const ancestor of fixture.dependsOn) parents.add(ancestor);
          for (const { stepRef } of Object.values(fixture.pathParameters ?? {}))
            parents.add(stepRef);
          const detail = byId.get(`route.read.${fixture.workObjectRef}`);
          if (
            detail?.access?.some(
              (grant) =>
                grant.scope === 'public' ||
                (!('entitlementTypeRef' in grant) &&
                  grant.roleRefs.includes(actorRef)),
            ) &&
            !byRoute
              .get(detail.id)
              ?.some(
                (u) =>
                  u.scope === 'public' ||
                  u.scope === 'own' ||
                  u.deniedActorRefs?.includes(actorRef),
              )
          )
            requireRead(detail, step, 'fixture', ref);
          continue;
        }
        const parent = facts.get(ref);
        if (!parent || (parent.actorRef === actorRef && !route.breachBranch))
          continue;
        const detail = byId.get(`route.read.${parent.workObjectRef}`);
        if (!detail || !detail.allowedPartyRoleRefs.includes(actorRef))
          continue;
        if (
          byRoute
            .get(detail.id)
            ?.some(
              (u) =>
                u.origin === 'explicit' &&
                (u.actorRef === actorRef ||
                  u.scope === 'public' ||
                  u.scope === 'own' ||
                  u.deniedActorRefs?.includes(actorRef)),
            )
        )
          continue;
        if (
          navigation().affordances.some(
            (a) =>
              a.sourceRouteId === detail.id && a.targetRouteId === route.id,
          )
        )
          requireRead(
            detail,
            use,
            'hal',
            parent.storyId === step.storyId ? parent.stepId : ref,
          );
      }
    }
  }
  return { byRoute, active, diagnostics };
}
