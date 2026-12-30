import type { HypermediaGraph } from '@evidence/api/delivery';
import { readResponsePath } from '@evidence/fulfillment';
import { expandPath } from './pathValues.js';

import {
  AcceptanceCompileError,
  compilerFail,
  type DiagnoseStoryStep,
} from './storyCompilationDiagnostics.js';
import type { StoryCase, StoryLineage } from './storyCompilationLineage.js';
import { hasRepresentation } from './storyCompilationValues.js';
import type { AcceptanceStep, DomainSeed } from './types.js';

export type CaptureStoryValue = (
  source: AcceptanceStep | DomainSeed,
  path: string,
) => string;

export function captureStoryValues(
  steps: readonly AcceptanceStep[],
): CaptureStoryValue {
  return (source, path) => {
    const match = Object.entries(source.captures).find(
      ([, value]) => value === path,
    );
    if (match) return match[0];
    const prefix =
      'route' in source
        ? `capture_${steps.indexOf(source) + 1}`
        : `seed_${source.ref}`;
    const variable = `${prefix}_${Object.keys(source.captures).length}`;
    source.captures[variable] = path;
    return variable;
  };
}

export function locationParameters(
  route: AcceptanceStep['route'],
  producer: AcceptanceStep,
  capture: CaptureStoryValue,
) {
  const parameters: Record<string, string> = {};
  for (const [, name] of route.path.matchAll(/\{([^{}]+)\}/g)) {
    const owner = route.parameterEntityRefs[name!];
    if (owner === route.entityRef)
      parameters[name!] = capture(producer, '$.id');
    else if (
      owner &&
      owner === producer.route.parameterEntityRefs[name!] &&
      producer.parameters[name!]
    )
      parameters[name!] = producer.parameters[name!]!;
  }
  return parameters;
}

export function bindStoryPath(
  step: AcceptanceStep,
  { ref, route, source: test, dependencies }: StoryCase,
  upstreamRefs: readonly string[],
  upstream: readonly StoryCase[],
  {
    cases,
    seeds,
    entityOf,
  }: Pick<StoryLineage, 'cases' | 'seeds' | 'entityOf'>,
  steps: ReadonlyMap<string, AcceptanceStep>,
  available: ReadonlyMap<string, HypermediaGraph>,
  capture: CaptureStoryValue,
  diagnose: DiagnoseStoryStep,
) {
  const names = [...route.path.matchAll(/\{([^{}]+)\}/g)].map(
    (match) => match[1]!,
  );
  const sources = new Map<string, string>();
  for (const name of names) {
    let source = test.pathParameters?.[name];
    if (source === undefined) {
      const entityRef = route.parameterEntityRefs[name];
      const candidates = upstreamRefs.filter(
        (ref) => entityOf(ref) === entityRef,
      );
      if (candidates.length !== 1) continue;
      const [candidate] = candidates;
      if (
        !(
          seeds.get(candidate!)?.values.id !== undefined ||
          cases
            .get(candidate!)
            ?.route.outputFields.some(({ name }) => name === 'id')
        )
      )
        continue;
      source = { stepRef: candidate!, jsonpath: '$.id' };
    }
    const seed = seeds.get(source.stepRef);
    if (seed) {
      try {
        expandPath(
          `{${name}}`,
          new Map([[name, readResponsePath(seed.values, source.jsonpath)]]),
        );
      } catch (error) {
        compilerFail(
          ref,
          `invalid domain seed capture '${source.stepRef}${source.jsonpath}': ${String(error)}`,
          'missing_causal_dependency',
          name,
        );
      }
    }
    const producer = steps.get(source.stepRef) ?? seed;
    if (producer === undefined)
      compilerFail(
        ref,
        `capture source '${source.stepRef}' is not a domain seed or an earlier step`,
        'missing_causal_dependency',
        name,
      );
    step.parameters[name] = capture(producer!, source.jsonpath);
    sources.set(name, source.stepRef);
  }
  if (route.method === 'GET' && route.path === route.itemPath) {
    const itemParameter = names.find(
      (name) => route.parameterEntityRefs[name] === route.entityRef,
    );
    const capturedFrom = itemParameter && sources.get(itemParameter);
    const producers = upstream
      .map(({ ref }) => steps.get(ref))
      .filter(
        (candidate): candidate is AcceptanceStep =>
          candidate?.requiresLocation === true &&
          candidate.route.entityRef === route.entityRef,
      );
    const direct = producers.filter(({ ref }) => dependencies.includes(ref));
    const [source] = capturedFrom
      ? producers.filter(({ ref }) => ref === capturedFrom)
      : direct.length === 1
        ? direct
        : producers.length === 1
          ? producers
          : [];
    if (source)
      step.navigation = { kind: 'follow-location', fromStepRef: source.ref };
  }
  if (step.navigation.kind === 'entry' && route.method === 'GET') {
    for (const source of upstream) {
      if (!hasRepresentation(source.status)) continue;
      if (
        names.some(
          (name) =>
            route.parameterEntityRefs[name] === source.route.entityRef &&
            sources.has(name) &&
            sources.get(name) !== source.ref,
        )
      )
        continue;
      const links = available.get(source.ref)?.links ?? [];
      const link = links.find(
        ({ rel, targetRouteId }) =>
          rel !== 'self' && targetRouteId === route.id,
      );
      if (
        !link ||
        links.filter(({ rel, name }) => rel === link.rel && name === link.name)
          .length !== 1
      )
        continue;
      step.navigation = {
        kind: 'follow-hal',
        fromStepRef: source.ref,
        rel: link.rel,
        ...(link.name === undefined ? {} : { name: link.name }),
      };
      break;
    }
  }
  if (step.navigation.kind === 'entry') {
    const unbound = names.find((name) => !sources.has(name));
    if (unbound)
      throw new AcceptanceCompileError(
        ref,
        `path parameter '${unbound}' needs an explicit stepRef/jsonpath source`,
        'missing_causal_dependency',
        unbound,
        undefined,
        undefined,
        diagnose(ref, route, { unboundPathParameter: unbound }),
      );
  }
}
