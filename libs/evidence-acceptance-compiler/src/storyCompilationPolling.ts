import type { DeliveryRoute, HypermediaGraph } from '@evidence/api/delivery';
import type { WorkspaceAcceptanceConfig } from '@evidence/delivery-contracts';
import { requirementsOf } from './hypermediaRequirements.js';
import type { CaptureStoryValue } from './storyCompilationPaths.js';
import { compilerFail } from './storyCompilationDiagnostics.js';
import type { StoryLineage } from './storyCompilationLineage.js';
import { hasRepresentation } from './storyCompilationValues.js';
import type {
  AcceptanceStep,
  AsyncPollResult,
  HypermediaRequirements,
} from './types.js';

export function compileStoryPolling(
  steps: readonly AcceptanceStep[],
  { ancestors, cases }: Pick<StoryLineage, 'ancestors' | 'cases'>,
  readRoutes: ReadonlyMap<string, DeliveryRoute>,
  navigationOf: (routeId: string) => HypermediaGraph,
  asyncPoll: WorkspaceAcceptanceConfig['asyncPoll'],
  pollRequirements: ReadonlyMap<string, HypermediaRequirements>,
  capture: CaptureStoryValue,
) {
  for (const [index, step] of steps.entries()) {
    if (step.status !== 202) continue;
    const read = readRoutes.get(step.route.entityRef);
    if (!read) continue; // A 202 alone does not publish a polling resource.
    const detailNavigation = navigationOf(read!.id);
    const results = detailNavigation.links
      .filter(({ rel }) => rel === 'ev:result')
      .flatMap(({ name, targetRouteId }): AsyncPollResult[] => {
        const confirmation = steps
          .slice(index + 1)
          .find(
            (candidate) =>
              hasRepresentation(candidate.status) &&
              candidate.route.purpose === 'confirm' &&
              readRoutes.get(candidate.route.entityRef)?.id === targetRouteId &&
              ancestors(cases.get(candidate.ref)!.dependencies).includes(
                step.ref,
              ),
          );
        if (!confirmation || name === undefined) return [];
        const detail = readRoutes.get(confirmation.route.entityRef)!;
        const reader =
          [step.actingRoleRef, confirmation.actingRoleRef].find((role) =>
            detail.allowedPartyRoleRefs.includes(role),
          ) ?? detail.allowedPartyRoleRefs[0];
        if (!reader && detail.requiresAuth !== false)
          return compilerFail(
            step.ref,
            `result '${name}' has no authorized party reader`,
          );
        const parameters = Object.fromEntries(
          Object.entries(detail.parameterEntityRefs)
            .filter(([, ref]) => ref === confirmation.route.entityRef)
            .map(([name]) => [name, capture(confirmation, '$.id')]),
        );
        return [
          {
            name,
            afterStepRef: confirmation.ref,
            parameters,
            readerRoleRef: reader ?? confirmation.actingRoleRef,
            ...(detail.requiresAuth === false && { omitAuth: true }),
          },
        ];
      });
    step.asyncPoll = {
      ...asyncPoll,
      ...(read!.requiresAuth === false && { omitAuth: true }),
      ...(pollRequirements.get(step.ref) ??
        requirementsOf({ links: [], affordances: [] })),
      results,
    };
  }
}
