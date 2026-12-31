import type { BoundStoryFlow, DeliveryRoute } from '@evidence/api/delivery';
import { storyStepInstanceId } from '@evidence/model-core';
import {
  readResponsePath,
  type FulfillmentRuntime,
} from '@evidence/fulfillment';
import { domainSeedResourceId, expandPath } from './pathValues.js';
import { bindCompiledExample } from './compiledExamples.js';
import type { CaptureStoryValue } from './storyCompilationPaths.js';
import { compilerFail } from './storyCompilationDiagnostics.js';
import {
  acceptanceDependenciesOf,
  type StoryLineage,
} from './storyCompilationLineage.js';
import { fieldPath, requireHttpValues } from './storyCompilationValues.js';
import type { AcceptanceStep, CompiledExample, DomainSeed } from './types.js';

type FixtureOrigins = ReadonlyMap<
  string,
  NonNullable<AcceptanceStep['provenance']>
>;

export function compileStorySeeds(
  story: Pick<BoundStoryFlow, 'fixtures' | 'composed' | 'storyId'>,
  runtime: Pick<FulfillmentRuntime, 'seedDomainFact'>,
  seedRoutes: ReadonlyMap<string, DeliveryRoute>,
  {
    ancestors,
    cases,
    emitted,
    entityOf,
    facts,
    seeds,
  }: Pick<
    StoryLineage,
    'ancestors' | 'cases' | 'emitted' | 'entityOf' | 'facts' | 'seeds'
  >,
): FixtureOrigins {
  const fixtureOrigins = new Map<
    string,
    NonNullable<AcceptanceStep['provenance']>
  >();
  for (const source of story.fixtures) {
    const { ref, workObjectRef: entityRef } = source;
    if (seeds.has(ref) || cases.has(ref))
      return compilerFail(ref, 'duplicate seed or story occurrence');
    const route = seedRoutes.get(entityRef);
    const values =
      source.values.id === undefined &&
      route?.serviceIds.some((field) => field.name === 'id')
        ? { ...source.values, id: storyStepInstanceId(ref, source.values) }
        : source.values;
    const bindings = Object.entries(source.pathParameters ?? {});
    const dependsOn = acceptanceDependenciesOf(source);
    try {
      const upstream = ancestors(dependsOn);
      const parameters = new Map<string, unknown>();
      for (const [name, binding] of bindings) {
        if (!route?.path.includes(`{${name}}`))
          throw new Error(`unknown path parameter '${name}'`);
        const seed = seeds.get(binding.stepRef);
        if (!seed || seed.entityRef !== route.parameterEntityRefs[name])
          throw new Error(
            `path parameter '${name}' needs a seed of the addressed resource`,
          );
        parameters.set(name, readResponsePath(seed.values, binding.jsonpath));
      }
      for (const [, name] of route?.path.matchAll(/\{([^{}]+)\}/g) ?? []) {
        if (parameters.has(name!)) continue;
        const owner = route?.parameterEntityRefs[name!];
        const matching = upstream.filter((prior) => entityOf(prior) === owner);
        if (owner === entityRef)
          parameters.set(name!, domainSeedResourceId(ref, values));
        else if (matching.length === 1) {
          const parent = seeds.get(matching[0]!)!;
          parameters.set(
            name!,
            domainSeedResourceId(parent.ref, parent.values),
          );
        }
      }
      const path = route ? expandPath(route.path, parameters) : null;
      const instanceId = domainSeedResourceId(ref, values);
      const parentRefs = dependsOn.map(
        (dependency) => emitted.get(dependency)!,
      );
      // A generated wire identity is metadata, not a modeled business attribute.
      runtime.seedDomainFact({
        instanceId,
        entityRef,
        parentRefs,
        values: source.values,
      });
      emitted.set(ref, instanceId);
      facts.set(instanceId, {
        instanceId,
        entityRef,
        parentRefs,
        values,
        order: facts.size,
      });
      seeds.set(ref, { ref, entityRef, path, dependsOn, values, captures: {} });
      fixtureOrigins.set(ref, {
        kind: 'fixture',
        storyId: source.storyId,
        stepRef: source.id,
        sourceKind: source.origin,
        rootStoryId: story.composed ? story.storyId : undefined,
        prerequisiteAlias: source.prerequisiteAlias,
        callStack: source.callStack,
        purpose: 'preflight',
      });
    } catch (error) {
      compilerFail(ref, error instanceof Error ? error.message : String(error));
    }
  }
  return fixtureOrigins;
}

export function compileFixtureReads(
  seeds: readonly DomainSeed[],
  fixtureOrigins: FixtureOrigins,
  { ancestors, cases }: Pick<StoryLineage, 'ancestors' | 'cases'>,
  readRoutes: ReadonlyMap<string, DeliveryRoute>,
  responseSchemaOf: (entityKey: string) => string | undefined,
  examples: Map<string, CompiledExample>,
  appendRead: (step: AcceptanceStep) => void,
  capture: CaptureStoryValue,
) {
  for (const seed of seeds) {
    const route = readRoutes.get(seed.entityRef);
    if (!route || !seed.path) continue;
    const consumer =
      [...cases.values()].find(({ dependencies }) =>
        ancestors(dependencies).includes(seed.ref),
      ) ?? cases.values().next().value;
    if (!consumer) continue;
    requireHttpValues(seed.ref, seed.values, route.outputFields, 'response');
    const role = consumer.source.actorRef;
    const step: AcceptanceStep = {
      stepKind: 'domain_read',
      ref: seed.ref,
      provenance: fixtureOrigins.get(seed.ref)!,
      route,
      contextRef: route.contextRef,
      navigation: { kind: 'entry', path: seed.path },
      dependencies: seed.dependsOn,
      asOf: consumer.source.asOf,
      status: 200,
      actingRoleRef: route.allowedPartyRoleRefs.includes(role)
        ? role
        : (route.allowedPartyRoleRefs[0] ?? role),
      ...(route.requiresAuth === false && { omitAuth: true }),
      requiredLinkRels: [],
      responseSchemaRef: responseSchemaOf(route.entityKey),
      inputs: {},
      parameters: {},
      captures: {},
      assertions: Object.fromEntries(
        Object.entries(seed.values).map(([key, value]) => [
          fieldPath(key),
          value,
        ]),
      ),
    };
    bindCompiledExample(examples, step, seed.values);
    appendRead(step);
    if (seed.values.id !== undefined) capture(step, '$.id');
  }
}
