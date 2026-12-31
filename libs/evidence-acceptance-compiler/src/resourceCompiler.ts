import {
  parseResponsePath,
  readResponseField,
  rehearseAggregate,
  type AggregateRehearsalEvent,
} from '@evidence/fulfillment';
import {
  canonicalStepRef,
  equalJsonData,
  type ResourceProgram,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  requirementsOf,
  type createHypermediaNavigation,
} from './hypermediaRequirements.js';
import {
  bindDomainOperation,
  problemBody,
  rootEntries,
  type DeliveryRoute,
} from '@evidence/api/delivery';
import { compilerFail } from './storyCompiler.js';
import { problemAssertions } from './problemAssertions.js';
import { bindCompiledExample } from './compiledExamples.js';
import type {
  AcceptanceFlow,
  AcceptanceStep,
  CompiledExample,
  RuleObserver,
} from './types.js';

function domainAssertions(
  ref: string,
  route: DeliveryRoute,
  { result, step }: AggregateRehearsalEvent,
) {
  const collection = result.ok && result.id === undefined;
  const values: Record<string, unknown> = result.ok
    ? result.values
    : problemBody(result.status, result.code, route.path, {
        failedRuleRef: result.failedRuleRef,
        detail: result.message,
      });
  const assertions: Record<string, unknown> = result.ok
    ? {}
    : problemAssertions(result);
  const fields = Object.entries(values);
  if (result.ok && !collection)
    for (const [key, value] of fields)
      assertions[`$[${JSON.stringify(key)}]`] = value;
  for (const [keyPath, value] of Object.entries(step.expect ?? {})) {
    let path = keyPath.startsWith('$')
      ? keyPath
      : `$[${JSON.stringify(keyPath)}]`;
    let segments: (string | number)[];
    try {
      segments = parseResponsePath(path);
    } catch (error) {
      return compilerFail(ref, (error as Error).message);
    }
    if (!result.ok && segments[0] === 'message') {
      segments[0] = 'detail';
      path = '$.detail';
    }
    const [key] = segments;
    if (collection) {
      // The story describes a collection; HTTP carries HAL summaries, not
      // the full records or the offline runner's {items, count} envelope.
      if (key === 'count' || key === 'total') {
        if (route.pagination?.style === 'cursor')
          return compilerFail(ref, 'Cursor collections do not publish a total');
        path = '$.total';
        segments[0] = 'count';
      } else if (key === 'items') {
        path = `$._embedded[${JSON.stringify(route.collectionRel)}]`;
        for (const part of segments.slice(1))
          path += `[${JSON.stringify(part)}]`;
      } else {
        assertions[path] = value;
        continue;
      }
    }
    // HAL metadata is not part of the rehearsal. Validate any path into
    // computed data, including the modeled fields of a whole-body assertion.
    const conflicts =
      key === undefined
        ? fields.some(
            ([name, actual]) =>
              !equalJsonData(readResponseField(value, name), actual),
          )
        : (key !== '_links' || Object.hasOwn(values, key)) &&
          !equalJsonData(
            segments.reduce<unknown>(readResponseField, values),
            value,
          );
    if (conflicts)
      return compilerFail(
        ref,
        `runtime response disagrees with assertion '${path}'`,
      );
    if (!Object.hasOwn(assertions, path)) assertions[path] = value;
  }
  return assertions;
}

/** Public and role-scoped reads can share a route with an owner's write
 * preflight, but must not be used as its strong validator. */
export function hasStrongDomainETag(
  route: DeliveryRoute,
  actingRoleRef: string,
  owns: boolean,
) {
  if (route.domainWrite) return true;
  return (
    owns &&
    route.requiresAuth !== false &&
    route.responseShape !== 'collection' &&
    !!route.operationUses?.some(
      (use) =>
        use.origin === 'required_dependency' &&
        use.dependency === 'strong-etag' &&
        use.actorRef === actingRoleRef,
    )
  );
}

