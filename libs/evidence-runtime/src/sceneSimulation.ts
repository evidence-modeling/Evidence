import type { StoryRehearsalOptions } from '@evidence/fulfillment';
import type { StoryExecutionPlan } from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import { buildDelivery, storyReplayPolicy } from '@evidence/api';
import { simulationReadPolicy } from '@evidence/delivery-pipeline';
import {
  readWorkspaceConfig,
  resolveWorkspaceConfig,
} from '@evidence/model-io';

export function simulationOptions(
  root: string | undefined,
  model: DomainModelDocument,
  plan: StoryExecutionPlan,
): StoryRehearsalOptions {
  const policy = storyReplayPolicy(() => {
    const { delivery } = resolveWorkspaceConfig(
      root ? readWorkspaceConfig(root) : {},
    );
    return buildDelivery(model, delivery, () => false);
  });
  return {
    storyId: plan.storyId,
    authorizeEntitlement: root ? simulationReadPolicy(root) : undefined,
    ...policy(plan),
  };
}
