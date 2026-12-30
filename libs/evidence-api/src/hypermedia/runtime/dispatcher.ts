import { summaryOf } from '../../projection/summary.js';
import fresh from 'fresh';
import { TrieRouter } from 'hono/router/trie-router';
import {
  buildRouteAddresses,
  prepareAggregateRuntime,
  type FactInstance,
  type DispatchCommand,
  type FulfillmentRuntime,
  type RouteAddress,
} from '@evidence/fulfillment';
import {
  DEFAULT_WORKSPACE_CONFIG,
  fixedProblem,
  ownershipRejectionContract,
  type FixedProblemCode,
  type OwnershipRejectionStatus,
  type ProblemResponse,
} from '@evidence/delivery-contracts';
import {
  escapeJsonPointerSegment,
  isTimestampText,
  digestBytes,
  prettyCanonicalJson,
  type DomainModelDocument,
} from '@evidence/schema';
import { allowedCallerRoleRefs } from '../../projection/addressing.js';
import {
  findCanonicalDetailRoute,
  isProposalContractRead,
} from '../../projection/routeHelpers.js';
import {
  apiRootRoute,
  SHARED_REQUEST_IDS,
  type DeliveryRoute,
} from '../../projection/routes.js';
import {
  HAL_MEDIA_TYPE,
  halSelf,
  renderHypermedia,
  type HypermediaGraph,
  type HypermediaPolicy,
} from '../format.js';
import { collectionLinks, lifecycleHeaders, rootLinks } from '../discovery.js';
import { bindRuntimeHypermedia, boundPath } from './render.js';
import { problemBody, PROBLEM_MEDIA_TYPE } from '../problem.js';
import { requestSchema } from '../../openapi/contractSchemas.js';
import {
  prepareReadAccess,
  type ReadPolicy,
  type RightAddress,
  type ReadAccess,
} from './readAccess.js';
import type { RuleFact } from '@evidence/model-core';