export function compileResourceProgram(
  model: DomainModelDocument,
  story: ResourceProgram,
  routes: readonly DeliveryRoute[],
  schemaOf: (key: string) => string | undefined,
  observeRules?: RuleObserver,
) {
  const selected = new Map(
    story.steps.map((step) => [
      step.id,
      bindDomainOperation(model, routes, story, step) ??
        compilerFail(
          `${story.id}#${step.id}`,
          'Missing selected domain operation',
        ),
    ]),
  );
  const canRead = (step: ResourceProgram['steps'][number]) => {
    const route = selected.get(step.id)!;
    return (
      !route.allowedPartyRoleRefs.length ||
      route.allowedPartyRoleRefs.includes(step.actingRoleRef)
    );
  };
  const trace = rehearseAggregate(
    model,
    story,
    undefined,
    canRead,
    observeRules,
  );
  const byStep = new Map(story.steps.map((step) => [step.id, step]));
  const ref = (id: string) => `${story.id}#${id}`;
  const variable = (id: string) => `domain_${ref(id)}`;
  const strongVersion = new Map<string, string>();
  const steps = trace.map(
    ({ step, ancestors, result, root, command }, index): AcceptanceStep => {
      const route = selected.get(step.id)!;
      const version = strongVersion.get(root);
      const ifMatchStepId = command?.ifMatch && version;
      const strong = hasStrongDomainETag(
        route,
        step.actingRoleRef,
        (byStep.get(root)?.actorSlot ?? 'primary') ===
          (step.actorSlot ?? 'primary'),
      );
      if (result.ok && strong) strongVersion.set(root, step.id);
      const parameters: Record<string, string> = {};
      for (const [, name] of route.path.matchAll(/\{([^{}]+)\}/g)) {
        const source = ancestors.find(
          (id) =>
            byStep.get(id)?.entityRef === route.parameterEntityRefs[name!],
        );
        if (!source)
          return compilerFail(
            ref(step.id),
            `Unresolved domain parameter ${name}`,
          );
        parameters[name!] = variable(source);
      }
      const create = step.operation === 'create' && result.ok;
      const represented = result.ok && result.status !== 204;
      const assertions = domainAssertions(ref(step.id), route, trace[index]!);
      const query = new URLSearchParams(
        Object.entries(step.queryParams ?? {}).map(
          ([key, value]): [string, string] => [key, String(value)],
        ),
      ).toString();
      const entryPath = query ? `${route.path}?${query}` : route.path;
      const source = step.parentStepRef ?? step.targetStepRef;
      const factBindings =
        step.uses &&
        Object.fromEntries(
          Object.entries(step.uses).map(([name, id]) => [
            name,
            canonicalStepRef(story.id, id),
          ]),
        );
      const refs = [
        source,
        step.entitlementRef,
        ...Object.values(factBindings ?? {}),
        version,
      ].flatMap((id) => (id ? [canonicalStepRef(story.id, id)] : []));
      return {
        ref: ref(step.id),
        provenance: {
          kind: step.operation === 'list' ? 'read' : 'aggregate',
          storyId: story.id,
          stepRef: step.id,
        },
        ...(factBindings && { factBindings }),
        ...(step.entitlementRef && {
          entitlementRef: canonicalStepRef(story.id, step.entitlementRef),
        }),
        ...(strong && {
          stepKind:
            step.operation === 'read' ? 'aggregate_read' : 'domain_write',
        }),
        contextRef: story.contextRef,
        route,
        navigation:
          source && step.halRel && !query
            ? { kind: 'follow-hal', fromStepRef: refs[0]!, rel: step.halRel }
            : { kind: 'entry', path: entryPath },
        dependencies: [...new Set(refs)],
        parameters,
        actingRoleRef: step.actingRoleRef,
        actorSlot: step.actorSlot,
        ...(route.requiresAuth === false &&
          route.method === 'GET' && { omitAuth: true }),
        // A clock-free rehearsal is already complete; this only supplies the
        // required transport timestamp and cannot drive a derivation.
        asOf:
          step.asOf ??
          new Date(Date.UTC(2000, 0, 1, 0, 0, index)).toISOString(),
        status: result.status,
        inputs: command?.values ?? step.values ?? {},
        assertions,
        captures: create ? { [variable(step.id)]: '$.id' } : {},
        ...(create &&
          route.shape === 'singleton' && { singletonLocation: true }),
        ...(create && { requiresLocation: true, generatedId: result.id }),
        ...(ifMatchStepId && { ifMatchFrom: ref(ifMatchStepId) }),
        ...(represented &&
          route.responseShape === 'item' && {
            responseSchemaRef: schemaOf(route.entityKey),
          }),
        requiredLinkRels: represented ? ['self'] : [],
      };
    },
  );
  const flow: AcceptanceFlow = {
    id: story.id,
    origin: 'authored',
    primaryContextRef: story.contextRef,
    storyKind: 'primary',
    tier: 'happy',
    tags: story.tags,
    domainSeeds: [],
    steps,
  };
  return { story, flow, trace, canRead };
}
export interface CompiledResourceProgram {
  story: ResourceProgram;
  flow: AcceptanceFlow;
  trace: AggregateRehearsalEvent[];
  canRead: (step: ResourceProgram['steps'][number]) => boolean;
}

