import type { DomainModelDocument } from '@evidence/schema';
import { deliverySources } from '../../model/deliveryStories';
import type {
  ContractBrowseMode,
  ContractBrowseView,
  DeliveryOpenTarget,
} from '../../model/contractBrowser';

export function resolveDeliveryEntryStep(
  model: DomainModelDocument | undefined,
  storyId: string,
  stepRef: string,
  routeId?: string,
): { target: DeliveryOpenTarget; mode: ContractBrowseMode } | undefined {
  if (model && !deliverySources(model)?.byId.has(storyId)) return;
  return {
    target: { storyId, stepRef, routeId },
    mode: 'stories',
  };
}

export function resolveDeliveryContractTarget(
  model: DomainModelDocument | undefined,
  target: DeliveryOpenTarget,
): { mode: ContractBrowseMode; view: ContractBrowseView } | undefined {
  const { routeId, storyId, stepRef, caseId, concept } = target;
  if (routeId === undefined && !storyId && !stepRef && !caseId && !concept)
    return;
  const mode = caseId
    ? 'negative'
    : stepRef ||
        (storyId && (!routeId || deliverySources(model)?.byId.has(storyId)))
      ? 'stories'
      : 'routes';
  return {
    mode,
    view: {
      storyId: mode === 'routes' && concept ? undefined : storyId,
      selection: target,
      requested: true,
      focus: Boolean(routeId || stepRef || caseId || concept),
    },
  };
}
