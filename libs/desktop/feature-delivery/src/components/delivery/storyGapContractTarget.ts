import type { DeliveryStoryCall } from '@evidence/acceptance-compiler';
import type { DeliveryReviewRoute } from '@evidence/desktop-contracts/delivery';
import type { StoryStepLocation } from '@evidence/model-core';
import { findAttribute, type DomainModelDocument } from '@evidence/schema';
import type {
  FlowReviewNode,
  FlowReviewTree,
} from '../../model/buildFlowReviewTree';
import type {
  ContractRow,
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
  routeCalls: readonly ContractRow[];
  instance?: ContractRow;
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
  tree,
  stale,
}: {
  document?: DomainModelDocument;
  mode: ContractBrowseMode;
  selection: Pick<
    StoryGapBrowserSelection,
    'current' | 'requestedRow' | 'routeInstances' | 'concept'
  >;
  target?: DeliveryOpenTarget;
  exampleLabel?: string;
  tree: FlowReviewTree;
  stale: boolean;
}): StoryGapContractTarget {
  const {
    current,
    requestedRow,
    routeInstances: routeCalls,
    concept,
  } = selection;
  const selected = target;
  const route = current?.route;
  const routeMode = mode === 'routes';
  const node = route && tree.byRouteId.get(route.id);
  const chosenCalls =
    routeMode && selected?.routeId === route?.id && selected?.stepRef
      ? routeCalls.filter(
          ({ target }) =>
            target.storyId === selected.storyId &&
            target.stepRef === selected.stepRef,
        )
      : [];
  const instance = routeMode
    ? chosenCalls.length === 1 &&
      (selected?.sequence === undefined ||
        selected.sequence === chosenCalls[0]?.target.sequence)
      ? chosenCalls[0]
      : undefined
    : current;
  const selectedCallMissing =
    routeMode && requestedRow === current && !!selected?.stepRef && !instance;
  const call = instance?.call;
  const selectedExample = route?.examples.find(
    ({ label }) => label === exampleLabel,
  );
  const exampleCalls =
    selectedExample &&
    routeCalls.filter(
      ({ target }) =>
        target.storyId === selectedExample.flowId &&
        target.stepRef === selectedExample.occurrenceId,
    );
  const locationOf = (row?: ContractRow) =>
    row?.call?.location ??
    (row?.target.storyId && row.target.stepRef
      ? { flowId: row.target.storyId, stepKey: row.target.stepRef }
      : undefined);
  const sourceLocation = locationOf(instance);
  const lookupLocation =
    sourceLocation ??
    (exampleCalls?.length === 1 ? locationOf(exampleCalls[0]) : undefined);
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
    instance,
    call,
    sourceLocation,
    lookupLocation,
    routeEntity,
    hasAttribute,
    conceptUnavailable,
    selectedCallMissing,
  };
}