/** Prerequisite writes replace matching fixture IDs. Keep the original URI
 * so a scoped run can still use its own seed data. */
export function prependResourcePrograms(
  model: DomainModelDocument,
  flow: AcceptanceFlow,
  prerequisites: CompiledResourceProgram[],
  examples: Map<string, CompiledExample>,
) {
  const prefix = prerequisites.flatMap(({ flow }) =>
    structuredClone(flow.steps),
  );
  const prefixByRef = new Map(prefix.map((step) => [step.ref, step]));
  // Match the final representation of each live instance, within its own
  // parent, so two columns with different chapters cannot exchange IDs.
  const created = prerequisites.flatMap(({ story, trace }) => {
    const finalByInstance = new Map<string, (typeof trace)[number]>();
    const lastWriteByRoot = new Map<string, string>();
    const deleted = new Set<string>();
    for (const event of trace) {
      if (!event.result.ok || event.step.operation === 'list') continue;
      const { operation, id } = event.step;
      const instance = operation === 'create' ? id : event.ancestors.at(-1);
      if (instance !== undefined) {
        finalByInstance.set(instance, event);
        if (operation === 'delete') deleted.add(instance);
      }
      if (operation !== 'read') lastWriteByRoot.set(event.root, id);
    }
    return trace.flatMap((event) => {
      if (!event.result.ok || event.step.operation !== 'create') return [];
      const ref = (id: string) => `${story.id}#${id}`;
      if (
        deleted.has(event.step.id) ||
        event.ancestors.some((id) => deleted.has(id))
      )
        return [];
      return [
        {
          step: prefixByRef.get(ref(event.step.id))!,
          values: finalByInstance.get(event.step.id)!.result.values,
          latest: ref(lastWriteByRoot.get(event.root)!),
          ancestors: event.ancestors.map(ref),
          storyId: story.id,
          stepId: event.step.id,
        },
      ];
    });
  });
  const matched = new Map<string, (typeof created)[number]>();
  const remapped = new Map<string, Map<string, string>>();
  const roots = new Map<string, string>();
  for (const seed of flow.domainSeeds) {
    const parents = seed.dependsOn.flatMap(
      (ref) => matched.get(ref)?.step.ref ?? [],
    );
    const candidates = created.filter(
      (item) =>
        item.step.route.entityRef === seed.entityRef &&
        parents.every((parent) => item.ancestors.includes(parent)),
    );
    if (!candidates.length) continue;
    const options =
      candidates.length === 1
        ? candidates
        : candidates.filter((item) =>
            Object.entries(seed.values).every(
              ([key, value]) =>
                key === 'id' ||
                equalJsonData(value, readResponseField(item.values, key)),
            ),
          );
    if (options.length !== 1)
      return compilerFail(
        seed.ref,
        'Multiple prerequisite instances match this fixture',
      );
    const selected = options[0]!;
    matched.set(seed.ref, selected);
    if (typeof seed.values.id === 'string') {
      if (!selected.ancestors.length) {
        const key = JSON.stringify([seed.entityRef, seed.values.id]);
        const owner = roots.get(key);
        if (owner && owner !== selected.step.ref)
          return compilerFail(seed.ref, 'Duplicate domain root identity');
        roots.set(key, selected.step.ref);
      }
      const ids = remapped.get(selected.storyId) ?? new Map<string, string>();
      if (
        ids.has(selected.stepId) &&
        ids.get(selected.stepId) !== seed.values.id
      )
        return compilerFail(seed.ref, 'Conflicting domain fixture identities');
      ids.set(selected.stepId, seed.values.id);
      remapped.set(selected.storyId, ids);
    }
  }
  // Independent rehearsals each start their ID sequence at one. Reserve all
  // fixture identities before allocating IDs in the combined HTTP session.
  const reserved = new Set<string>();
  for (const seed of flow.domainSeeds)
    if (typeof seed.values.id === 'string') reserved.add(seed.values.id);
  for (const step of flow.steps)
    if (step.generatedId !== undefined) reserved.add(step.generatedId);
  let suffix = 0;
  for (const { story, trace, canRead } of prerequisites) {
    let ids = remapped.get(story.id);
    let changed = false;
    for (const { step, result } of trace) {
      if (step.operation !== 'create' || result.id === undefined) continue;
      const fixture = ids?.get(step.id);
      if (fixture !== undefined) {
        changed ||= fixture !== result.id;
        continue;
      }
      let id = result.id;
      while (reserved.has(id)) id = `${result.id}-${++suffix}`;
      reserved.add(id);
      if (id !== result.id) {
        (ids ??= new Map()).set(step.id, id);
        changed = true;
      }
    }
    if (!changed) continue;
    const replayed = rehearseAggregate(model, story, ids, canRead);
    for (const event of replayed) {
      const { step, result, command } = event;
      const compiled = prefixByRef.get(`${story.id}#${step.id}`)!;
      compiled.assertions = domainAssertions(
        compiled.ref,
        compiled.route,
        event,
      );
      if (step.uses && command?.values) compiled.inputs = command.values;
      if (step.operation === 'create' && result.ok)
        compiled.generatedId = result.id;
      if (compiled.exampleRef)
        bindCompiledExample(examples, compiled, result.values);
    }
  }
  for (const read of flow.steps) {
    const source = matched.get(read.ref);
    if (
      read.stepKind !== 'domain_read' ||
      read.navigation.kind !== 'entry' ||
      !source
    )
      continue;
    read.seedFallbackPath = read.navigation.path;
    read.navigation = { kind: 'entry', path: read.route.path };
    read.parameters = { ...source.step.parameters };
    for (const [, name] of read.route.path.matchAll(/\{([^{}]+)\}/g)) {
      if (read.route.parameterEntityRefs[name!] === source.step.route.entityRef)
        read.parameters[name!] = Object.keys(source.step.captures)[0]!;
      if (!read.parameters[name!])
        return compilerFail(
          read.ref,
          'Missing path parameter from the resource prerequisite',
        );
    }
    read.dependencies = [...new Set([...read.dependencies, source.latest])];
  }
  flow.steps.unshift(...prefix);
}

