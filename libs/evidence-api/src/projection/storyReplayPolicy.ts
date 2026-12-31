import type { EvidenceApiSnapshot as DeliveryBundle } from '../types.js';
import type { StoryExecutionPlan } from '@evidence/model-core';
import type { StoryRehearsalOptions } from '@evidence/fulfillment';

/** Resolve route grants at the first actual query, never for narrative or receipt-only prefixes. */
export function storyReplayPolicy(delivery: () => DeliveryBundle) {
  type Route = DeliveryBundle['routes'][number];
  let grants: Map<string, Route | null> | undefined;
  return (
    plan: StoryExecutionPlan,
  ): Pick<
    StoryRehearsalOptions,
    'canRead' | 'onPrepared' | 'useActorSlots'
  > => {
    if (plan.route === 'graph') return {};
    let templates: ReadonlyMap<string, string>;
    return {
      useActorSlots: true,
      onPrepared(_, ids) {
        templates = ids;
      },
      canRead({ scene, step }) {
        if (!grants) {
          const index = new Map<string, Route | null>();
          const record = (key: string, route: Route) => {
            const prior = index.get(key);
            index.set(
              key,
              prior === undefined || prior === route ? route : null,
            );
          };
          for (const route of delivery().routes) {
            if (route.method !== 'GET') continue;
            for (const use of route.operationUses ?? []) {
              if (use.origin !== 'explicit') continue;
              const key = `${use.storyId}#${use.stepId}`;
              record(key, route);
              if (use.businessStoryId && use.sceneId)
                record(`${use.businessStoryId}/${use.sceneId}/${key}`, route);
            }
          }
          grants = index;
        }
        const template = templates.get(scene.story.id) ?? scene.story.id;
        const key = `${template}#${step.id}`;
        const route = grants.get(
          plan.source.type === 'business_story'
            ? `${plan.storyId}/${scene.id}/${key}`
            : key,
        );
        const roles = route?.allowedPartyRoleRefs;
        return !!roles && (!roles.length || roles.includes(step.actorRef));
      },
    };
  };
}
