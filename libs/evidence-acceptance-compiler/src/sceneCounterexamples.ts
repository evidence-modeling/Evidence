import type {
  DeliverySource,
  DispatchCommand,
  DispatchResult,
  FulfillmentRuntime,
} from '@evidence/fulfillment';
import {
  storyStepInstanceId,
  type BusinessStoryStepContext,
} from '@evidence/model-core';
import { canonicalStepRef } from '@evidence/schema';
import { compilerFail } from './storyCompilationDiagnostics.js';
import type { RuleCase } from './ruleCounterexample.js';
import type { StoryLineage } from './storyCompilationLineage.js';
import type { CaptureStoryValue } from './storyCompilationPaths.js';
import type { AcceptanceStep, DomainSeed } from './types.js';

/** A template with required inputs cannot be replayed alone. Probe its bound
 * occurrence before dispatch, including the domain facts of preceding scenes. */
export function sceneCounterexamples(
  rules: readonly RuleCase[],
  steps: AcceptanceStep[],
  lineage: StoryLineage,
  byInstance: ReadonlyMap<string, AcceptanceStep | DomainSeed>,
  capture: CaptureStoryValue,
) {
  const byTarget = Map.groupBy(
    rules,
    ({ example, targetRef }) => `${example.storyId}/${targetRef}`,
  );
  // Only a changed basis can select a prefix earlier than the current command.
  const snapshots = rules.some(({ example }) => example.basedOn !== undefined)
    ? new Map<string | undefined, FulfillmentRuntime>()
    : undefined;
  const results: {
    ref: string;
    rule: RuleCase;
    prefix: number;
    patch: Partial<AcceptanceStep>;
    result: DispatchResult;
  }[] = [];
  return {
    results,
    checkpoint(runtime: FulfillmentRuntime, source?: AcceptanceStep) {
      snapshots?.set(source?.ref, runtime.fork());
    },
    probe(
      ref: string,
      storyId: string,
      context: BusinessStoryStepContext,
      command: DispatchCommand,
      runtime: FulfillmentRuntime,
      delivery: DeliverySource,
      route: AcceptanceStep['route'],
    ) {
      // A caller owns exactly one occurrence; a bound template owns the local
      // step in every call. Probe both if the author specified both targets.
      const occurrence = byTarget.get(ref);
      const template = byTarget.get(`${storyId}/${storyId}#${context.step.id}`);
      const cases =
        occurrence && template
          ? [...occurrence, ...template]
          : (occurrence ?? template);
      if (!cases) return;
      const local = (key: string) => {
        const name = key.startsWith(`${storyId}#`)
          ? key.slice(storyId.length + 1)
          : key;
        const input =
          name.startsWith('input.') && context.inputs[name.slice(6)];
        const source = input
          ? byInstance.get(input.id)?.ref
          : name.includes('#') && ref.includes('/')
            ? `${ref.slice(0, ref.indexOf('/'))}/${name}`
            : canonicalStepRef(ref.slice(0, ref.lastIndexOf('#')), name);
        if (!source || !lineage.emitted.has(source))
          return compilerFail(ref, `unknown preceding dependency '${key}'`);
        return source;
      };
      for (const rule of cases) {
        const { example } = rule;
        let base = runtime;
        let prefix = steps.length;
        let { basedOn, parentInstanceIds } = command;
        const patch: Partial<AcceptanceStep> = {};
        if (example.basedOn !== undefined) {
          const refs = example.basedOn.map(local);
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
