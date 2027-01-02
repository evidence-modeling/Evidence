import type { DomainGraph, FulfillmentDefinition } from '@evidence/model-core';
import type {
  DomainModelDocument,
  EntityAST,
  EvidenceEntityAST,
  RuleAST,
} from '@evidence/schema';
import {
  channelSigningRoles,
  signingEvidenceRef,
} from '../delivery/channelSigning.js';
import {
  fieldFor,
  subjectField,
  type DeliveryField,
} from '../delivery/fieldOrigin.js';
import type { RouteAddress } from '../delivery/routeAddressing.js';

export interface FulfillmentModelIndexes {
  entities: ReadonlyMap<string, EntityAST>;
  routesById: ReadonlyMap<string, RouteAddress>;
  routesByEntity: ReadonlyMap<string, readonly RouteAddress[]>;
  rulesBySubject: ReadonlyMap<string, readonly RuleAST[]>;
  receiptsByEntity: ReadonlyMap<
    string,
    ReturnType<DomainGraph['fulfillmentConfirmations']>
  >;
  hasChannelSigning(routeId: string): boolean;
  ownersByEntity: ReadonlyMap<string, readonly FulfillmentDefinition[]>;
  expirationsByRequest: ReadonlyMap<
    string,
    ReturnType<DomainGraph['automaticExpirationsOf']>
  >;
  deadlineRules: ReadonlyMap<string, readonly RuleAST[]>;
  affordancesByOwner: ReadonlyMap<
    string,
    readonly { route: RouteAddress; entity: EvidenceEntityAST }[]
  >;
  domainParents: ReadonlyMap<string, ReadonlySet<string>>;
  fields(entityRef: string, route?: RouteAddress): readonly DeliveryField[];
  allowed(entity: EvidenceEntityAST, role?: string, routeId?: string): boolean;
}

export function indexFulfillmentModel(
  document: DomainModelDocument,
  graph: DomainGraph,
  addresses: readonly RouteAddress[],
): FulfillmentModelIndexes {
  const entities = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  );
  const routes = addresses.filter((route) => route.method === 'POST');
  const routesById = new Map(routes.map((route) => [route.id, route]));
  const routesByEntity = Map.groupBy(routes, (route) => route.entityRef);
  const rulesBySubject = Map.groupBy(
    graph
      .rules()
      .filter(
        ({ trigger }) =>
          trigger && entities.get(trigger.subjectRef)?.category === 'evidence',
      ),
    (rule) => rule.trigger!.subjectRef,
  );
  const receiptsByEntity = Map.groupBy(
    graph.fulfillmentConfirmations(),
    ({ entity }) => entity.id,
  );
  const channelSignings = new Map(
    routes.flatMap((route) => {
      const basisRef = signingEvidenceRef(route);
      return basisRef === undefined
        ? []
        : [
            [
              route.id,
              {
                basisRef,
                roles: channelSigningRoles(graph, route.contextRef, basisRef),
              },
            ] as const,
          ];
    }),
  );
  const ownersByEntity = new Map<string, FulfillmentDefinition[]>();
  for (const definition of graph.fulfillmentDefinitions()) {
    const owners = new Set(definition.confirmations.map(({ id }) => id));
    for (const role of definition.confirmationRoles)
      for (const edge of graph.incoming(role.id))
        if (edge.kind === 'plays_role') owners.add(edge.sourceRef);
    for (const ref of owners) {
      const definitions = ownersByEntity.get(ref) ?? [];
      definitions.push(definition);
      ownersByEntity.set(ref, definitions);
    }
  }
  const expirationsByRequest = new Map(
    graph.fulfillmentDefinitions().flatMap(({ request }) => {
      const expirations = graph.automaticExpirationsOf(request.id);
      return expirations.length > 0 ? [[request.id, expirations] as const] : [];
    }),
  );
  const deadlineRules = Map.groupBy(
    graph
      .rules()
      .filter(
        (rule) =>
          rule.kind === 'breach' && rule.trigger?.event === 'on_deadline',
      ),
    (rule) => rule.trigger!.subjectRef,
  );
  const affordancesByOwner = new Map<
    string,
    { route: RouteAddress; entity: EvidenceEntityAST }[]
  >();
  for (const route of routes) {
    const entity = graph.getEntity(route.entityRef);
    if (entity?.category !== 'evidence') continue;
    const owners = new Set(
      route.breachBranch
        ? [route.breachBranch.breachedRequestRef]
        : route.channelBasisRef !== undefined
          ? [route.channelBasisRef]
          : [
              ...graph
                .outgoing(entity.id)
                .filter(
                  (edge) =>
                    edge.kind === 'references' &&
                    (edge.flowKind ?? 'primary') === 'primary',
                )
                .map(({ targetRef }) => targetRef),
              ...(ownersByEntity.get(entity.id) ?? []).map(
                ({ request }) => request.id,
              ),
            ],
    );
    for (const owner of owners) {
      if (
        route.purpose === 'sign' &&
        channelSignings.get(route.id)?.basisRef !== owner
      )
        continue;
      const matches = affordancesByOwner.get(owner) ?? [];
      matches.push({ route, entity });
      affordancesByOwner.set(owner, matches);
    }
  }
  const domainParents = new Map<string, ReadonlySet<string>>();
  for (const context of document.entities)
    if (context.category === 'context' && context.kind === 'domain')
      for (const [child, parents] of graph.domainHierarchyOf(context).parents)
        domainParents.set(child, parents);
  const fields = (entityRef: string, route?: RouteAddress) => [
    ...graph
      .attributesOf(entityRef)
      .map((attribute) => fieldFor(attribute, graph, entityRef, route)),
    ...(route?.subjectInputs ?? []).map((input) => subjectField(input, graph)),
  ];
  const allowed = (
    entity: EvidenceEntityAST,
    role?: string,
    routeId?: string,
  ) => {
    if (!role) return false;
    const signing =
      routeId === undefined ? undefined : channelSignings.get(routeId);
    if (signing) return signing.roles.includes(role);
    if (entity.callbackRoleRefs?.includes(role)) return true;
    if (entity.responsibleRoleRef) return entity.responsibleRoleRef === role;
    const actor = graph.getEntity(role);
    return (
      actor?.category === 'role' &&
      actor.kind === 'party' &&
      actor.contextRef === entity.contextRef
    );
  };
  return {
    entities,
    routesById,
    routesByEntity,
    rulesBySubject,
    receiptsByEntity,
    hasChannelSigning: (routeId: string) => channelSignings.has(routeId),
    ownersByEntity,
    expirationsByRequest,
    deadlineRules,
    affordancesByOwner,
    domainParents,
    fields,
    allowed,
  };
}
