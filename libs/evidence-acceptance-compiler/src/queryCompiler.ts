import { problemAssertions } from './problemAssertions.js';
import { bindPlanOperations, type DeliveryRoute } from '@evidence/api/delivery';
import type { StoryExecutionPlan } from '@evidence/model-core';
import {
  expectedStoryRejectionStatus,
  type DomainModelDocument,
} from '@evidence/schema';
import { applyStoryExpectations } from './storyCompilationValues.js';
import { copyAcceptancePrefix } from './acceptancePrefix.js';
import { derivedNegativeContract } from './negativeContracts.js';
import { compilerFail } from './storyCompiler.js';
import type { AcceptanceFlow, AcceptanceStep } from './types.js';

function prefixOf(
  plan: StoryExecutionPlan,
  providers: ReadonlyMap<string, AcceptanceFlow>,
) {
  const { source: story, rows } = plan;
  const { fixtures } = plan.program();
  const steps: AcceptanceStep[] = [];
  const seeds = new Map<string, AcceptanceFlow['domainSeeds'][number]>();
  const occurrences = new Set<string>();
  const sources = new Map<string, AcceptanceStep>();
  const fixtureRefs = new Map<string, string>();
  for (const p of story.prerequisites ?? []) {
    const flow = providers.get(p.storyId);
    if (!flow)
      return compilerFail(
        story.id,
        `Missing executable prerequisite ${p.storyId}`,
      );
    const scope = p.alias ?? p.storyId;
    const refs = new Map<string, string>();
    for (const row of rows) {
      if (row.sceneId === scope)
        refs.set(row.issue?.ref ?? `${p.storyId}#${row.stepId}`, row.ref);
      else if (row.sceneId.startsWith(`${scope}.`))
        refs.set(row.ref.slice(scope.length + 1), row.ref);
    }
    // The program uses input slots for fixtures. Their HTTP producer is the
    // preflight of this prerequisite call, not a synthetic query operation.
    for (const fixture of fixtures) {
      if (fixture.sceneId === scope) {
        const ref =
          fixture.sourceRef === `${p.storyId}#${fixture.id}`
            ? `${scope}#${fixture.id}`
            : p.alias
              ? `${scope}/${fixture.sourceRef}`
              : fixture.sourceRef;
        refs.set(fixture.sourceRef, ref);
        fixtureRefs.set(fixture.ref, ref);
      } else if (fixture.sceneId.startsWith(`${scope}.`)) {
        const ref = `${fixture.sceneId}#${fixture.id}`;
        refs.set(ref.slice(scope.length + 1), ref);
        fixtureRefs.set(fixture.ref, ref);
      }
    }
    const length = p.stepId
      ? flow.steps.findIndex(({ ref }) => ref === `${p.storyId}#${p.stepId}`) +
        1
      : flow.steps.length;
    if (!length)
      return compilerFail(story.id, `Missing prerequisite step ${p.stepId}`);
    const prefix = copyAcceptancePrefix(flow.steps, length);
    const rename = (ref: string) =>
      refs.get(ref) ??
      (p.alias ? `${p.alias}#${ref.replaceAll('#', '.')}` : ref);
    const capture = (name: string) => `${p.alias ?? p.storyId}_${name}`;
    const variables = new Map<string, string>();
    for (const item of [...structuredClone(flow.domainSeeds), ...prefix]) {
      const ref = rename(item.ref);
      // An overlapping prerequisite needs its own alias. Only a seed and its
      // preflight are allowed to share the same ref, in distinct namespaces.
      if ('dependsOn' in item ? seeds.has(ref) : occurrences.has(ref))
        return compilerFail(
          story.id,
          `Conflicting prerequisite ${ref}. Use separate aliases.`,
        );
      for (const [name, path] of Object.entries(item.captures)) {
        const variable = capture(name);
        variables.set(name, variable);
        delete item.captures[name];
        item.captures[variable] = path;
      }
      if ('dependsOn' in item) {
        seeds.set(ref, { ...item, ref, dependsOn: item.dependsOn.map(rename) });
        continue;
      }
      if (!item.provenance?.purpose || item.provenance.purpose === 'preflight')
        sources.set(ref, item);
      item.ref = ref;
      item.dependencies = item.dependencies.map(rename);
      if (item.basedOn) item.basedOn = item.basedOn.map(rename);
      if (item.entitlementRef)
        item.entitlementRef = rename(item.entitlementRef);
      if (item.factBindings)
        item.factBindings = Object.fromEntries(
          Object.entries(item.factBindings).map(([alias, ref]) => [
            alias,
            rename(ref),
          ]),
        );
      if (item.navigation.kind !== 'entry')
        item.navigation = {
          ...item.navigation,
          fromStepRef: rename(item.navigation.fromStepRef),
        };
      item.parameters = { ...item.parameters };
      if (item.ifMatchFrom) item.ifMatchFrom = rename(item.ifMatchFrom);
      if (item.asyncPoll)
        item.asyncPoll = {
          ...item.asyncPoll,
          results: item.asyncPoll.results.map((result) => ({
            ...result,
            afterStepRef: rename(result.afterStepRef),
            parameters: { ...result.parameters },
          })),
        };
      occurrences.add(ref);
      steps.push(item);
    }
    for (const item of prefix) {
      for (const params of [
        item.parameters,
        ...(item.asyncPoll?.results.map((r) => r.parameters) ?? []),
      ])
        for (const [name, value] of Object.entries(params))
          params[name] = variables.get(value) ?? value;
    }
  }
  for (const [input, ref] of fixtureRefs) {
    const preflight = sources.get(ref);
    if (preflight?.provenance?.purpose === 'preflight')
      sources.set(input, preflight);
  }
  return { steps, domainSeeds: [...seeds.values()], sources };
}
export function compileQueryPrograms(
  model: DomainModelDocument,
  plans: readonly StoryExecutionPlan[],
  routes: readonly DeliveryRoute[],
  providers: readonly AcceptanceFlow[],
  schemaOf: (key: string) => string | undefined,
  negative: boolean,
  rootId?: string,
) {
  const byId = new Map(providers.map((flow) => [flow.id, flow]));
  const output: AcceptanceFlow[] = [];
  for (const plan of plans) {
    const { source: story, rows } = plan;
    const { bindings, diagnostics } = bindPlanOperations(model, routes, plan);
    if (diagnostics.length)
      return compilerFail(diagnostics[0]!.targetRef!, diagnostics[0]!.message);
    const { sources, ...prefix } = prefixOf(plan, byId);
    const selected = rootId === undefined || rootId === story.id;
    const flow: AcceptanceFlow = {
      id: story.id,
      storyKind: story.kind ?? 'primary',
      tier: 'happy',
      origin: 'authored',
      tags: story.tags,
      primaryContextRef: story.contextRef,
      ...prefix,
    };
    const { steps } = flow;
    for (const row of rows) {
      if (row.sceneId !== story.id) continue;
      const { ref, step, entitlementRef } = row;
      if (
        !('operation' in step) ||
        (step.operation !== 'read' && step.operation !== 'list')
      )
        return compilerFail(ref, 'Expected query operation');
      const route = bindings.get(ref) ?? compilerFail(ref, 'Unbound GET');
      flow.primaryContextRef ??= route.contextRef;
      const actorSlot = 'actorSlot' in step ? step.actorSlot : undefined;
      const sourceRef = row.targetRef ?? row.parentRef;
      const source = sourceRef ? sources.get(sourceRef) : undefined;
      if (sourceRef && !source)
        return compilerFail(ref, `Missing executable source ${sourceRef}`);
      const parameters: Record<string, string> = {};
      const dependencies = new Set<string>(source ? [source.ref] : []);
      const right = entitlementRef ? sources.get(entitlementRef) : undefined;
      if (entitlementRef && !right)
        return compilerFail(
          ref,
          `Missing entitlement source ${entitlementRef}`,
        );
      if (right) dependencies.add(right.ref);
      for (const [key, entityRef] of Object.entries(
        route.parameterEntityRefs,
      )) {
        if (!route.path.includes(`{${key}}`)) continue;
        const matching = (item: AcceptanceStep) =>
          item.route.entityRef === entityRef &&
          item.status < 300 &&
          item.status !== 204;
        // Follow only the selected carrier's causal chain. A later sibling of
        // the same type is not an implicit path parameter.
        const upstream = new Set<AcceptanceStep>();
        if (source) upstream.add(source);
        else {
          // An implicit detail can sample a unique prerequisite or this
          // actor's collection, never the last result of an arbitrary role.
          for (const item of sources.values())
            if (
              matching(item) &&
              (item.provenance?.purpose === 'preflight' ||
                item.route.method === 'POST' ||
                (item.route.responseShape === 'collection' &&
                  item.actingRoleRef === step.actorRef &&
                  item.actorSlot === actorSlot))
            )
              upstream.add(item);
        }
        let provider: AcceptanceStep | undefined;
        for (const item of upstream) {
          if (matching(item)) {
            if (provider)
              return compilerFail(
                ref,
                `Ambiguous resource for ${route.path} (${key})`,
              );
            provider = item;
          } else {
            for (const dependency of item.dependencies) {
              const earlier = sources.get(dependency);
              if (earlier) upstream.add(earlier);
            }
          }
        }
        if (!provider)
          return compilerFail(
            ref,
            `Missing resource for ${route.path} (${key})`,
          );
        const path =
          provider.route.responseShape === 'collection'
            ? `$._embedded[${JSON.stringify(provider.route.collectionRel)}][0].id`
            : '$.id';
        const variable =
          Object.entries(provider.captures).find(([, v]) => v === path)?.[0] ??
          `read_${steps.indexOf(provider)}_${key}`;
        provider.captures[variable] = path;
        parameters[key] = variable;
        dependencies.add(provider.ref);
      }
      const query = new URLSearchParams(
        Object.entries(step.queryParams ?? {}).map(
          ([k, v]) => [k, String(v)] as [string, string],
        ),
      ).toString();
      const path = route.path + (query ? `?${query}` : '');
      const status = expectedStoryRejectionStatus(step) ?? 200;
      const get: AcceptanceStep = {
        ref,
        provenance: { kind: 'read', storyId: row.storyId, stepRef: row.stepId },
        route,
        contextRef: route.contextRef,
        actingRoleRef: step.actorRef,
        ...(right && { entitlementRef: right.ref }),
        ...(actorSlot && { actorSlot }),
        asOf: step.asOf ?? steps.at(-1)?.asOf ?? '2000-01-01T00:00:00Z',
        status,
        inputs: {},
        captures: {},
        parameters,
        dependencies: [...dependencies],
        assertions: applyStoryExpectations(ref, route, status, step.expect, {}),
        requiredLinkRels: status < 400 ? ['self'] : [],
        navigation:
          source && step.halRel && status < 400 && !query
            ? { kind: 'follow-hal', fromStepRef: source.ref, rel: step.halRel }
            : { kind: 'entry', path },
        ...(status < 400 &&
          route.responseShape === 'item' &&
          !route.id.startsWith('route.read-from-') && {
            responseSchemaRef: schemaOf(route.entityKey),
          }),
        ...((status === 401 || route.requiresAuth === false) && {
          omitAuth: true,
        }),
      };
      if (selected && negative && status < 400) {
        const denied = derivedNegativeContract('auth.forbidden_role');
        for (const actor of step.deniedActorRefs ?? []) {
          const id = `${story.id}__${step.id}__forbidden-${actor}`;
          output.push({
            ...flow,
            id,
            origin: 'derived',
            tier: 'derived_negative',
            parentFlowId: flow.id,
            derivation: {
              rule: 'auth.forbidden_role',
              sourceFlowId: flow.id,
              sourceStepRef: ref,
              distinguishingKey: actor,
            },
            steps: [
              ...copyAcceptancePrefix(steps, steps.length),
              {
                ...get,
                ref: `${id}#reject`,
                provenance: { ...get.provenance!, purpose: 'negative' },
                actingRoleRef: actor,
                navigation: { kind: 'entry', path },
                status: denied.status,
                assertions: problemAssertions(denied),
                requiredLinkRels: [],
                responseSchemaRef: undefined,
              },
            ],
          });
        }
      }
      sources.set(ref, get);
      steps.push(get);
    }
    byId.set(story.id, flow);
    if (selected) output.push(flow);
  }
  return output;
}
