import type {
  BoundStoryFlow,
  BoundStoryStep,
  DeliveryRoute,
} from '@evidence/api/delivery';
import { nearestSourceFact } from '@evidence/model-core';
import { compilerFail } from './storyCompilationDiagnostics.js';
import type { DomainSeed } from './types.js';

export interface CausalFact {
  instanceId: string;
  entityRef: string;
  parentRefs: readonly string[];
  values: Record<string, unknown>;
  order: number;
}

export interface CausalInputs {
  facts: readonly CausalFact[];
  sourceOf(entityRef: string): CausalFact | null | undefined;
}

export interface StoryCase {
  ref: string;
  source: Pick<
    BoundStoryStep['source'],
    | 'values'
    | 'pathParameters'
    | 'expect'
    | 'actorRef'
    | 'instanceLabel'
    | 'storyId'
    | 'id'
    | 'origin'
    | 'prerequisiteAlias'
    | 'callStack'
  > & { asOf: string };
  status: number;
  route: DeliveryRoute;
  dependencies: string[];
}

export const acceptanceDependenciesOf = (
  source: BoundStoryStep['source'] | BoundStoryFlow['fixtures'][number],
): string[] => [
  ...new Set([
    ...('basedOn' in source ? source.basedOn : source.dependsOn),
    ...Object.values(source.pathParameters ?? {}).map(({ stepRef }) => stepRef),
  ]),
];

export function indexStoryCases(
  steps: readonly BoundStoryStep[],
): ReadonlyMap<string, StoryCase> {
  const cases = new Map<string, StoryCase>();
  for (const { source, ref, route, bindingError, expectedStatus } of steps) {
    if (!route) return compilerFail(ref, bindingError!);
    if (!source.asOf)
      return compilerFail(
        ref,
        'business clock (asOf) is required',
        'missing_as_of',
      );
    if (cases.has(ref)) return compilerFail(ref, 'duplicate story occurrence');
    cases.set(ref, {
      ref,
      route,
      source: { ...source, asOf: source.asOf },
      dependencies: acceptanceDependenciesOf(source),
      status: expectedStatus,
    });
  }
  return cases;
}

export interface StoryLineage {
  readonly cases: ReadonlyMap<string, StoryCase>;
  readonly seeds: Map<string, DomainSeed>;
  readonly facts: Map<string, CausalFact>;
  readonly emitted: Map<string, string>;
  ancestors(dependencies: readonly string[]): string[];
  entityOf(ref: string): string | undefined;
  causalFacts(
    route: DeliveryRoute,
    values: StoryCase['source']['values'],
    parentInstanceIds: readonly string[],
  ): CausalInputs;
}

export function createStoryLineage(
  cases: ReadonlyMap<string, StoryCase>,
): StoryLineage {
  const seeds = new Map<string, DomainSeed>();
  const facts = new Map<string, CausalFact>();
  const emitted = new Map<string, string>();
  const ancestors = (dependencies: readonly string[]): string[] => {
    const found = new Set<string>();
    const walk = (ref: string): void => {
      if (found.has(ref)) return;
      found.add(ref);
      const source = cases.get(ref)?.dependencies ?? seeds.get(ref)?.dependsOn;
      if (!source)
        return compilerFail(
          ref,
          'missing causal dependency',
          'missing_causal_dependency',
        );
      source.forEach(walk);
    };
    dependencies.forEach(walk);
    return [...found];
  };
  const entityOf = (ref: string) =>
    cases.get(ref)?.route.entityRef ?? seeds.get(ref)?.entityRef;
  function causalFacts(
    route: DeliveryRoute,
    values: StoryCase['source']['values'],
    parentInstanceIds: readonly string[],
  ) {
    const subjectIds = (route.subjectInputs ?? []).flatMap(({ name }) => {
      const value = values[name];
      return (Array.isArray(value) ? value : [value]).filter(
        (id): id is string => typeof id === 'string',
      );
    });
    // Like runtime lineage: visit all direct parents before their parents, in
    // the dispatch order. Use emitted instance IDs so aliases do not repeat facts.
    const roots = [...parentInstanceIds, ...subjectIds];
    const causalIds = new Set(roots);
    const causalFacts: CausalFact[] = [];
    for (const id of causalIds) {
      const fact = facts.get(id);
      if (!fact) continue;
      causalFacts.push(fact);
      for (const parent of fact.parentRefs) causalIds.add(parent);
    }
    return {
      facts: causalFacts,
      sourceOf: (entityRef: string) =>
        nearestSourceFact(
          entityRef,
          roots,
          (id) => facts.get(id),
          (fact) => fact.parentRefs,
        ),
    };
  }
  return { cases, seeds, facts, emitted, ancestors, entityOf, causalFacts };
}
