import type {
  FactInstance,
  FulfillmentRuntime,
  prepareAggregateRuntime,
} from '@evidence/fulfillment';
import {
  decideParticipantRead,
  resolveParticipantAccess,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import { grantsAccess } from '../../projection/routeHelpers.js';
import type { DeliveryRoute } from '../../projection/routes.js';
import type { OperationUse } from '../../schemas/apiProjectionSchema.js';

type Owner = { actor: string; actorRef?: string };
type Aggregates = ReturnType<ReturnType<typeof prepareAggregateRuntime>>;
export type RightAddress = { entityRef: string; address: readonly string[] };

export interface ReadAccess {
  owners: Map<string, Owner>;
  access(
    route: DeliveryRoute,
    actorRef: string | undefined,
    actor: string | undefined,
    query: URLSearchParams,
    entitlement?: RightAddress,
  ): 'role.forbidden' | 'request.malformed' | undefined | ReadDecision;
}

type ReadDecision = (
  id: string,
  data: Readonly<Record<string, unknown>>,
  asOf: string,
  address?: readonly string[],
  fact?: FactInstance,
) => 'allowed' | 'weak' | 'forbidden' | 'missing';

export interface ReadPolicy {
  /** Optional additional restriction. Cannot replace the model or supply an entitlement. */
  authorizeRead?: (request: {
    use: OperationUse;
    actor?: string;
    actorRef?: string;
    asOf: string;
    target: {
      type: string;
      id: string;
      data: Readonly<Record<string, unknown>>;
      address: readonly string[];
    };
  }) => boolean;
  /** Explicit recipient or owner of a previously recorded fact. */
  ownerOfFact?: (fact: FactInstance) => Owner | undefined;
}

export function prepareReadAccess(
  document: DomainModelDocument,
  routes: readonly DeliveryRoute[],
  { authorizeRead }: ReadPolicy,
) {
  const policies = new Map<
    DeliveryRoute,
    {
      uses: OperationUse[];
      filters: Set<string>;
      operation: 'read' | 'list';
    }
  >();
  for (const route of routes) {
    if (route.method !== 'GET' || !route.operationUses) continue;
    const operation = route.responseShape === 'collection' ? 'list' : 'read';
    const grants = route.operationUses.filter(
      (use) => use.operation === operation && grantsAccess(use),
    );
    const uses = grants.filter((use) => {
      if (
        grants.some(
          (other) =>
            other.scope === use.scope &&
            other.entitlementTypeRef === use.entitlementTypeRef &&
            other.deniedActorRefs?.includes(use.actorRef),
        )
      )
        return false;
      // A technical navigation grant is not a second, weaker version of a
      // scoped lookup for the same caller.
      return (
        use.scope !== 'actor' ||
        !grants.some(
          (other) => other.actorRef === use.actorRef && other.scope !== 'actor',
        )
      );
    });
    const filters = new Set<string>();
    for (const use of uses)
      for (const key of Object.keys(use.queryParams ?? {}))
        if (
          key === 'id' ||
          (!(
            operation === 'list' && ['limit', 'offset', 'cursor'].includes(key)
          ) &&
            route.outputFields.some(({ name }) => name === key))
        )
          filters.add(key);
    policies.set(route, {
      uses,
      filters,
      operation,
    });
  }
  const entities = new Map(document.entities.map((e) => [e.id, e]));
  const plays = Map.groupBy(
    document.relationships.filter(({ kind }) => kind === 'plays_role'),
    ({ sourceRef }) => sourceRef,
  );
  return (
    runtime: FulfillmentRuntime,
    aggregates: Aggregates,
    ownerOfFact?: ReadPolicy['ownerOfFact'],
  ) => {
    const owners = new Map<string, Owner>();
    const access: ReadAccess['access'] = (
      route,
      actorRef,
      actor,
      query,
      entitlement,
    ) => {
      const policy = policies.get(route);
      if (!policy) return undefined;
      const { uses, operation } = policy;
      const entity = entities.get(route.entityRef);
      const domain = entity?.category === 'participant' ? entity : undefined;
      const eligible = uses.filter((use) => {
        if (
          use.scope !== 'public' &&
          (!actorRef ||
            use.actorRef !== actorRef ||
            (!actor && (domain || use.scope === 'own')))
        )
          return false;
        if (!domain) return !use.entitlementRef && !entitlement;
        if (
          !!use.entitlementRef !== !!entitlement ||
          use.entitlementTypeRef !== entitlement?.entityRef
        )
          return false;
        const grant = resolveParticipantAccess(
          domain,
          operation,
          use.actorRef,
          entitlement?.entityRef,
        );
        if (!grant) return false;
        if (
          use.origin === 'required_dependency' &&
          use.dependency === 'strong-etag'
        )
          return (
            use.scope === 'own' && !('condition' in grant && grant.condition)
          );
        return grant.scope === use.scope;
      });
      if (!eligible.length) return 'role.forbidden';
      const filters = new Map<string, string>();
      for (const [key, value] of query) {
        if (!policy.filters.has(key)) continue;
        if (filters.has(key)) return 'request.malformed';
        filters.set(key, value);
      }
      const checks = new Map<
        OperationUse,
        ReturnType<Aggregates['prepareRead']>
      >();
      return (id, data, asOf, address, fact) => {
        let granted = false;
        let weak = !!domain;
        for (const use of eligible) {
          if (use.scope === 'own') {
            if (address) {
              if (aggregates.ownerOf(route.entityRef, address) !== actor)
                continue;
            } else if (fact) {
              const owner = ownerOfFact?.(fact) ?? owners.get(id);
              if (owner) {
                if (
                  owner.actor !== actor ||
                  (owner.actorRef !== undefined && owner.actorRef !== actorRef)
                )
                  continue;
              } else if (
                !runtime
                  .ancestors(id)
                  .some(
                    (parent) =>
                      parent.instanceId === actor &&
                      plays
                        .get(parent.entityRef)
                        ?.some((edge) => edge.targetRef === actorRef),
                  )
              )
                continue;
            } else continue;
          }
          if (domain) {
            const technical =
              use.origin === 'required_dependency' &&
              use.dependency === 'strong-etag';
            if (use.scope === 'actor') continue;
            if (address) {
              if (!checks.has(use))
                checks.set(
                  use,
                  aggregates.prepareRead(domain.id, operation, {
                    actingRoleRef: use.actorRef,
                    actor: actor ?? '',
                    asOf,
                    entitlement,
                    scope: technical ? undefined : use.scope,
                  }),
                );
              if (!checks.get(use)?.(address)) continue;
            } else {
              // Immutable fixtures are never proof of a live grant or a write version.
              const grant = resolveParticipantAccess(
                domain,
                operation,
                use.actorRef,
              );
              if (
                entitlement ||
                !grant ||
                grant.scope === 'global' ||
                !decideParticipantRead(
                  domain,
                  {
                    operation,
                    roleRef: use.actorRef,
                    actor,
                    asOf,
                    owner: fact && ownerOfFact?.(fact)?.actor,
                    scope: grant.scope,
                    target: { type: domain.id, id, data },
                  },
                  (ref) => entities.get(ref),
                )
              )
                continue;
            }
          }
          if (
            (use.scope === 'authorized' || use.scope === 'public') &&
            authorizeRead
          ) {
            const allowed = authorizeRead({
              use,
              actor,
              actorRef,
              asOf,
              target: {
                type: route.entityRef,
                id,
                data,
                address: address ?? [id],
              },
            });
            if (allowed !== true) continue;
          }
          granted = true;
          if (
            use.scope === 'own' &&
            use.origin === 'required_dependency' &&
            use.dependency === 'strong-etag'
          )
            weak = false;
          if (!weak) break;
        }
        if (!granted) return 'forbidden';
        for (const [name, requested] of filters) {
          const value = name === 'id' ? id : data[name];
          if (
            (typeof value !== 'boolean' &&
              typeof value !== 'string' &&
              typeof value !== 'number') ||
            String(value) !== requested
          )
            return 'missing';
        }
        return weak ? 'weak' : 'allowed';
      };
    };
    return { access, owners };
  };
}
