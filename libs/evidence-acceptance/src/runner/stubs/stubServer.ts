import { serve, type ServerType } from '@hono/node-server';
import { Hono, type Context as HttpContext } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { MIMEType } from 'node:util';
import {
  OpenAPIBackend,
  type Document,
  type Operation,
  type Request as ContractRequest,
} from 'openapi-backend';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AddressInfo } from 'node:net';
import { prepareHttpDispatcher } from '@evidence/api';
import {
  numericConstraints,
  problemBody,
  PROBLEM_MEDIA_TYPE,
} from '@evidence/api/delivery';
import {
  exampleCapabilityResults,
  prepareAggregateRuntime,
  prepareFulfillmentRuntime,
  readResponseField as field,
  type FactInstance,
  type RuntimePorts,
} from '@evidence/fulfillment';
import { equalJsonData } from '@evidence/schema';
import {
  fixedProblem,
  type ProblemResponse,
  type FixedProblemCode,
  type WorkspaceAcceptanceConfig,
} from '@evidence/delivery-contracts';
import {
  domainSeedResourceId,
  type SuiteFlow,
  type SuiteStep,
} from '@evidence/acceptance-compiler';

import type { StubContract } from './stubContract.js';
import { bindEvidenceIds } from '../../suite/evidenceIds.js';

// A request supplies a fresh store even when its stub shares this context with other flows.
const fixtures = new AsyncLocalStorage<
  NonNullable<SuiteStep['capabilityResults']>
>();

/** Match the OpenAPI backend's exact-path, then longest-literal precedence. */
function indexOperations(operations: readonly Operation[]) {
  const exact = new Map(
    operations.map((op) => [`${op.method} ${op.path}`, op]),
  );
  const templates = Map.groupBy(
    operations
      .filter(({ path }) => path.includes('{'))
      .map((op) => ({
        op,
        specificity: op.path.replace(/\{.*?\}/g, '').length,
        pattern: new RegExp(
          `^${op.path
            .split(/(\{[^}]+\})/g)
            .map((part, index) =>
              index % 2 ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
            )
            .join('')}$`,
        ),
      }))
      .sort((a, b) => b.specificity - a.specificity),
    ({ op }) => op.method,
  );
  return (method: string, pathname: string) => {
    const verb = method.toLowerCase();
    return (
      exact.get(`${verb} ${pathname}`) ??
      templates.get(verb)?.find(({ pattern }) => pattern.test(pathname))?.op
    );
  };
}

