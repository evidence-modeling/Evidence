import type {
  DeliveryOccurrenceIndex,
  DeliveryStoryCall,
} from '@evidence/acceptance-compiler';
import type { DeliveryReviewRoute } from '@evidence/desktop-contracts/delivery';
import type { StoryStepLocation } from '@evidence/model-core';
import {
  canonicalStepRef,
  findAttribute,
  type DomainModelDocument,
} from '@evidence/schema';
import type {
  FlowReviewNode,
  FlowReviewTree,
} from '../../model/buildFlowReviewTree';
import type {
  ContractBrowseMode,
  DeliveryOpenTarget,
} from '../../model/contractBrowser';
import {
  contractFieldGroups,
  isModeledContractField,
} from '../../model/conceptNavigation';
import type { StoryGapBrowserSelection } from './useStoryGapBrowser';

type CallLocation = Pick<StoryStepLocation, 'flowId' | 'stepKey'> &
  Partial<Omit<StoryStepLocation, 'flowId' | 'stepKey'>>;

export interface StoryGapContractTarget {
  route?: DeliveryReviewRoute;
  node?: FlowReviewNode;
  routeCalls: readonly DeliveryStoryCall[];
  call?: DeliveryStoryCall;
  sourceLocation?: CallLocation;
  lookupLocation?: CallLocation;
  routeEntity?: DomainModelDocument['entities'][number];
  hasAttribute: (name: string) => boolean;
  conceptUnavailable: boolean;
  selectedCallMissing: boolean;
}

export function resolveStoryGapContractTarget({
  document,
  mode,
  selection,
  target,
  exampleLabel,
  occurrences,
  tree,
  stale,
}: {
  document?: DomainModelDocument;
  mode: ContractBrowseMode;
  selection: Pick<
    StoryGapBrowserSelection,
    'current' | 'requestedRow' | 'requestedRead' | 'concept'
  >;
  target?: DeliveryOpenTarget;
  exampleLabel?: string;
  occurrences: DeliveryOccurrenceIndex;
  tree: FlowReviewTree;
  stale: boolean;
}): StoryGapContractTarget {
  const { current, requestedRow, requestedRead, concept } = selection;
  const selected = target;
  const route = current?.route;
  const routeMode = mode === 'routes';
  const node = route && tree.byRouteId.get(route.id);
  const routeCalls = route
    ? (occurrences.callsByRoute.get(route.id) ?? [])
    : [];
  const chosenCalls =
    routeMode && selected?.routeId === route?.id
      ? routeCalls.filter(
          ({ flow, step }) =>
            flow.storyId === selected?.storyId &&
            step.ref === selected?.stepRef,
        )
      : [];
  const chosenCall =
    chosenCalls.length === 1 &&
    (selected?.sequence === undefined ||
      selected.sequence === chosenCalls[0]?.step.sequence)
      ? chosenCalls[0]
      : undefined;
  const storyId = selected?.storyId;
  const domainCall =
    routeMode &&
    storyId &&
    selected.stepRef &&
    route &&
    document?.domainStories
      ?.find(({ id }) => id === storyId)
      ?.steps.some(
        (step, index) =>
          canonicalStepRef(storyId, step.id) === selected.stepRef &&
          `route.${step.operation}.${step.entityRef}` === route.id &&
          (selected.sequence === undefined || index + 1 === selected.sequence),
      );
  const selectedCallMissing =
    routeMode &&
    requestedRow === current &&
    !!selected?.stepRef &&
    !requestedRead &&
    !domainCall &&
    !chosenCall;
  const call = current?.call ?? chosenCall;
  const selectedExample = route?.examples.find(
    ({ label }) => label === exampleLabel,
  );
  const exampleCalls =
    selectedExample &&
    routeCalls.filter(
      ({ flow, step }) =>
        flow.storyId === selectedExample.flowId &&
        step.ref === selectedExample.occurrenceId,
    );
  const sourceLocation = call
    ? call.location
    : current?.target.storyId && current.target.stepRef
      ? { flowId: current.target.storyId, stepKey: current.target.stepRef }
      : (domainCall || requestedRead) && selected?.storyId && selected.stepRef
        ? { flowId: selected.storyId, stepKey: selected.stepRef }
        : undefined;
  const lookupLocation =
    sourceLocation ??
    (exampleCalls && exampleCalls.length === 1
      ? exampleCalls[0]?.location
      : undefined);
  const routeEntity =
    route && document?.entities.find(({ id }) => id === route.entityRef);
  const hasAttribute = (name: string) =>
    Boolean(findAttribute(routeEntity, name));
  const conceptUnavailable =
    !!concept &&
    !stale &&
    (!node ||
      !routeEntity ||
      route?.entityRef !== concept.entityId ||
      selectedCallMissing ||
      (concept.attribute !== undefined &&
        (!hasAttribute(concept.attribute) ||
          !isModeledContractField(node.route, concept.attribute) ||
          !contractFieldGroups(node.route).some(({ fields }) =>
            fields.some(({ name }) => name === concept.attribute),
          ))));
  return {
    route,
    node,
    routeCalls,
    call,
    sourceLocation,
    lookupLocation,
    routeEntity,
    hasAttribute,
    conceptUnavailable,
    selectedCallMissing,
  };
}
