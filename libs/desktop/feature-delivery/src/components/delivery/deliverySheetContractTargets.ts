import { canonicalStepRef, type DomainModelDocument } from '@evidence/schema';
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
  const domainStory = model?.domainStories?.find(({ id }) => id === storyId);
  if (
    model &&
    !domainStory &&
    !model.stories.some(({ id }) => id === storyId) &&
    !model.journeys.some(({ id }) => id === storyId) &&
    !model.readStories.some(({ id }) => id === storyId)
  )
    return;
  const domainStep = domainStory?.steps.find(
    ({ id }) => canonicalStepRef(storyId, id) === stepRef,
  );
  return {
    target: {
      storyId,
      stepRef,
      routeId:
        routeId ??
        (domainStep && `route.${domainStep.operation}.${domainStep.entityRef}`),
    },
    mode: domainStory ? 'routes' : 'stories',
  };
}

export function resolveDeliveryContractTarget(
  model: DomainModelDocument | undefined,
  target: DeliveryOpenTarget,
): { mode: ContractBrowseMode; view: ContractBrowseView } | undefined {
  const { routeId, storyId, stepRef, caseId, concept } = target;
  if (routeId === undefined && !storyId && !stepRef && !caseId && !concept)
    return;
  const readStoryTarget = model?.readStories.some(({ id }) => id === storyId);
  const standaloneStory =
    readStoryTarget || model?.domainStories?.some(({ id }) => id === storyId);
  const mode = caseId
    ? 'negative'
    : readStoryTarget || (!standaloneStory && stepRef) || (storyId && !routeId)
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
