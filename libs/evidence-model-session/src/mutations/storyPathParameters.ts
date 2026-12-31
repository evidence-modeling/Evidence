import { current, isDraft } from 'immer';
import type { DomainModelDocument, StoryStepAST } from '@evidence/schema';
import {
  type RouteAddress,
  indexStoryRoutes,
  selectStepRoute,
} from '@evidence/fulfillment';
import { selectStoryPlans } from '@evidence/model-core';

type Captures = NonNullable<StoryStepAST['pathParameters']>;

/** Map actual URI parameters only. An entrance can also describe a different canonical itemPath. */
function pathParametersOf(route: RouteAddress) {
  return Object.entries(route.parameterEntityRefs).filter(([name]) =>
    route.path.includes(`{${name}}`),
  );
}

function parameterChanges(before: RouteAddress, after: RouteAddress) {
  const namesByEntity = new Map(
    pathParametersOf(after).map(([name, ref]) => [ref, name]),
  );
  return new Map(
    pathParametersOf(before).map(([name, ref]) => [
      name,
      namesByEntity.get(ref) ?? name,
    ]),
  );
}

export function migrateStoryPathParameters(
  draft: DomainModelDocument,
  before: RouteAddress[],
  after: RouteAddress[],
) {
  const byId = new Map(after.map((route) => [route.id, route]));
  const domainDetails = new Map(
    before
      .filter((route) => route.id === `route.read.${route.entityRef}`)
      .map((route) => [route.entityRef, route]),
  );
  const changes = new Map(
    before.map((route) => [
      route.id,
      parameterChanges(route, byId.get(route.id)!),
    ]),
  );
  const { commands } = indexStoryRoutes(draft, before);
  function migrate(
    source: { pathParameters?: Captures },
    routes: readonly RouteAddress[],
  ) {
    if (!source.pathParameters || !routes.length) return;
    const entries = Object.entries(source.pathParameters);
    const moves = new Map<string, string>();
    for (const [name] of entries) {
      const names = new Set(
        routes
          .map(({ id }) => changes.get(id)?.get(name))
          .filter((key) => key !== undefined),
      );
      const [next] = names;
      if (names.size === 1 && next !== undefined && next !== name)
        moves.set(name, next);
    }
    // Withhold only moves that would overwrite a capture. A blocked move can in turn
    // occupy another destination; swaps and independent moves are still safe.
    while (moves.size) {
      const occupied = new Set<string>();
      const conflicts = new Set<string>();
      for (const [name] of entries) {
        const target = moves.get(name) ?? name;
        if (occupied.has(target)) conflicts.add(target);
        occupied.add(target);
      }
      if (!conflicts.size) {
        source.pathParameters = Object.fromEntries(
          entries.map(([name, capture]) => [moves.get(name) ?? name, capture]),
        );
        return;
      }
      for (const [name, target] of moves) {
        if (conflicts.has(target)) moves.delete(name);
      }
    }
  }
  // Resolve captures before editing. Different calls to one source can use
  // different routes, so migrate only names agreed by every occurrence.
  const model = isDraft(draft) ? current(draft) : draft;
  const routes = new Map<string, Set<RouteAddress>>();
  for (const plan of selectStoryPlans(model)) {
    const preceding = new Map<string, string>();
    if (!plan.rows.some((row) => row.pathParameters)) continue;
    const fixtures = plan.graph?.fixtures ?? plan.program().fixtures;
    for (const fixture of fixtures)
      preceding.set(fixture.ref, fixture.workObjectRef);
    for (const row of plan.rows) {
      if (row.pathParameters) {
        const candidates = commands.get(row.entityRef) ?? [];
        const matches = selectStepRoute(row, candidates, preceding);
        const key = `${row.storyId}#${row.stepId}`;
        let selected = routes.get(key);
        if (!selected) routes.set(key, (selected = new Set()));
        for (const route of matches.length ? matches : candidates)
          selected.add(route);
      }
      preceding.set(row.ref, row.entityRef);
    }
  }
  for (const story of draft.stories) {
    for (const fixture of story.fixtures ?? []) {
      const route = domainDetails.get(fixture.workObjectRef);
      if (route) migrate(fixture, [route]);
    }
    for (const scene of story.scenes)
      for (const step of scene.steps) {
        if (!('pathParameters' in step) || !step.pathParameters) continue;
        const selected = routes.get(`${story.id}#${step.id}`);
        migrate(
          step,
          selected ? [...selected] : (commands.get(step.objectRef) ?? []),
        );
      }
  }
}
