import type { FactInstance, FulfillmentRuntime } from '@evidence/fulfillment';
import type { DomainModelDocument } from '@evidence/schema';
import { grantsAccess } from '../../projection/operationUses.js';
import type { DeliveryRoute } from '../../projection/routes.js';
import type { OperationUse } from '../../schemas/apiProjectionSchema.js';

type Owner = { actor: string; actorRef?: string };

export interface ReadAccess {
  owners: Map<string, Owner>;
  access(
    route: DeliveryRoute,
    actorRef: string | undefined,
    actor: string | undefined,
    query: URLSearchParams,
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
  /** Resolve the use's actual grant in the service, including subject, resource and validity. */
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
      mixedPublic: boolean;
      entitlement: boolean;
      strong: boolean;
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
            other.entitlementRef === use.entitlementRef &&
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
      mixedPublic: grants.some((use) => use.scope !== 'public'),
      entitlement: grants.some((use) => !!use.entitlementRef),
      strong: grants.some(
        (use) =>
          use.origin === 'required_dependency' &&
          use.dependency === 'strong-etag',
      ),
    });
  }
  const plays = Map.groupBy(
    document.relationships.filter(({ kind }) => kind === 'plays_role'),
    ({ sourceRef }) => sourceRef,
  );
  return (
    runtime: FulfillmentRuntime,
    ownerOf: (
      entityRef: string,
      address: readonly string[],
    ) => string | undefined,
    ownerOfFact?: ReadPolicy['ownerOfFact'],
  ) => {
    const owners = new Map<string, Owner>();
    const access: ReadAccess['access'] = (route, actorRef, actor, query) => {
      const policy = policies.get(route);
      if (!policy) return undefined;
      const { uses, mixedPublic, entitlement, strong } = policy;
      const eligible = uses.filter((use) => {
        if (use.scope === 'public') return true;
        if (!actorRef || use.actorRef !== actorRef) return false;
        return !!actor || (use.scope !== 'own' && !use.entitlementRef);
      });
      if (!eligible.length) return 'role.forbidden';
      const filters = new Map<string, string>();
      for (const [key, value] of query) {
        if (!policy.filters.has(key)) continue;
        if (filters.has(key)) return 'request.malformed';
        filters.set(key, value);
      }
      return (id, data, asOf, address, fact) => {
        let granted = false;
        let weak = strong;
        for (const use of eligible) {
          if (use.scope === 'own') {
            if (address) {
              if (ownerOf(route.entityRef, address) !== actor) continue;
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
          // Only a trusted resource policy can distinguish a public view from
          // a draft, or a trial from a paid read sharing the same operation.
          if (use.scope === 'authorized' || use.scope === 'public') {
            if (authorizeRead) {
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
            } else if (
              use.scope === 'public'
                ? mixedPublic
                : entitlement ||
                  uses.some(
                    (other) =>
                      other.actorRef === actorRef && other.scope === 'own',
                  )
            )
              continue;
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