/** Add discovery after negative probes so the aggregate trace retains one event per command. */
export function followDomainActions(
  flow: AcceptanceFlow,
  routes: readonly DeliveryRoute[],
  navigationOf: ReturnType<typeof createHypermediaNavigation>,
) {
  const entries = rootEntries(routes);
  const output: AcceptanceStep[] = [];
  const sources = new Map<string, DeliveryRoute>();
  for (const route of routes) {
    if (route.method !== 'GET' || route.responseShape !== 'item') continue;
    for (const action of navigationOf(route.id).affordances)
      sources.set(action.targetRouteId, route);
  }
  const byRef = new Map(flow.steps.map((s) => [s.ref, s]));
  const rejectsAccess =
    flow.derivation?.rule === 'auth.foreign_instance' ||
    flow.derivation?.rule === 'auth.forbidden_role';
  for (const step of flow.steps) {
    const target = step.route;
    const denied =
      step.assertions['$.code'] === 'role.forbidden' ||
      (rejectsAccess && step === flow.steps.at(-1));
    const needsVersion =
      target.domainWrite?.requiresIfMatch &&
      !step.ifMatchFrom &&
      (step.status === 409 || step.status === 422);
    if (
      !target.domainWrite ||
      (step.status >= 400 && !denied && !needsVersion)
    ) {
      output.push(step);
      continue;
    }
    const root = !target.domainWrite.requiresIfMatch;
    const source = root ? undefined : sources.get(target.id);
    // The write can be refused even when the actor cannot discover it. In
    // that case replay the preceding successful version, never a denied GET.
    if (
      denied &&
      source &&
      (step.actorSlot === 'foreign' ||
        (source.allowedPartyRoleRefs.length &&
          !source.allowedPartyRoleRefs.includes(step.actingRoleRef)) ||
        (source.operationUses &&
          !source.operationUses.some(
            (use) =>
              use.origin === 'required_dependency' &&
              use.dependency === 'strong-etag' &&
              use.actorRef === step.actingRoleRef,
          )))
    ) {
      output.push(step);
      continue;
    }
    const action = source
      ? navigationOf(source.id).affordances.find(
          (a) => a.targetRouteId === target.id,
        )
      : undefined;
    const rel = root
      ? entries.find((e) => e.route.id === target.id)?.rel
      : action?.rel;
    if (!rel || (root && target.hypermedia?.exposeApiRoot === false)) {
      if (
        target.domainWrite.requiresIfMatch &&
        !step.ifMatchFrom &&
        (step.status < 300 || needsVersion)
      )
        compilerFail(step.ref, 'Missing strong aggregate validator');
      output.push(step);
      continue;
    }
    const ref = `${step.ref}-discover`;
    // Even on a public representation, action links depend on the command actor.
    const discovery: DeliveryRoute = source
      ? { ...source, requiresAuth: target.requiresAuth }
      : {
          ...target,
          id: 'api.root',
          method: 'GET',
          operationId: 'getApiRoot',
          domainWrite: undefined,
          path: '/',
          itemPath: '/',
          cacheContract: undefined,
          parameterEntityRefs: {},
          responseShape: 'item',
        };
    const parameters = Object.fromEntries(
      Object.entries(step.parameters).filter(([key]) =>
        discovery.path.includes(`{${key}}`),
      ),
    );
    const requirements = requirementsOf(
      {
        links: [],
        affordances: !denied && !needsVersion && action ? [action] : [],
      },
      !needsVersion && action ? [action] : [],
    );
    // An explicit detail already supplied both the selected action and its
    // strong validator. A list, another actor or another item cannot do so.
    const previous = step.ifMatchFrom && byRef.get(step.ifMatchFrom);
    if (
      previous &&
      source &&
      !denied &&
      previous.route.id === source.id &&
      previous.actingRoleRef === step.actingRoleRef &&
      previous.actorSlot === step.actorSlot &&
      !previous.omitAuth &&
      equalJsonData(previous.parameters, parameters)
    ) {
      // Following the rel checks it without changing the shared read prefix.
      step.navigation = { kind: 'follow-hal', fromStepRef: previous.ref, rel };
      output.push(step);
      continue;
    }
    output.push({
      ref,
      ...(step.provenance && {
        provenance: { ...step.provenance, purpose: 'discovery' },
      }),
      route: discovery,
      contextRef: step.contextRef,
      navigation: { kind: 'entry', path: discovery.path },
      dependencies: step.dependencies,
      actingRoleRef: step.actingRoleRef,
      actorSlot: step.actorSlot,
      actor: step.actor,
      asOf: step.asOf,
      status: 200,
      parameters,
      captures: {},
      inputs: {},
      assertions: {},
      ...(source && { stepKind: 'aggregate_read' as const }),
      ...requirements,
      ...(root && {
        requiredLinkRels: denied ? ['self'] : ['self', rel],
        ...(denied && { forbiddenLinkRels: [rel] }),
      }),
    });
    if (!denied && !needsVersion)
      step.navigation = { kind: 'follow-hal', fromStepRef: ref, rel };
    step.dependencies = [...step.dependencies, ref];
    if (!root) step.ifMatchFrom = ref;
    output.push(step);
  }
  flow.steps = output;
}
