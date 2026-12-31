import type {
  AggregateResult,
  StoryRehearsalOptions,
  DeliverySource,
  DispatchCommand,
  DispatchResult,
  FulfillmentRuntime,
} from '@evidence/fulfillment';
import {
  storyPlanTarget,
  storyStepInstanceId,
  type BusinessStoryStepContext,
  type StoryExecutionPlan,
  type StoryExecutionRow,
} from '@evidence/model-core';
import { compilerFail } from './storyCompilationDiagnostics.js';
import type { RuleCase } from './ruleCounterexample.js';
import type { StoryLineage } from './storyCompilationLineage.js';
import type { CaptureStoryValue } from './storyCompilationPaths.js';
import type { AcceptanceStep, DomainSeed } from './types.js';

/** A template with required inputs cannot be replayed alone. Probe its bound
 * occurrence before dispatch, including the domain facts of preceding scenes. */
export function sceneCounterexamples(
  plan: StoryExecutionPlan,
  rules: readonly RuleCase[],
  steps: AcceptanceStep[],
  lineage: StoryLineage,
  byInstance: ReadonlyMap<string, AcceptanceStep | DomainSeed>,
  capture: CaptureStoryValue,
  roots: ReadonlyMap<string, string>,
  parents: ReadonlyMap<string, string>,
  routeOf: (
    context: BusinessStoryStepContext,
  ) => AcceptanceStep['route'] | undefined,
) {
  const byRef = new Map(plan.rows.map((row) => [row.ref, row]));
  const stepRef = (row: StoryExecutionRow) =>
    plan.composite ? row.instanceId : row.ref;
  const outputRef = (key: string) =>
    key.startsWith('input.') && !key.includes('#')
      ? `${plan.storyId}#${key}`
      : stepRef(byRef.get(key) ?? compilerFail(key, 'unknown rule dependency'));
  const byTarget = Map.groupBy(rules, ({ target }) => stepRef(target));
  const planned = plan.composite
    ? new Map(plan.rows.map((row) => [row.instanceId, row]))
    : byRef;
  const versionRoots = new Map<string, string>();
  function preceding(target: StoryExecutionRow, key: string) {
    const name = key.startsWith(`${target.storyId}#`)
      ? key.slice(target.storyId.length + 1)
      : key;
    // A bare dependency belongs to the current call. Inline operations have
    // separate scene IDs, so resolve their sibling alias in the same scope.
    let ref: string | undefined;
    if (name.startsWith('input.') && !name.includes('#')) {
      ref = outputRef(target.bindings[name.slice(6)] ?? name);
    } else {
      const row = name.includes('#')
        ? storyPlanTarget(plan, name)
        : (byRef.get(`${target.sceneId}#${name}`) ??
          storyPlanTarget(plan, [...target.path.slice(0, -1), name].join('.')));
      if (row) ref = stepRef(row);
    }
    if (!ref || !lineage.emitted.has(ref))
      return compilerFail(
        target.instanceId,
        `unknown preceding dependency '${key}'`,
      );
    return ref;
  }
  // Only a changed basis can select a prefix earlier than the current command.
  const snapshots = rules.some(
    ({ example, target }) =>
      !('entityRef' in target.step) && example.basedOn !== undefined,
  )
    ? new Map<string | undefined, FulfillmentRuntime>()
    : undefined;
  const results: {
    ref: string;
    rule: RuleCase;
    prefix: number;
    patch: Partial<AcceptanceStep>;
    result: DispatchResult | AggregateResult;
  }[] = [];
  const beforeDomainWrite: StoryRehearsalOptions['beforeDomainWrite'] = (
    context,
    preview,
  ) => {
    const ref = outputRef(`${context.scene.id}#${context.step.id}`);
    const cases = byTarget.get(ref);
    if (!cases) return;
    for (const rule of cases) {
      const { target, example } = rule;
      const patch: Partial<AcceptanceStep> = {};
      let prefix = steps.length;
      let through: string | null | undefined;
      if (example.basedOn !== undefined) {
        const basis = example.basedOn.map((key) => preceding(target, key));
        prefix = steps.findLastIndex((step) => basis.includes(step.ref)) + 1;
      }
      if (prefix < steps.length) {
        through = prefix ? planned.get(steps[prefix - 1]!.ref)!.ref : null;
        // Reconstruct the latest producer and strong version *at the cut*,
        // never the last producer of a type in the completed scenario.
        const carrier = context.target ?? context.parent;
        const root = carrier && roots.get(carrier.id);
        const producers = new Map<string, AcceptanceStep | DomainSeed>();
        const selected = new Set(lineage.seeds.keys());
        for (const seed of lineage.seeds.values())
          producers.set(lineage.emitted.get(seed.ref)!, seed);
        patch.ifMatchFrom = undefined;
        for (let i = 0; i < prefix; i++) {
          const item = steps[i]!;
          selected.add(item.ref);
          const id = lineage.emitted.get(item.ref);
          if (id) producers.set(id, item);
          if (root && versionRoots.get(item.ref) === root)
            patch.ifMatchFrom = item.ref;
        }
        for (const key of target.dependencies)
          if (!selected.has(outputRef(key)))
            return compilerFail(ref, `missing prefix dependency '${key}'`);
        const producer = (id: string) =>
          producers.get(id) ??
          compilerFail(ref, `unbound prefix instance '${id}'`);
        const dependencies = new Set<string>();
        if (carrier) dependencies.add(producer(carrier.id).ref);
        if (patch.ifMatchFrom) dependencies.add(patch.ifMatchFrom);
        const parameters: Record<string, string> = {};
        const route =
          routeOf(context) ??
          compilerFail(ref, 'Missing selected resource operation');
        for (const [, name] of route.path.matchAll(/\{([^{}]+)\}/g)) {
          let id = carrier?.id;
          while (
            id &&
            lineage.entityOf(producer(id).ref) !==
              route.parameterEntityRefs[name!]
          )
            id = parents.get(id);
          if (!id)
            return compilerFail(ref, `cannot bind path parameter '${name}'`);
          const from = producer(id);
          parameters[name!] = capture(from, '$.id');
          dependencies.add(from.ref);
        }
        if (context.uses)
          patch.factBindings = Object.fromEntries(
            Object.entries(context.uses).map(([key, instance]) => {
              const from = producer(instance.id).ref;
              dependencies.add(from);
              return [key, from];
            }),
          );
        patch.parameters = parameters;
        patch.dependencies = [...dependencies];
      }
      const result = preview(example.inputs, through);
      results.push({ ref, rule, prefix, patch, result });
    }
  };
  return {
    results,
    beforeDomainWrite: rules.some(({ target }) => 'entityRef' in target.step)
      ? beforeDomainWrite
      : undefined,
    checkpoint(
      runtime: FulfillmentRuntime,
      source?: AcceptanceStep,
      rootId?: string,
    ) {
      snapshots?.set(source?.ref, runtime.fork());
      if (source && rootId) versionRoots.set(source.ref, rootId);
    },
    probe(
      ref: string,
      context: BusinessStoryStepContext,
      command: DispatchCommand,
      runtime: FulfillmentRuntime,
      delivery: DeliverySource,
      route: AcceptanceStep['route'],
    ) {
      const cases = byTarget.get(ref);
      if (!cases) return;
      for (const rule of cases) {
        const { example } = rule;
        let base = runtime;
        let prefix = steps.length;
        let { basedOn, parentInstanceIds } = command;
        const patch: Partial<AcceptanceStep> = {};
        if (example.basedOn !== undefined) {
          const refs = example.basedOn.map((key) =>
            preceding(rule.target, key),
          );
          basedOn = refs.map((key) => lineage.emitted.get(key)!);
          const bindings = [
            ...Object.values(context.uses ?? {}),
            ...Object.values(context.pathParameters ?? {}).map(
              ({ instance }) => instance,
            ),
          ];
          const dependencies = [
            ...new Set([
              ...refs,
              ...bindings.map(({ id }) => byInstance.get(id)!.ref),
            ]),
          ];
          parentInstanceIds = [
            ...new Set([...basedOn, ...bindings.map(({ id }) => id)]),
          ];
          prefix =
            steps.findLastIndex((step) => dependencies.includes(step.ref)) + 1;
          base = snapshots!.get(steps[prefix - 1]?.ref)!;
          const parameters: Record<string, string> = {};
          const upstream = lineage.ancestors(dependencies);
          for (const [, name] of route.path.matchAll(/\{([^{}]+)\}/g)) {
            const explicit = context.pathParameters?.[name!];
            const ids = new Set(
              upstream.flatMap((key) =>
                lineage.entityOf(key) === route.parameterEntityRefs[name!]
                  ? [lineage.emitted.get(key)!]
                  : [],
              ),
            );
            const id =
              explicit?.instance.id ??
              (ids.size === 1 && ids.values().next().value);
            if (!id)
              return compilerFail(ref, `cannot bind path parameter '${name}'`);
            parameters[name!] = capture(
              byInstance.get(id)!,
              explicit?.jsonpath ?? '$.id',
            );
          }
          Object.assign(patch, { basedOn: refs, dependencies, parameters });
        }
        const trial = base.fork();
        if (base !== runtime) trial.advanceClock(command.asOf!);
        // The fork shares the session ID generator. Never advance it for a trial.
        let injectedInstanceId = storyStepInstanceId(`${ref}/reject`, {});
        while (trial.get(injectedInstanceId)) injectedInstanceId += '-next';
        const result = trial.dispatch(
          {
            ...command,
            basedOn,
            parentInstanceIds,
            injectedInstanceId,
            callerInputs: { ...command.callerInputs, ...example.inputs },
          },
          delivery,
        );
        results.push({ ref, rule, prefix, patch, result });
      }
    },
  };
}
