import {
  expectedStoryRejectionStatus,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  aggregateTree,
  type AggregateNode,
  selectStoryPlans,
  resolveParticipantAccess,
} from '@evidence/model-core';
import { errorDiagnostic, type Diagnostic } from '../diagnostics.js';
import { grantsAccess } from './routeHelpers.js';
import { weaveHypermedia } from '../hypermedia/weaver.js';
import type { HypermediaGraph } from '../hypermedia/format.js';
import type { OperationUse } from '../schemas/apiProjectionSchema.js';
import { createPlanBinder } from './readStoryBinding.js';
import type { DeliveryRoute } from './routes.js';
import type { BoundStoryStep } from './storyBinding.js';

type Dependency = Extract<
  OperationUse,
  { origin: 'required_dependency' }
>['dependency'];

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

/** A source sample is not an invocation. Only selected roots contribute permissions. */
export function compileOperationUses(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
) {
  const byId = new Map(routes.map((route) => [route.id, route]));
  const bind = createPlanBinder(model, routes);
  const byRoute = new Map<string, OperationUse[]>();
  const active = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  const domains = new Set(
    model.entities
      .filter((e) => e.category === 'context' && e.kind === 'domain')
      .map((e) => e.id),
  );
  function add(route: DeliveryRoute, use: OperationUse) {
    active.add(route.entityRef);
    const entries = byRoute.get(route.id) ?? [];
    entries.push(use);
    byRoute.set(route.id, entries);
  }
  const dependenciesSeen = new Set<string>();
  function requireRead(
    route: DeliveryRoute | undefined,
    source: OperationUse,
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
          source.businessStoryId ?? source.storyId,
          source.instanceId,
        ),
      );
      return;
    }
    const key = `${source.instanceId}:${source.actorRef}:${route.id}:${dependency}:${targetRef ?? ''}`;
    if (dependenciesSeen.has(key)) return;
    dependenciesSeen.add(key);
    add(route, {
      instanceId: source.instanceId,
      storyId: source.storyId,
      stepId: source.stepId,
      ...(source.businessStoryId && {
        businessStoryId: source.businessStoryId,
        sceneId: source.sceneId,
      }),
      actorRef: source.actorRef,
      ...(source.actorSlot && { actorSlot: source.actorSlot }),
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
  let forest: Map<string, AggregateNode> | undefined;
  let graph: HypermediaGraph | undefined;
  const navigation = () => (graph ??= weaveHypermedia(model, routes, routes));
  const commands = [];
  for (const plan of selectStoryPlans(model, { rootsOnly: true })) {
    const bound = bind(plan);
    diagnostics.push(...bound.diagnostics);
    const uses = new Map<
      string,
      { use: OperationUse; inputs: Record<string, string> }
    >();
    for (const row of plan.rows) {
      const {
        storyId,
        stepId,
        sceneId,
        instanceId,
        entityRef,
        actorRef,
        step,
      } = row;
      active.add(entityRef);
      const route = bound.bindings.get(row.ref);
      if (!route) continue;
      const operation = 'workObjectRef' in step ? 'issue' : step.operation;
      const contextual =
        plan.composite || storyId !== plan.storyId || sceneId !== storyId;
      const target = row.targetRef ?? row.parentRef;
      const entitlementTypeRef = bound.entitlementTypes.get(row.ref);
      const expectedStatus = expectedStoryRejectionStatus(step);
      const deniedActorRefs =
        row.issue?.deniedActorRefs ?? step.deniedActorRefs;
      const use: OperationUse = {
        origin: 'explicit',
        storyId,
        stepId,
        actorRef,
        instanceId,
        ...(contextual && { businessStoryId: plan.storyId, sceneId }),
        ...('entityRef' in step
          ? { system: 'domain', operation: step.operation }
          : {
              system: 'fulfillment',
              operation: 'workObjectRef' in step ? 'issue' : step.operation,
            }),
        scope:
          'scope' in step
            ? step.scope
            : route.method === 'GET'
              ? 'authorized'
              : 'actor',
        ...('actorSlot' in step &&
          step.actorSlot && { actorSlot: step.actorSlot }),
        ...(target && { targetRef: `${plan.storyId}/${target}` }),
        ...(row.entitlementRef && {
          entitlementRef: `${plan.storyId}/${row.entitlementRef}`,
        }),
        ...(entitlementTypeRef && { entitlementTypeRef }),
        ...('queryParams' in step &&
          step.queryParams && { queryParams: step.queryParams }),
        ...(deniedActorRefs && { deniedActorRefs }),
        ...(expectedStatus && { expectedStatus }),
      };
      add(route, use);
      if (!grantsAccess(use)) continue;
      if (operation === 'issue')
        uses.set(row.ref, { use, inputs: row.bindings });
      if (
        !expectedStatus &&
        'readKind' in step &&
        step.readKind === 'async_poll_result'
      )
        for (const result of bound.results.get(route.id) ?? [])
          requireRead(result, use, 'async-result', use.targetRef);
      if (route.domainWrite?.requiresIfMatch) {
        forest ??= aggregateTree(model);
        const resource =
          operation === 'create' ? forest.get(entityRef)?.parentRef : entityRef;
        const node = resource && forest.get(resource);
        const grant =
          node && resolveParticipantAccess(node.entity, 'read', actorRef);
        // A conditional read must not be broadened into a version lookup.
        if (!grant || ('condition' in grant && grant.condition)) continue;
        requireRead(
          byId.get(`route.read.${resource}`),
          use,
          'strong-etag',
          use.targetRef,
        );
      }
    }
    if (bound.flow && uses.size) commands.push({ flow: bound.flow, uses });
  }
  // Explicit read policies take precedence, regardless of declaration order.
  for (const { flow, uses } of commands) {
    const facts = new Map(flow.steps.map((step) => [step.ref, step]));
    const fixtures = new Map(
      flow.fixtures.map((fixture) => [fixture.ref, fixture]),
    );
    for (const step of flow.steps) {
      const { route, actorRef } = step;
      const command = uses.get(step.ref);
      if (!route || !command) continue;
      const { use, inputs } = command;
      if (route.breachBranch && !use.expectedStatus) {
        const remedy = byId.get(`route.read.${route.entityRef}`);
        if (remedy?.allowedPartyRoleRefs.includes(actorRef))
          requireRead(remedy, use, 'hal', `${flow.storyId}/${step.ref}`);
      }
      if (step.expectedStatus === 202 && !use.expectedStatus) {
        const poll = byId.get(`route.read.${route.entityRef}`);
        requireRead(poll, use, 'async-poll', `${flow.storyId}/${step.ref}`);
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
            { ...use, actorRef: reader },
            'async-result',
            `${flow.storyId}/${confirmation.ref}`,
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
            requireRead(detail, use, 'fixture', `${flow.storyId}/${ref}`);
          continue;
        }
        // A caller supplying the request as an input is not permission to
        // fetch its representation. The command already has its capture.
        if (Object.values(inputs).includes(ref)) continue;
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
          requireRead(detail, use, 'hal', `${flow.storyId}/${ref}`);
      }
    }
  }
  return { byRoute, active, diagnostics };
}
