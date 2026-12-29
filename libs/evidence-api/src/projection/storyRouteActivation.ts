import { fixedProblem } from '@evidence/delivery-contracts';
import type { DomainModelDocument } from '@evidence/schema';
import { errorDiagnostic } from '../diagnostics.js';
import { compileOperationUses, grantsAccess } from './operationUses.js';
import type { DeliveryRoute } from './routes.js';

/** Candidate addresses never grant access. A denial only tests an existing grant. */
export function resolveEffectiveRoutes(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
) {
  const { byRoute, active, diagnostics } = compileOperationUses(model, routes);
  const provenanceByRouteId = new Map<string, string[]>();
  const effectiveRoutes: DeliveryRoute[] = [];
  const uncoveredCapabilities: DeliveryRoute[] = [];
  for (const route of routes) {
    const uses = byRoute.get(route.id);
    const grants = uses?.filter(grantsAccess);
    if (!uses || !grants?.length) {
      if (active.has(route.entityRef)) uncoveredCapabilities.push(route);
      if (uses)
        diagnostics.push(
          errorDiagnostic(
            'API_OPERATION_UNGRANTED',
            `只有拒绝场景，未声明可调用方 ${route.path}`,
            route.id,
          ),
        );
      continue;
    }
    const conflict = grants.some(
      (use) =>
        use.deniedActorRefs?.length &&
        grants.some(
          (other) =>
            use.scope === other.scope &&
            use.entitlementRef === other.entitlementRef &&
            (other.scope === 'public' ||
              use.deniedActorRefs!.includes(other.actorRef)),
        ),
    );
    if (conflict) {
      diagnostics.push(
        errorDiagnostic(
          'API_READ_ROLE_CONFLICT',
          `操作角色授权冲突 ${route.path}`,
          route.id,
        ),
      );
      continue;
    }
    const sources = [...new Set(grants.map((use) => use.storyId))].sort();
    provenanceByRouteId.set(route.id, sources);
    const reading = route.method === 'GET';
    const publicRead = reading && grants.some((use) => use.scope === 'public');
    const roles = new Set(grants.map((use) => use.actorRef));
    const denied = grants.some((use) => use.deniedActorRefs?.length);
    const protectedRead =
      reading &&
      !publicRead &&
      (denied ||
        grants.some(
          (use) => use.scope === 'own' || use.scope === 'authorized',
        ));
    const restricted = reading || denied || !!route.domainWrite;
    effectiveRoutes.push({
      ...route,
      activatedByStories: sources,
      operationUses: uses,
      ...(protectedRead && { requiresAuth: true }),
      ...(restricted && {
        allowedPartyRoleRefs: publicRead
          ? []
          : [...roles]
              .filter((role) => !route.allowedCallbackRoleRefs?.includes(role))
              .sort(),
        ...(route.allowedCallbackRoleRefs && {
          allowedCallbackRoleRefs: route.allowedCallbackRoleRefs.filter(
            (role) => roles.has(role),
          ),
        }),
        responses:
          publicRead ||
          route.responses.some(
            (r) => r.status === fixedProblem('role.forbidden').status,
          )
            ? route.responses
            : [
                ...route.responses,
                {
                  status: fixedProblem('role.forbidden').status,
                  description: '无权查阅',
                },
              ],
      }),
    });
  }
  return {
    effectiveRoutes,
    provenanceByRouteId,
    uncoveredCapabilities,
    diagnostics,
  };
}