export function prepareStubContract(
  source: StubContract | undefined,
  ownership?: WorkspaceAcceptanceConfig['ownership'],
) {
  if (!source) return undefined;
  let runtimeFactory: ReturnType<typeof prepareFulfillmentRuntime> | undefined;
  const ownershipRejectionStatus =
    source.ownershipRejectionStatus ?? ownership?.rejectionStatus;
  const dispatchers = new Map<
    string | undefined,
    ReturnType<typeof prepareHttpDispatcher>
  >();
  const hypermedia = {
    links: source.hypermedia,
    affordances: source.affordances,
  };
  const initialize = async () => {
    const definition = structuredClone(source.document) as Document;
    let shareAjv = false;
    try {
      shareAjv = !/"\$(?:id|anchor|dynamicAnchor|recursiveAnchor)":/.test(
        JSON.stringify(definition),
      );
    } catch {
      // Leave unusual non-JSON documents with per-operation schema registries.
    }
    const validators = new Map<string, InstanceType<typeof Ajv2020>>();
    const router = new OpenAPIBackend({
      definition,
      quick: true,
      validate: true,
      coerceTypes: false,
      ignoreTrailingSlashes: false,
      ajvOpts: { strict: false, allErrors: true },
      customizeAjv: (_original, options) => {
        if (!shareAjv) return addFormats.default(new Ajv2020(options));
        // Body and parameter schemas use different coercion options. Add no
        // request schemas to the shared registry, so references stay local.
        const key = JSON.stringify(options);
        let validator = validators.get(key);
        if (!validator) {
          validator = addFormats.default(
            new Ajv2020({ ...options, addUsedSchema: false }),
          );
          validators.set(key, validator);
        }
        return validator;
      },
    });
    await router.init();
    const operations = router.getOperations();
    if (
      operations.length !==
      source.routes.length + Number(Boolean(source.document.paths['/']?.get))
    )
      throw new Error('OpenAPI stub routing is incomplete');
    return { backend: router, match: indexOperations(operations) };
  };
  let backend: ReturnType<typeof initialize> | undefined;
  return {
    source,
    strictOwnership: ownership?.mode === 'strict',
    contexts: new Set(source.contextIds),
    routesByOperation: new Map(
      source.routes.map((route) => [route.operationId, route]),
    ),
    createRuntime: (ports: RuntimePorts) =>
      (runtimeFactory ??= prepareFulfillmentRuntime(source.model))(ports),
    createAggregates: prepareAggregateRuntime(source.model, {
      ownershipRejectionStatus,
    }),
    dispatcherFor(context?: string) {
      let factory = dispatchers.get(context);
      if (!factory) {
        const routes =
          context === undefined
            ? source.routes
            : source.routes.filter(({ contextRef }) => contextRef === context);
        factory = prepareHttpDispatcher({
          document: source.model,
          routes,
          hypermedia,
          authorizeRead: source.authorizeRead,
          ownerOfFact: source.ownerOfFact,
          ownershipRejectionStatus,
        });
        dispatchers.set(context, factory);
      }
      return factory;
    },
    getBackend: () =>
      (backend ??= initialize().catch((error) => {
        backend = undefined;
        throw error;
      })),
  };
}