export interface DispatchHttpRequest {
  method: string;
  path: string;
  headers?: Readonly<Record<string, string | undefined>>;
  body?: unknown;
  /** Transport-level request schema rejection, applied after authorization. */
  inputError?: 'input.invalid' | 'input.forbiddenField';
  asOf?: string;
  injectedCapabilityResults?: DispatchCommand['injectedCapabilityResults'];
  /** Trusted creation identity, not a wire header or request field. */
  injectedInstanceId?: string;
  /** Trusted causal captures from the transport adapter, including cross-context dependencies. */
  parentInstanceIds?: readonly string[];
  /** Verified by the transport. Raw role, actor, clock and grant headers are not credentials. */
  principal?: {
    roleRef: string;
    actor?: string;
    /** Trusted isolation boundary shared by the roles in one fulfillment. */
    partition?: string;
  };
  /** Server-side lookup only; never a caller-provided snapshot. */
  entitlement?: RightAddress;
  recipient?: { actorRef: string; actor: string };
  basedOn?: readonly string[];
  /** Captured uses aliases for the selected operation, separate from basedOn. */
  factBindings?: Readonly<Record<string, string>>;
}
export interface DispatchHttpResponse {
  /** Local adapter metadata, not part of the HTTP body or headers. */
  instanceId?: string;
  aggregateAddress?: readonly string[];
  status: number;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

const addressSegments = (
  route: Pick<RouteAddress, 'path' | 'parameterEntityRefs'>,
) =>
  route.path
    .split('/')
    .map((segment) =>
      segment.startsWith('{')
        ? '\0' + route.parameterEntityRefs[segment.slice(1, -1)]
        : segment,
    );

function acceptsHal(accept?: string) {
  if (!accept) return true;
  const ranges = accept
    .toLowerCase()
    .split(',')
    .map((range) => range.trim().split(/\s*;\s*/));
  for (const media of [HAL_MEDIA_TYPE, 'application/*', '*/*']) {
    const found = ranges.find(([type]) => type === media);
    if (found)
      return (
        Number(found.find((part) => part.startsWith('q='))?.slice(2) ?? 1) > 0
      );
  }
  return false;
}

type AggregateRuntime = ReturnType<ReturnType<typeof prepareAggregateRuntime>>;

interface DispatcherDefinition extends ReadPolicy {
  document: DomainModelDocument;
  routes: readonly DeliveryRoute[];
  hypermedia: HypermediaGraph;
  policy?: HypermediaPolicy;
  ownershipRejectionStatus?: OwnershipRejectionStatus;
}

export function createHttpDispatcher({
  runtime,
  aggregates,
  ...definition
}: DispatcherDefinition & {
  runtime: FulfillmentRuntime;
  aggregates?: AggregateRuntime;
}) {
  return prepareHttpDispatcher(definition)(runtime, aggregates);
}

/** The route table is shared. Every bound dispatcher owns its aggregate runtime. */
export function prepareHttpDispatcher({
  document,
  routes,
  hypermedia,
  ownershipRejectionStatus = 403,
  authorizeRead,
  ownerOfFact,
  policy = routes[0]?.hypermedia ??
    DEFAULT_WORKSPACE_CONFIG.delivery.hypermedia,
}: DispatcherDefinition) {
  const prepareAccess = prepareReadAccess(document, routes, { authorizeRead });
  const domainContexts = new Set(
    document.entities
      .filter(
        (entity) => entity.category === 'context' && entity.kind === 'domain',
      )
      .map(({ id }) => id),
  );
  // The model retains causal entrances even when a deployment overrides their URLs.
  const addresses = buildRouteAddresses(document);
  const segmentsById = new Map(
    addresses.map((r) => [r.id, addressSegments(r)]),
  );
  const singletons = addresses
    .filter(
      (r) =>
        r.shape === 'singleton' &&
        (r.method === 'POST' || domainContexts.has(r.contextRef)),
    )
    .map((parent) => ({ parent, prefix: segmentsById.get(parent.id)! }))
    .sort((a, b) => a.prefix.length - b.prefix.length);
  // Use Hono's router without a second HTTP server. Keep the reference
  // adapter synchronous so validation and command execution retain their order.
  const router = new TrieRouter<{
    route: DeliveryRoute;
    parameterNames: readonly string[];
  }>();
  const patterns = routes
    .map((route) => {
      const segments = route.path.split('/');
      const parameterNames: string[] = [];
      const pattern = segments
        .map((segment) => {
          if (!segment.startsWith('{')) return segment;
          const name = segment.slice(1, -1);
          parameterNames.push(name);
          return `:${name}`;
        })
        .join('/');
      return { route, parameterNames, pattern, segments };
    })
    .sort((a, b) => {
      // At the first differing segment shape, a literal takes precedence.
      for (let i = 0; i < Math.min(a.segments.length, b.segments.length); ++i) {
        const difference =
          Number(a.segments[i]!.startsWith('{')) -
          Number(b.segments[i]!.startsWith('{'));
        if (difference) return difference;
      }
      return a.segments.length - b.segments.length;
    });
  for (const { route, parameterNames, pattern } of patterns)
    router.add(route.method, pattern, { route, parameterNames });
  const schemas = new Map<DeliveryRoute, ReturnType<typeof requestSchema>>();
  let createAggregates: ReturnType<typeof prepareAggregateRuntime> | undefined;
  return (
    runtime: FulfillmentRuntime,
    aggregates = (createAggregates ??= prepareAggregateRuntime(document, {
      ownershipRejectionStatus,
    }))(),
    sessionOwnerOfFact?: ReadPolicy['ownerOfFact'],
  ) =>
    bindHttpDispatcher({
      routes,
      hypermedia,
      policy,
      runtime,
      aggregates,
      reads: prepareAccess(
        runtime,
        aggregates,
        sessionOwnerOfFact && ownerOfFact
          ? (fact) => sessionOwnerOfFact(fact) ?? ownerOfFact(fact)
          : (sessionOwnerOfFact ?? ownerOfFact),
      ),
      rejection: ownershipRejectionContract(ownershipRejectionStatus),
      router,
      domainContexts,
      segmentsById,
      singletons,
      schemas,
    });
}

function bindHttpDispatcher({
  routes,
  hypermedia,
  policy,
  runtime,
  aggregates,
  reads,
  rejection,
  router,
  domainContexts,
  segmentsById,
  singletons,
  schemas,
}: {
  routes: readonly DeliveryRoute[];
  hypermedia: HypermediaGraph;
  policy: HypermediaPolicy;
  runtime: FulfillmentRuntime;
  aggregates: AggregateRuntime;
  reads: ReadAccess;
  rejection: ProblemResponse;
  router: TrieRouter<{
    route: DeliveryRoute;
    parameterNames: readonly string[];
  }>;
  domainContexts: ReadonlySet<string>;
  segmentsById: ReadonlyMap<string, string[]>;
  singletons: readonly { parent: RouteAddress; prefix: string[] }[];
  schemas: Map<DeliveryRoute, ReturnType<typeof requestSchema>>;
}) {
  const targets = new Map(routes.map((route) => [route.id, route]));
  // Domain facts copied for fulfillment are causal snapshots, not a second
  // source for GET after an aggregate changes or is deleted.
  const written = new Map<
    string,
    { entityRef: string; address: readonly string[] }
  >();
  const retired = new Set<string>();
  let partitions: Map<string, string> | undefined;
  const issues = routes.some(
    (route) => route.method === 'POST' && !route.domainWrite,
  );
  function publishDomain(
    entityRef: string,
    address: readonly string[],
    values: Record<string, unknown>,
  ) {
    const node = aggregates.nodeOf(entityRef)!;
    const parent = address.at(-2);
    if (parent && !written.has(parent)) {
      const parentAddress = address.slice(0, -1);
      const ancestor = aggregates.inspect(node.parentRef!, parentAddress);
      if (ancestor.ok)
        publishDomain(node.parentRef!, parentAddress, ancestor.values);
    }
    const instanceId = address.at(-1)!;
    const data = node.entity.attributes?.some(({ name }) => name === 'id')
      ? values
      : Object.fromEntries(
          Object.entries(values).filter(([key]) => key !== 'id'),
        );
    runtime.seedDomainFact(
      {
        entityRef,
        instanceId,
        parentRefs: parent ? [parent] : [],
        values: data,
      },
      { refresh: true },
    );
    written.set(instanceId, { entityRef, address });
  }
  function domainLinks(
    route: DeliveryRoute,
    self: string,
    role: string | undefined,
    actor: string,
    address: string[],
    etag: string,
    asOf: string,
  ) {
    const links: Record<string, unknown> = { ...halSelf(self, policy) };
    for (const action of hypermedia.affordances) {
      if (action.sourceRouteId !== route.id) continue;
      const target = targets.get(action.targetRouteId);
      if (
        !target?.domainWrite ||
        !role ||
        !allowedCallerRoleRefs(target).includes(role)
      )
        continue;
      const operation =
        target.method === 'POST'
          ? 'create'
          : target.method === 'PUT'
            ? 'replace'
            : target.method === 'PATCH'
              ? 'update'
              : 'delete';
      const check = aggregates.preview({
        operation,
        entityRef: target.entityRef,
        actingRoleRef: role,
        actor,
        address,
        ifMatch: etag,
        asOf,
      });
      if (
        !check.ok &&
        (check.code === 'role.forbidden' ||
          check.code === 'resource.missing' ||
          check.code === 'state.conflict')
      )
        continue;
      const href =
        operation === 'create'
          ? self + target.path.slice(route.itemPath.length)
          : self;
      links[action.rel] = { href, title: action.title };
    }
    return links;
  }
  const schema = (route: DeliveryRoute) => {
    let validator = schemas.get(route);
    if (!validator) schemas.set(route, (validator = requestSchema(route)));
    return validator;
  };
  const noQuery = new URLSearchParams();
  const fail = (
    { status, code }: ProblemResponse,
    options?: Parameters<typeof problemBody>[3],
  ): DispatchHttpResponse => ({
    status,
    headers: { 'content-type': PROBLEM_MEDIA_TYPE },
    body: problemBody(status, code, '', options),
  });
  const failFixed = (
    code: FixedProblemCode,
    options?: Parameters<typeof problemBody>[3],
  ) => fail(fixedProblem(code), options);
  function dispatch(
    request: DispatchHttpRequest,
    requestHeaders: NonNullable<DispatchHttpRequest['headers']>,
    match: ReturnType<typeof router.match>[0][number] | undefined,
    root: boolean,
  ): DispatchHttpResponse {
    const role = request.principal?.roleRef;
    if (!acceptsHal(requestHeaders.accept))
      return failFixed('request.notAcceptable');
    if (root)
      return {
        status: 200,
        headers: {
          'content-type': HAL_MEDIA_TYPE,
          'cache-control': 'private, no-store',
        },
        body: { _links: rootLinks(routes, policy, role) },
      };
    if (!match) return failFixed('route.methodNotAllowed');
    const [{ route, parameterNames }, parameters] = match;
    const domainAddress = (parentOnly: boolean) =>
      aggregates.resolveAddress(
        route.entityRef,
        new Map(
          parameterNames.map((name) => [
            route.parameterEntityRefs[name]!,
            decodeURIComponent(String(parameters[name])),
          ]),
        ),
        parentOnly,
      );
    const allowed = allowedCallerRoleRefs(route);
    const actor = request.principal?.actor?.trim() || undefined;
    if (
      (allowed.length && (!role || !allowed.includes(role))) ||
      (route.method !== 'GET' &&
        role &&
        route.operationUses?.some((use) => use.deniedActorRefs?.includes(role)))
    )
      return failFixed('role.forbidden');
    const separator = request.path.indexOf('?');
    const query =
      separator === -1
        ? noQuery
        : new URLSearchParams(request.path.slice(separator + 1));
    const access = reads.access(route, role, actor, query, request.entitlement);
    if (typeof access === 'string') return failFixed(access);
    let asOf = request.asOf;
    const weakRead = (
      body: Record<string, unknown>,
      headers: Record<string, string>,
    ): DispatchHttpResponse => {
      const cache = route.cacheContract;
      if (cache) {
        headers['cache-control'] = cache.cacheControl;
        if (cache.vary.length) headers.vary = cache.vary.join(', ');
        if (cache.supportsEtag) {
          headers.etag = `W/"${digestBytes(prettyCanonicalJson(body))}"`;
          if (
            requestHeaders['if-match'] &&
            requestHeaders['if-match'].trim() !== '*'
          )
            return failFixed('request.preconditionFailed');
          if (fresh(requestHeaders, { etag: headers.etag })) {
            delete headers['content-type'];
            return { status: 304, headers, body: {} };
          }
        }
      }
      return { status: 200, headers, body };
    };
    if (
      route.domainWrite ||
      (domainContexts.has(route.contextRef) &&
        route.method === 'GET' &&
        route.responseShape === 'item')
    ) {
      const operation =
        route.method === 'GET'
          ? 'read'
          : route.method === 'POST'
            ? 'create'
            : route.method === 'PUT'
              ? 'replace'
              : route.method === 'PATCH'
                ? 'update'
                : 'delete';
      let address: string[];
      try {
        address = domainAddress(operation === 'create');
      } catch {
        return failFixed('input.invalid');
      }
      if (request.inputError) return failFixed(request.inputError);
      if (
        route.domainWrite &&
        route.method !== 'DELETE' &&
        !schema(route).safeParse(request.body).success
      ) {
        const extra = Object.keys(request.body ?? {}).find(
          (key) => !route.fields.some((field) => field.name === key),
        );
        return failFixed(extra ? 'input.forbiddenField' : 'input.invalid');
      }
      asOf ??= runtime.clock();
      if (!isTimestampText(asOf))
        return failFixed('input.invalid', { detail: 'Invalid business clock' });
      let facts: Record<string, RuleFact> | undefined;
      if (route.domainWrite && request.factBindings) {
        facts = Object.create(null) as Record<string, RuleFact>;
        for (const [alias, instanceId] of Object.entries(
          request.factBindings,
        )) {
          if (retired.has(instanceId)) return failFixed('input.invalid');
          const resource = written.get(instanceId);
          if (resource) {
            const result = aggregates.inspect(
              resource.entityRef,
              resource.address,
            );
            if (!result.ok) return failFixed('input.invalid');
            facts[alias] = {
              entityRef: resource.entityRef,
              instanceId,
              values: result.values,
            };
          } else {
            const fact = runtime.get(instanceId);
            if (
              !fact ||
              (fact.emittedAt && Date.parse(fact.emittedAt) > Date.parse(asOf))
            )
              return failFixed('input.invalid');
            facts[alias] = fact;
          }
        }
      }
      const result =
        operation === 'read' && access
          ? aggregates.inspect(route.entityRef, address)
          : aggregates.execute({
              operation,
              facts,
              asOf,
              injectedInstanceId: request.injectedInstanceId,
              entityRef: route.entityRef,
              address,
              actingRoleRef: role ?? '',
              actor: actor ?? '',
              entitlement: request.entitlement,
              ifMatch: requestHeaders['if-match'],
              values: (request.body ?? {}) as Record<string, unknown>,
            });
      if (result.ok) {
        const decision = access?.(result.id, result.values, asOf, address);
        if (decision === 'forbidden') return fail(rejection);
        if (decision === 'missing') return failFixed('resource.missing');
        const currentAddress =
          operation === 'create' ? [...address, result.id] : address;
        if (operation === 'delete') {
          // Keep historical evidence intact, but never reuse a deleted parent
          // or one of its children as the basis of a new command.
          retired.add(result.id);
          for (const [id, item] of written)
            if (item.address.includes(result.id)) retired.add(id);
        } else if (route.domainWrite) {
          retired.delete(result.id);
          if (issues)
            publishDomain(route.entityRef, currentAddress, result.values);
          else
            written.set(result.id, {
              entityRef: route.entityRef,
              address: currentAddress,
            });
        }
        const path = request.path.split('?')[0]!;
        const self =
          result.status === 201 && route.shape === 'collection'
            ? `${path}/${encodeURIComponent(result.id)}`
            : path;
        if (decision === 'weak')
          return {
            ...weakRead(
              { ...result.values, _links: halSelf(self, policy) },
              { 'content-type': HAL_MEDIA_TYPE },
            ),
            instanceId: result.id,
            aggregateAddress: currentAddress,
          };
        const headers: Record<string, string> = {
          etag: result.etag,
          'cache-control': route.cacheContract?.cacheControl ?? 'no-store',
        };
        if (route.cacheContract?.vary.length)
          headers.vary = route.cacheContract.vary.join(', ');
        if (operation === 'read') {
          if (
            requestHeaders['if-match'] &&
            !['*', result.etag].includes(requestHeaders['if-match'])
          )
            return failFixed('request.preconditionFailed');
          if (fresh(requestHeaders, { etag: result.etag }))
            return { status: 304, headers, body: {} };
        }
        if (result.status === 204) return { status: 204, headers, body: {} };
        headers['content-type'] = HAL_MEDIA_TYPE;
        if (result.status === 201) headers.Location = self;
        return {
          status: result.status,
          instanceId: result.id,
          aggregateAddress: currentAddress,
          headers,
          body: {
            ...result.values,
            _links: domainLinks(
              route,
              self,
              role,
              actor ?? '',
              currentAddress,
              result.etag,
              asOf,
            ),
          },
        };
      }
      if (route.domainWrite || result.code !== 'resource.missing')
        return fail(result, {
          failedRuleRef: result.failedRuleRef,
          detail: result.message,
        });
      // A business-only run reads the immutable fixture store below.
    }
    if (route.method === 'POST') {
      const parsed = schema(route).safeParse(
        request.body === undefined ? {} : request.body,
      );
      const errors = parsed.error?.issues.flatMap((issue) => {
        const extra = issue.code === 'unrecognized_keys';
        const paths = extra
          ? issue.keys.map((name) => [...issue.path, name])
          : [issue.path];
        return paths.map((path) => ({
          pointer: path
            .map((part) => `/${escapeJsonPointerSegment(String(part))}`)
            .join(''),
          code: extra ? 'input.forbiddenField' : 'input.invalid',
          detail: issue.message,
        }));
      });
      if (errors || request.inputError) {
        const code = errors?.some(
          (item) => item.code === 'input.forbiddenField',
        )
          ? 'input.forbiddenField'
          : (request.inputError ?? 'input.invalid');
        return failFixed(code, { detail: errors?.[0]?.detail, errors });
      }
    }
    asOf ??= runtime.clock();
    if (!isTimestampText(asOf))
      return failFixed('input.invalid', { detail: 'Invalid business clock' });
    if (!domainContexts.has(route.contextRef)) runtime.advanceClock(asOf);
    let live: ReturnType<typeof aggregates.list>;
    let parentAddress: string[] = [];
    if (
      domainContexts.has(route.contextRef) &&
      route.method === 'GET' &&
      route.responseShape === 'collection'
    ) {
      try {
        parentAddress = domainAddress(true);
        live = access
          ? aggregates.inspectCollection(route.entityRef, parentAddress)
          : aggregates.list(route.entityRef, parentAddress, {
              actingRoleRef: role ?? '',
              actor: actor ?? '',
              entitlement: request.entitlement,
              asOf,
            });
      } catch {
        return failFixed('input.invalid');
      }
    }
    const parents: FactInstance[] = [];
    const partition = request.principal?.partition;
    const visible = (id: string) => {
      const owner = partitions?.get(id);
      return owner === undefined || owner === partition;
    };
    const ancestryById = new Map<string, Set<string>>();
    const ancestorsOf = (id: string) => {
      let ancestry = ancestryById.get(id);
      if (!ancestry)
        ancestryById.set(
          id,
          (ancestry = new Set(
            runtime.ancestors(id).map((fact) => fact.instanceId),
          )),
        );
      return ancestry;
    };
    for (const name of live ? [] : parameterNames) {
      const capture = parameters[name];
      if (typeof capture !== 'string') return failFixed('input.invalid');
      let id: string;
      try {
        id = decodeURIComponent(capture);
      } catch {
        return failFixed('input.invalid');
      }
      const f = runtime.get(id);
      if (
        !f ||
        retired.has(id) ||
        f.entityRef !== route.parameterEntityRefs[name]
      )
        return failFixed('resource.missing');
      if (!visible(id)) return fail(rejection);
      if (parents.some((p) => !ancestorsOf(id).has(p.instanceId)))
        return failFixed('resource.missing');
      parents.push(f);
    }
    const within = (f: FactInstance) =>
      visible(f.instanceId) &&
      parents.every(
        (p) =>
          p.instanceId === f.instanceId ||
          ancestorsOf(f.instanceId).has(p.instanceId),
      );
    const instancesNear = (entityRef: string) => {
      const parent = parents.at(-1);
      if (!parent || !runtime.descendants) return runtime.instances(entityRef);
      const descendants = runtime.descendants(parent.instanceId, entityRef);
      return parent.entityRef === entityRef
        ? [parent, ...descendants]
        : descendants;
    };
    const withinType = (entityRef: string) => (fact: FactInstance) =>
      fact.entityRef === entityRef && within(fact);
    const address = segmentsById.get(route.id) ?? addressSegments(route);
    for (const { parent, prefix } of live ? [] : singletons) {
      if (
        prefix.length >= address.length ||
        !prefix.every((segment, i) => segment === address[i])
      )
        continue;
      if (parents.some((f) => f.entityRef === parent.entityRef)) continue;
      const matches = instancesNear(parent.entityRef).filter(
        withinType(parent.entityRef),
      );
      if (matches.length !== 1) return failFixed('resource.missing');
      parents.push(matches[0]!);
    }
    const headers: Record<string, string> = {
      'content-type': HAL_MEDIA_TYPE,
    };
    const representation = (f: FactInstance, r: DeliveryRoute) => {
      const bound = bindRuntimeHypermedia(
        hypermedia,
        runtime,
        f.instanceId,
        role,
        asOf,
        { route: r, routes },
      );
      return {
        ...f.values,
        ...(domainContexts.has(r.contextRef) && { id: f.instanceId }),
        ...(f.requestState && { requestState: f.requestState }),
        ...renderHypermedia(bound, r.id, {
          policy: r.hypermedia,
          selfHref: bound.selfHref,
          includeConditionalActions: true,
        }),
      };
    };
    if (route.method === 'GET') {
      const contractIndex = isProposalContractRead(route);
      const detail = findCanonicalDetailRoute(routes, route.entityRef);
      const indexEntry = (fact: FactInstance) => ({
        id: fact.instanceId,
        _links: halSelf(
          boundPath(detail?.path ?? route.itemPath, detail ?? route, [fact])!,
          policy,
        ),
      });
      const creationRouteId = route.breachBranch
        ? `route.branch-${route.breachBranch.relationshipRef}.${route.entityRef}`
        : contractIndex
          ? route.id.replace(/^route\.(?:read|list)-from-/, 'route.sign-from-')
          : undefined;
      const identity =
        route.responseShape === 'item' &&
        parents.find((p) => p.entityRef === route.entityRef);
      const matches = (
        live && parameterNames.length
          ? []
          : identity
            ? [identity]
            : instancesNear(route.entityRef)
      ).filter(
        (f) =>
          f.entityRef === route.entityRef &&
          (access || !domainContexts.has(route.contextRef)) &&
          !written.has(f.instanceId) &&
          !retired.has(f.instanceId) &&
          within(f) &&
          (!creationRouteId ||
            !('creationRouteId' in f) ||
            f.creationRouteId === creationRouteId) &&
          (route.responseShape === 'collection' ||
            !parents.some(
              (p) =>
                p.entityRef === route.entityRef &&
                p.instanceId !== f.instanceId,
            )),
      );
      if (route.responseShape === 'collection') {
        const pagination = route.pagination;
        // A writable seed can also be a causal input to fulfillment. Check its
        // live aggregate owner once; never fall back to a less restricted copy.
        const liveIds =
          live?.length && matches.length
            ? new Set(live.map(({ instanceId }) => instanceId))
            : undefined;
        const items = [
          ...matches.flatMap((fact) => {
            if (liveIds?.has(fact.instanceId)) return [];
            const decision = access?.(
              fact.instanceId,
              fact.values,
              asOf,
              undefined,
              fact,
            );
            if (decision === 'forbidden' || decision === 'missing') return [];
            return [
              {
                instanceId: fact.instanceId,
                render: () =>
                  contractIndex
                    ? indexEntry(fact)
                    : summaryOf(route, {
                        id: fact.instanceId,
                        ...representation(fact, detail ?? route),
                      }),
              },
            ];
          }),
          ...(live ?? [])
            .filter(({ instanceId, values }) => {
              const decision = access?.(instanceId, values, asOf, [
                ...parentAddress,
                instanceId,
              ]);
              return decision !== 'forbidden' && decision !== 'missing';
            })
            .map(({ instanceId, values }) => ({
              instanceId,
              render: () =>
                summaryOf(route, {
                  ...values,
                  _links: halSelf(
                    `${request.path.split('?')[0]}/${encodeURIComponent(instanceId)}`,
                    policy,
                  ),
                }),
            })),
        ];
        const sorted = items.toSorted((a, b) =>
          a.instanceId < b.instanceId
            ? -1
            : a.instanceId === b.instanceId
              ? 0
              : 1,
        );
        const embed = (
          facts: typeof items,
          page: {
            total?: number;
            offset?: number;
            limit?: number;
            nextCursor?: string | null;
          },
          cursorLimit?: number,
        ) =>
          weakRead(
            {
              _links: collectionLinks(route, request.path, {
                ...page,
                ...(cursorLimit && { limit: cursorLimit }),
              }),
              ...page,
              _embedded: {
                [route.collectionRel!]: facts.map((fact) => fact.render()),
              },
            },
            headers,
          );
        if (!pagination || pagination.style === 'none')
          return embed(items, { total: items.length });
        const integer = (name: string, fallback: number) => {
          const raw = query.get(name);
          return raw === null
            ? fallback
            : /^\d+$/.test(raw) && query.getAll(name).length === 1
              ? Number(raw)
              : NaN;
        };
        const limit = integer('limit', pagination.defaultPageSize);
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > pagination.maxPageSize
        )
          return failFixed('request.malformed');
        if (pagination.style === 'offset') {
          const offset = integer('offset', 0);
          if (!Number.isSafeInteger(offset))
            return failFixed('request.malformed');
          return embed(sorted.slice(offset, offset + limit), {
            total: items.length,
            limit,
            offset,
          });
        }
        const cursor = query.get('cursor');
        const token = (id: string) => Buffer.from(id).toString('base64url');
        const after =
          cursor === null
            ? -1
            : sorted.findIndex(
                ({ instanceId }) => token(instanceId) === cursor,
              );
        if (
          cursor !== null &&
          (after < 0 || query.getAll('cursor').length !== 1)
        )
          return failFixed('request.malformed');
        const page = sorted.slice(after + 1, after + 1 + limit);
        const nextCursor =
          after + 1 + limit < sorted.length
            ? token(page.at(-1)!.instanceId)
            : null;
        return embed(page, { nextCursor }, limit);
      }
      if (matches.length !== 1) return failFixed('resource.missing');
      const fact = matches[0]!;
      const decision = access?.(
        fact.instanceId,
        fact.values,
        asOf,
        undefined,
        fact,
      );
      if (decision === 'forbidden') return fail(rejection);
      if (decision === 'missing') return failFixed('resource.missing');
      return weakRead(
        contractIndex ? indexEntry(fact) : representation(fact, route),
        headers,
      );
    }
    const body = request.body === undefined ? {} : request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return failFixed('input.invalid');
    const inputs = { ...body } as Record<string, unknown>;
    const ids = new Set([
      ...parents.map((f) => f.instanceId),
      ...(request.parentInstanceIds ?? []),
      ...(request.basedOn ?? []),
      ...Object.values(request.factBindings ?? {}),
    ]);
    // A singleton request's identifier need not appear in its confirmation URI.
    const implicit =
      route.breachBranch?.breachedRequestRef ??
      (route.purpose === 'confirm' ? route.requestRef : undefined);
    if (
      implicit &&
      ![...ids].some((id) => runtime.get(id)?.entityRef === implicit)
    ) {
      const candidates = instancesNear(implicit).filter(withinType(implicit));
      if (candidates.length !== 1) return failFixed('resource.missing');
      ids.add(candidates[0]!.instanceId);
    }
    if (route.requestRefs) {
      const shared = inputs[SHARED_REQUEST_IDS];
      if (
        !Array.isArray(shared) ||
        !shared.length ||
        new Set(shared).size !== shared.length
      )
        return failFixed('input.invalid');
      for (const id of shared) {
        const f = typeof id === 'string' && runtime.get(id);
        if (!f || !route.requestRefs.includes(f.entityRef) || !within(f))
          return failFixed('input.invalid');
        ids.add(f.instanceId);
      }
      if (
        !route.outputFields.some(
          (field) =>
            field.name === SHARED_REQUEST_IDS && field.reason === 'caller',
        )
      )
        delete inputs[SHARED_REQUEST_IDS];
    }
    const alias = route.delivery?.resultUse;
    if (
      alias &&
      Object.hasOwn(inputs, alias) &&
      inputs[alias] !== request.factBindings?.[alias]
    )
      return failFixed('input.invalid');
    const slot = route.uniquenessScope;
    if (slot && instancesNear(slot.entityRef).some(withinType(slot.entityRef)))
      return failFixed(slot.conflictCode);
    const ancestry = new Map<string, FactInstance>();
    for (const id of ids) {
      if (!visible(id)) return fail(rejection);
      const f = runtime.get(id);
      if (!f || retired.has(id))
        return failFixed('input.invalid', { detail: 'Missing causal parent.' });
      for (const ancestor of [...runtime.ancestors(id), f])
        ancestry.set(ancestor.instanceId, ancestor);
    }
    const scope = [...ancestry.values()].filter(
      (f) => f.entityRef !== route.entityRef,
    );
    // Validate the canonical resource address before committing the command.
    const parentPath = route.itemPath.replace(
      /\{([^{}]+)\}/gu,
      (part, name: string) =>
        route.parameterEntityRefs[name] === route.entityRef ? '_' : part,
    );
    if (!boundPath(parentPath, route, scope))
      return failFixed('input.invalid', {
        detail: 'Cannot resolve the canonical resource parents.',
      });
    const result = runtime.dispatch(
      {
        entityRef: route.entityRef,
        routeId: route.id,
        actingRoleRef: role,
        callerInputs: inputs,
        parentInstanceIds: [...ids],
        basedOn: request.basedOn,
        uses: request.factBindings,
        asOf,
        injectedCapabilityResults: request.injectedCapabilityResults,
        injectedInstanceId: request.injectedInstanceId,
      },
      aggregates,
    );
    if (!result.ok)
      return fail(result, {
        detail: result.message,
        failedRuleRef: result.failedRuleRef,
        capabilityRef: result.capabilityRef,
      });
    const { instance } = result;
    if (partition !== undefined)
      (partitions ??= new Map()).set(instance.instanceId, partition);
    if (request.recipient)
      reads.owners.set(instance.instanceId, request.recipient);
    else if (actor && role)
      reads.owners.set(instance.instanceId, { actor, actorRef: role });
    headers.Location = boundPath(route.itemPath, route, [instance, ...scope])!;
    return {
      status: result.status,
      instanceId: instance.instanceId,
      headers,
      body: representation(instance, route),
    };
  }
  function handle(request: DispatchHttpRequest): DispatchHttpResponse {
    const method = request.method.toUpperCase();
    const path = request.path.split('?')[0]!;
    const root = policy.exposeApiRoot && path === apiRootRoute.path;
    const match = (verb: string) =>
      path.startsWith('/') ? router.match(verb, path)[0][0] : undefined;
    const get = match('GET');
    const writes = new Map(
      ['POST', 'PATCH', 'PUT', 'DELETE'].flatMap((verb) => {
        const found = match(verb);
        return found ? [[verb, found] as const] : [];
      }),
    );
    const methods = [
      ...(get || root ? ['GET', 'HEAD'] : []),
      ...writes.keys(),
      'OPTIONS',
    ];
    const headers = Object.fromEntries(
      Object.entries(request.headers ?? {}).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    );
    const response: DispatchHttpResponse =
      methods.length === 1
        ? failFixed('route.missing')
        : !methods.includes(method)
          ? failFixed('route.methodNotAllowed')
          : method === 'OPTIONS'
            ? { status: 204, headers: {}, body: {} }
            : dispatch(request, headers, writes.get(method) ?? get, root);
    if (response.status >= 400) response.body.instance = path;
    if (methods.length > 1) {
      response.headers.allow = methods.join(', ');
      Object.assign(response.headers, lifecycleHeaders(policy));
      if (response.status !== 204) response.headers.vary ??= 'Accept';
    }
    if (
      response.status === 304 ||
      response.status === 204 ||
      method === 'HEAD'
    ) {
      response.body = {};
      if (methods.length > 1)
        response.headers.link =
          '</openapi.json>; rel="service-desc"; type="application/json"' +
          (policy.exposeApiRoot && !root ? ', </>; rel="start"' : '');
    }
    return response;
  }
  return { handle };
}