/** Each HTTP request replays its flow step's clock, capability results and causal captures. */
export async function startContractStubs(
  input: StubContract | ReturnType<typeof prepareStubContract>,
  flow: Pick<SuiteFlow, 'domainSeeds' | 'steps'>,
  evidenceIds: ReadonlyMap<string, string> = new Map(),
  debug?: { roleOverrides?: ReadonlyMap<string, string>; asOf?: string },
) {
  const contract =
    input && ('getBackend' in input ? input : prepareStubContract(input));
  const source = contract?.source;
  const runtime = contract?.createRuntime({
    clock: () => flow.steps[0]?.asOf ?? new Date().toISOString(),
    idGenerator: (key, n) => `${key}-${n}`,
    capabilities: {
      invoke({ roleKey, operation }) {
        const result = fixtures.getStore()?.[`${roleKey}.${operation}`];
        if (!result)
          throw new Error(
            `Missing capability fixture for ${roleKey}.${operation}`,
          );
        return result;
      },
    },
  });
  if (runtime && source?.readFixtures) {
    const records = new Map<string, FactInstance>();
    for (const [key, rows] of Object.entries(source.readFixtures)) {
      const entity = source.model.entities.find((e) => e.key === key);
      if (!entity || !('contextRef' in entity))
        throw new Error(`Unknown reference data ${key}`);
      for (const values of rows)
        records.set(values.id, {
          instanceId: values.id,
          entityKey: key,
          entityRef: entity.id,
          contextRef: entity.contextRef,
          values,
          parentRefs: [],
        });
    }
    const { get, instances } = runtime;
    runtime.get = (id) => get(id) ?? records.get(id);
    runtime.instances = (ref) => [
      ...instances(ref),
      ...[...records.values()].filter((row) => !ref || ref === row.entityRef),
    ];
  }
  const ids = new Map<string, string>();
  const seeds = new Map(flow.domainSeeds.map((seed) => [seed.ref, seed]));
  const aggregates = contract?.createAggregates();
  const addresses = new Map<string, readonly string[]>();
  const latestWrite = new Map<string, string>();
  const addressesByRef = new Map<
    string,
    { entityRef: string; address: readonly string[] }
  >();
  function remember(
    ref: string,
    entityRef: string,
    address: readonly string[],
    write = false,
  ) {
    const id = address.at(-1)!;
    addresses.set(id, address);
    addressesByRef.set(ref, { entityRef, address });
    if (write) latestWrite.set(id, ref);
  }
  function bindings(step: SuiteStep) {
    const idOf = (ref: string) => {
      const id = ids.get(ref);
      if (!id || !step.dependencies.includes(ref))
        throw new Error(`${step.ref}: Missing captured instance ${ref}`);
      return id;
    };
    const basedOn = step.basedOn?.map(idOf);
    const factBindings =
      step.factBindings &&
      Object.fromEntries(
        Object.entries(step.factBindings).map(([name, ref]) => [
          name,
          idOf(ref),
        ]),
      );
    const entitlement = step.entitlementRef
      ? addressesByRef.get(step.entitlementRef)
      : undefined;
    if (
      step.entitlementRef &&
      (!entitlement || idOf(step.entitlementRef) !== entitlement.address.at(-1))
    )
      throw new Error(`${step.ref}: Missing captured entitlement`);
    return { basedOn, factBindings, entitlement };
  }
  let owners: Map<string, string> | undefined;
  if (runtime && source && aggregates) {
    for (const seed of flow.domainSeeds) {
      const { entityRef, evidence, owner } = seed;
      const instanceId = domainSeedResourceId(seed.ref, seed.values);
      const parentRefs = seed.dependsOn.map((ref) => ids.get(ref)!);
      // Ordinary preflight fixtures remain read-only. Only explicit aggregate
      // inputs participate in live aggregate addressing and If-Match checks.
      if (seed.aggregate) {
        const parent = seed.dependsOn[0];
        const address = parent
          ? [...addressesByRef.get(parent)!.address, instanceId]
          : [instanceId];
        aggregates.seed(entityRef, address, seed.values, owner);
        remember(seed.ref, entityRef, address);
      }
      let values = seed.values;
      if (
        Object.hasOwn(values, 'id') &&
        !source.model.entities
          .find(({ id }) => id === entityRef)
          ?.attributes?.some(({ name }) => name === 'id')
      ) {
        const { id: _id, ...data } = values;
        values = data;
      }
      const fact = { instanceId, entityRef, parentRefs, values };
      if (evidence) runtime.seedEvidenceFact({ ...evidence, ...fact });
      else runtime.seedDomainFact(fact);
      if (owner) (owners ??= new Map()).set(instanceId, owner);
      ids.set(seed.ref, instanceId);
    }
  }
  // A discovery GET and the preceding write can resolve to the same fact.
  const parents = (step: SuiteStep) => [
    ...new Set(step.dependencies.flatMap((ref) => ids.get(ref) ?? [])),
  ];
  const app = new Hono();
  const problem = (
    http: HttpContext,
    failure: FixedProblemCode | ProblemResponse<'idempotency.conflict'>,
  ) => {
    const { status, code } =
      typeof failure === 'string' ? fixedProblem(failure) : failure;
    return new Response(
      JSON.stringify(
        problemBody(status, code, http.req.path.replace(/^\/[^/]+\//, '/')),
      ),
      { status, headers: { 'content-type': PROBLEM_MEDIA_TYPE } },
    );
  };
  app.notFound((http) => problem(http, 'route.missing'));
  app.onError((_error, http) => problem(http, 'internal.error'));
  let server: ServerType | undefined;
  if (contract && runtime) {
    const { source, contexts, routesByOperation } = contract;
    const { backend, match } = await contract.getBackend();
    const ownerOfFact: StubContract['ownerOfFact'] = owners
      ? ({ instanceId }) => {
          const actor = owners.get(instanceId);
          return actor ? { actor } : undefined;
        }
      : undefined;
    const dispatcher = contract.dispatcherFor()(
      runtime,
      aggregates,
      ownerOfFact,
    );
    const operationKey = (context: string, method: string, path: string) =>
      `${context}\0${method}\0${path}`;
    const stepsByOperation = Map.groupBy(flow.steps, (step) =>
      operationKey(step.contextRef, step.route.method, step.route.path),
    );
    const stepsByRef = Map.groupBy(flow.steps, ({ ref }) => ref);
    // A prepared contract is shared; a replay belongs only to this flow's ledger.
    const replays = new Map<
      string,
      {
        inputs: unknown;
        body: string;
        status: number;
        headers: Record<string, string>;
      }
    >();
    function stepFor(
      key: string,
      ref: string | undefined,
      role: string,
      body: unknown,
    ) {
      const matches = (step: SuiteStep) =>
        (debug?.roleOverrides?.get(step.ref) ?? step.actingRoleRef) === role &&
        equalJsonData(bindEvidenceIds(step.inputs, evidenceIds), body);
      const tagged =
        ref === undefined
          ? undefined
          : stepsByRef
              .get(ref)
              ?.find(
                (step) =>
                  operationKey(
                    step.contextRef,
                    step.route.method,
                    step.route.path,
                  ) === key && matches(step),
              );
      if (tagged) return tagged;
      let only: SuiteStep | undefined;
      for (const step of stepsByOperation.get(key) ?? []) {
        if (!matches(step)) continue;
        if (only) return undefined;
        only = step;
      }
      return only;
    }
    const handle = (
      operation: Operation,
      http: HttpContext,
      contextId: string,
      request: ContractRequest,
    ) => {
      const route = routesByOperation.get(operation.operationId ?? '');
      const req = http.req;
      if (!route || route.contextRef !== contextId) return http.notFound();
      let body: unknown = request.body;
      if (typeof body === 'string' && body) {
        try {
          body = JSON.parse(body);
        } catch {
          // Retain the wire text for the schema validator's parse diagnostic.
        }
      }
      // A parsed string can itself look like JSON. Keep its original quoting
      // for the validator, which also parses string inputs.
      const validationRequest =
        typeof body === 'object' ? { ...request, body } : request;
      // The dispatcher evaluates the real If-Match against the aggregate. A
      // missing or malformed version is a 412 precondition failure.
      const errors =
        backend.validateRequest(
          route.domainWrite?.requiresIfMatch
            ? {
                ...validationRequest,
                headers: {
                  ...request.headers,
                  'if-match': '"aggregate-version"',
                },
              }
            : validationRequest,
          operation,
        ).errors ?? [];
      // The backend validates the JSON schema but does not reject unsupported
      // media types. Keep that transport error separate from domain input errors.
      const json = () => {
        try {
          return (
            new MIMEType(req.header('content-type') ?? '').essence ===
            'application/json'
          );
        } catch {
          return false;
        }
      };
      const hasBody = route.method !== 'GET' && route.method !== 'DELETE';
      if (
        (hasBody && !json()) ||
        errors.some(({ keyword }) => keyword === 'parse')
      )
        return problem(http, 'request.malformed');
      // Bounds projected from CEL describe successful writes. Let the dispatcher
      // check primitive types and run the rule so the rejection identifies it.
      const inputErrors = errors.filter(({ keyword, instancePath, params }) => {
        if (
          keyword !== 'minimum' &&
          keyword !== 'maximum' &&
          keyword !== 'exclusiveMinimum' &&
          keyword !== 'exclusiveMaximum'
        )
          return true;
        const field = /^\/requestBody\/([^/]+)$/u.exec(instancePath)?.[1];
        if (!field || typeof params.limit !== 'number') return true;
        return numericConstraints(route).get(field)?.[keyword] !== params.limit;
      });
      const inputError = inputErrors.length
        ? inputErrors.some(
            ({ keyword }) =>
              keyword === 'additionalProperties' ||
              keyword === 'unevaluatedProperties',
          )
          ? 'input.forbiddenField'
          : 'input.invalid'
        : undefined;
      const role = req.header('x-evidence-role') ?? '';
      if (route.requiresAuth && !role)
        return problem(http, 'auth.unauthenticated');
      const inputs = hasBody ? body : {};
      const actor = req.header('x-evidence-actor');
      const policy = route.idempotencyHeader;
      const key = policy && req.header(policy.name);
      const replayKey =
        key && JSON.stringify([contextId, request.path, role, actor, key]);
      if (policy && replayKey) {
        const previous = replays.get(replayKey);
        if (previous) {
          if (!equalJsonData(previous.inputs, inputs))
            return problem(http, {
              code: 'idempotency.conflict',
              status: policy.payloadMismatchStatus,
            });
          return new Response(previous.body, previous);
        }
      }
      const step = stepFor(
        operationKey(contextId, req.method, route.path),
        req.header('x-evidence-step'),
        role,
        inputs,
      );
      const captures = step && bindings(step);
      const resultUse = route.delivery?.resultUse;
      if (resultUse && step && captures?.factBindings) {
        const id = captures.factBindings[resultUse];
        if (!id || latestWrite.get(id) !== step.factBindings?.[resultUse])
          return problem(http, 'input.invalid');
      }
      const expectedId = step?.assertions['$["id"]'];
      const asOf =
        debug?.asOf ??
        step?.asOf ??
        (flow.steps.length
          ? runtime.clock()
          : (req.header('x-evidence-asof') ?? runtime.clock()));
      if (step?.actor && actor !== bindEvidenceIds(step.actor, evidenceIds))
        return problem(http, 'role.forbidden');
      if (typeof asOf !== 'string') return problem(http, 'input.invalid');
      const response = fixtures.run(
        bindEvidenceIds(step?.capabilityResults ?? {}, evidenceIds),
        () =>
          dispatcher.handle({
            method: route.method,
            path: request.path,
            asOf,
            headers: {
              accept: req.header('accept'),
              'if-match': req.header('if-match'),
              'if-none-match': req.header('if-none-match'),
            },
            body: inputs,
            inputError,
            parentInstanceIds: step ? parents(step) : [],
            ...captures,
            principal: role
              ? {
                  roleRef: role,
                  actor,
                  partition: contract.strictOwnership ? actor : undefined,
                }
              : undefined,
            recipient:
              step?.recipient && bindEvidenceIds(step.recipient, evidenceIds),
            injectedInstanceId:
              typeof expectedId === 'string' ? expectedId : undefined,
          }),
      );
      if (
        step &&
        response.status < 300 &&
        response.status !== 204 &&
        route.responseShape === 'item'
      ) {
        const id = response.instanceId ?? field(response.body, 'id');
        if (typeof id === 'string') {
          ids.set(step.ref, id);
          const address = response.aggregateAddress ?? addresses.get(id);
          if (address)
            remember(step.ref, route.entityRef, address, !!route.domainWrite);
        }
      }
      if (replayKey && (response.status === 201 || response.status === 202)) {
        const { status, headers } = response;
        const body = JSON.stringify(response.body);
        replays.set(replayKey, { inputs, body, status, headers });
        return new Response(body, { status, headers });
      }
      return response.status === 304 || response.status === 204
        ? new Response(null, {
            status: response.status,
            headers: response.headers,
          })
        : http.json(
            response.body,
            response.status as ContentfulStatusCode,
            response.headers,
          );
    };
    const scoped = new Map<string, typeof dispatcher>();
    app.all('/:contextId/*', async (c) => {
      const contextId = c.req.param('contextId');
      const url = new URL(c.req.url);
      const prefix = '/' + contextId;
      if (!contexts.has(contextId) || !url.pathname.startsWith(prefix + '/'))
        return c.notFound();
      const pathname = url.pathname.slice(prefix.length);
      if (
        pathname === '/openapi.json' &&
        ['GET', 'HEAD'].includes(c.req.method)
      )
        return c.json(source.document);
      const method = c.req.method;
      const headers = c.req.header();
      const path = pathname + url.search;
      const operation =
        pathname !== '/' &&
        ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method) &&
        match(method, backend.router.normalizePath(pathname));
      if (!operation) {
        let dispatcher = scoped.get(contextId);
        if (!dispatcher) {
          dispatcher = contract.dispatcherFor(contextId)(
            runtime,
            aggregates,
            ownerOfFact,
          );
          scoped.set(contextId, dispatcher);
        }
        // A POST that failed OpenAPI routing must only probe for 404 vs 405.
        const response = dispatcher.handle({
          method: ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)
            ? 'UNSUPPORTED'
            : method,
          path,
          headers,
          principal: headers['x-evidence-role']
            ? {
                roleRef: headers['x-evidence-role'],
                actor: headers['x-evidence-actor'],
              }
            : undefined,
        });
        return new Response(
          response.status === 204 ||
          response.status === 304 ||
          method === 'HEAD'
            ? null
            : JSON.stringify(response.body),
          response,
        );
      }
      return handle(operation, c, contextId, {
        path,
        method,
        headers,
        ...(['POST', 'PUT', 'PATCH'].includes(method) && {
          body: await c.req.text(),
        }),
      });
    });
    server = await new Promise<ServerType>((resolve, reject) => {
      const listener = serve(
        { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
        () => {
          listener.off('error', reject);
          resolve(listener);
        },
      );
      listener.once('error', reject);
    });
  }
  return {
    invalidate(refs: readonly string[]) {
      for (const ref of refs) {
        const seed = seeds.get(ref);
        if (seed) ids.set(ref, domainSeedResourceId(ref, seed.values));
        else {
          ids.delete(ref);
          addressesByRef.delete(ref);
        }
      }
    },
    recordDomainRead(step: SuiteStep, value: unknown) {
      const seed = seeds.get(step.ref);
      if (!runtime || !seed) return;
      const values = bindEvidenceIds(seed.values, evidenceIds);
      const instanceId = domainSeedResourceId(seed.ref, values);
      if (instanceId === ids.get(step.ref) || field(value, 'id') !== instanceId)
        return;

      // A live aggregate can supply a different ID from the authored seed.
      const parentRefs = seed.dependsOn.map((ref) => ids.get(ref)!);
      const existing = runtime.get(instanceId);
      if (!existing) {
        runtime.seedDomainFact({
          instanceId,
          entityRef: seed.entityRef,
          parentRefs,
          values,
        });
      } else if (
        existing.entityRef !== seed.entityRef ||
        existing.emittedAt !== undefined ||
        !equalJsonData(existing.values, values) ||
        !equalJsonData(existing.parentRefs, parentRefs)
      ) {
        throw new Error(
          `Domain preflight ${step.ref} conflicts with instance '${instanceId}'.`,
        );
      }
      ids.set(step.ref, instanceId);
    },
    recordResource(step: SuiteStep, pathname: string, value: unknown) {
      if (
        !source ||
        !runtime ||
        !value ||
        typeof value !== 'object' ||
        ids.has(step.ref)
      )
        return;
      const route = step.route.operationId
        ? contract?.routesByOperation.get(step.route.operationId)
        : source.routes.find(
            (r) =>
              r.method === step.route.method &&
              r.path === step.route.path &&
              r.contextRef === step.contextRef,
          );
      if (!route || route.responseShape !== 'item') return;
      const observed = field(value, 'id');
      if (route.domainWrite || route.method === 'GET') {
        if (typeof observed !== 'string') return;
        // A live aggregate can supply the input of a later, stubbed issue.
        // Copy only modeled fields and the addressed parent, never HAL state.
        const node = aggregates?.nodeOf(route.entityRef);
        if (node) {
          const { entity, parentRef } = node;
          const parentRefs =
            runtime.get(observed)?.parentRefs ??
            (parentRef
              ? parents(step).filter(
                  (id) => runtime.get(id)?.entityRef === parentRef,
                )
              : []);
          if (parentRef && parentRefs.length !== 1)
            throw new Error(`${step.ref}: Missing unique aggregate parent.`);
          const address = [
            ...(parentRefs.length ? (addresses.get(parentRefs[0]!) ?? []) : []),
            observed,
          ];
          if (route.domainWrite) {
            // A scoped real service supplied the write. Replay its actual identity and
            // captured inputs so a later stubbed confirmation can check the same write.
            const { factBindings } = bindings(step);
            const facts =
              factBindings &&
              Object.fromEntries(
                Object.entries(factBindings).map(([name, id]) => {
                  const fact = runtime.get(id);
                  if (!fact)
                    throw new Error(`${step.ref}: Unavailable fact ${name}`);
                  return [name, fact];
                }),
              );
            const create = route.method === 'POST';
            const target = create ? address.slice(0, -1) : address;
            const current = aggregates!.inspect(
              create ? (parentRef ?? route.entityRef) : route.entityRef,
              target,
            );
            const result = aggregates!.execute({
              operation: create
                ? 'create'
                : route.method === 'PUT'
                  ? 'replace'
                  : 'update',
              entityRef: entity.id,
              address: target,
              facts,
              actingRoleRef: step.actingRoleRef,
              actor: step.actor
                ? bindEvidenceIds(step.actor, evidenceIds)
                : (step.actorSlot ?? 'primary'),
              asOf: debug?.asOf ?? step.asOf,
              injectedInstanceId: create ? observed : undefined,
              ifMatch: current.ok ? current.etag : undefined,
              values: bindEvidenceIds(step.inputs, evidenceIds),
            });
            if (
              !result.ok ||
              Object.entries(result.values).some(
                ([key, expected]) =>
                  !equalJsonData(field(value, key), expected),
              )
            )
              throw new Error(
                `${step.ref}: Observed aggregate write differs from the modeled result`,
              );
          }
          remember(step.ref, entity.id, address, !!route.domainWrite);
          runtime.seedDomainFact(
            {
              instanceId: observed,
              entityRef: entity.id,
              parentRefs,
              values: Object.fromEntries(
                (entity.attributes ?? []).flatMap(({ name }) =>
                  Object.hasOwn(value, name)
                    ? [[name, field(value, name)]]
                    : [],
                ),
              ),
            },
            { refresh: true },
          );
        }
        ids.set(step.ref, observed);
        return;
      }
      if (route.method !== 'POST') return;
      const id =
        typeof observed === 'string'
          ? observed
          : decodeURIComponent(pathname.split('/').at(-1)!);
      const { basedOn, factBindings: uses } = bindings(step);
      const result = runtime.dispatch(
        {
          basedOn,
          uses,
          entityRef: route.entityRef,
          routeId: route.id,
          parentInstanceIds: parents(step),
          actingRoleRef: step.actingRoleRef,
          asOf: debug?.asOf ?? step.asOf,
          callerInputs: bindEvidenceIds(step.inputs, evidenceIds),
          injectedInstanceId: id,
          injectedCapabilityResults: exampleCapabilityResults(
            route.capabilities,
            value as Record<string, unknown>,
          ),
        },
        aggregates,
      );
      if (!result.ok) throw new Error(`${pathname}: ${result.message}`);
      ids.set(step.ref, id);
    },
    address(contextId: string, pathname: string, search: string) {
      const address = server?.address() as AddressInfo | undefined;
      if (!address || !contract?.contexts.has(contextId))
        throw new Error(`Missing HTTP stub for ${contextId}`);
      return new URL(
        `http://127.0.0.1:${address.port}/${contextId}${pathname}${search}`,
      );
    },
    async close() {
      const listener = server;
      if (!listener) return;
      server = undefined;
      await new Promise<void>((resolve, reject) => {
        listener.close((error) => (error ? reject(error) : resolve()));
        if ('closeAllConnections' in listener) listener.closeAllConnections();
      });
    },
  };
}
