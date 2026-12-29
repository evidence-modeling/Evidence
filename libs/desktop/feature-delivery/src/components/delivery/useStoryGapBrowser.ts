import { useMemo } from 'react';
import type { DeliveryOccurrenceIndex } from '@evidence/acceptance-compiler';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import type { DomainModelDocument } from '@evidence/schema';
import {
  deliveryOperations,
  deliverySources,
  storyLabels,
} from '../../model/deliveryStories';
import {
  contractRows,
  matchesContractTarget,
  resolveContractTarget,
  visibleContractRows,
  type ContractBrowseMode,
  type ContractBrowseView,
  type ContractRow,
  type DeliveryOpenTarget,
} from '../../model/contractBrowser';

export interface StoryGapStoryGroup {
  name: string;
  items: readonly { id: string; title: string }[];
}

export interface StoryGapBrowserSelection {
  current?: ContractRow;
  requestedRow?: ContractRow;
  routeInstances: readonly ContractRow[];
  concept?: DeliveryOpenTarget['concept'];
  invalid: boolean;
  ambiguous: boolean;
}

export function useStoryGapBrowser({
  analysis,
  document,
  occurrences,
  mode,
  view,
  stale,
  onView,
}: {
  analysis: LiveDeliveryPreview;
  document: DomainModelDocument | undefined;
  occurrences: DeliveryOccurrenceIndex;
  mode: ContractBrowseMode;
  view: ContractBrowseView;
  stale: boolean;
  onView: (view: ContractBrowseView) => void;
}) {
  const sources = deliverySources(document);
  const operations = deliveryOperations(occurrences, document);
  const instances = useMemo(
    () => contractRows(analysis, 'stories', occurrences, operations),
    [analysis, occurrences, operations],
  );
  const rows = useMemo(
    () =>
      mode === 'stories'
        ? instances
        : contractRows(analysis, mode, occurrences, operations),
    [analysis, mode, occurrences, operations, instances],
  );
  const groups =
    sources?.groups ??
    Object.values(storyLabels).map((name) => ({ name, items: [] }));
  const names = new Map<string, string>();
  for (const { items } of groups)
    for (const item of items) names.set(item.id, item.title);
  if (!sources)
    for (const { storyId, title } of analysis.storyFlows)
      names.set(storyId, title);
  const visible = visibleContractRows(rows, view, occurrences, names);

  const selected = view.selection;
  const concept = view.requested ? selected?.concept : undefined;
  const hasSpecificSelection =
    selected &&
    (selected.routeId !== undefined ||
      selected.stepRef !== undefined ||
      selected.sequence !== undefined ||
      selected.caseId !== undefined);
  const listTarget = hasSpecificSelection
    ? mode === 'routes' && selected.routeId !== undefined
      ? { routeId: selected.routeId }
      : selected
    : undefined;
  const requested = listTarget && resolveContractTarget(rows, listTarget);
  const requestedRow =
    requested?.status === 'found' ? requested.row : undefined;
  const ambiguous = requested?.status === 'ambiguous';
  const invalid = Boolean(
    ambiguous ||
      (concept && !hasSpecificSelection) ||
      (concept?.revision !== undefined &&
        !stale &&
        concept.revision !== analysis.revision) ||
      (selected &&
        (hasSpecificSelection
          ? !requestedRow || (view.requested && !visible.includes(requestedRow))
          : view.requested &&
            !!selected.storyId &&
            !names.has(selected.storyId))),
  );
  const current = invalid
    ? undefined
    : requestedRow && visible.includes(requestedRow)
      ? requestedRow
      : visible[0];
  const filter = (patch: Partial<ContractBrowseView>) => {
    const next = { ...view, ...patch, requested: false, focus: false };
    let matching = visibleContractRows(rows, next, occurrences, names);
    if (patch.storyId && patch.storyId !== view.storyId && !matching.length) {
      const inStory = visibleContractRows(
        rows,
        { storyId: patch.storyId },
        occurrences,
        names,
      );
      if (inStory.length) {
        const inContext =
          next.context &&
          visibleContractRows(
            inStory,
            { context: next.context },
            occurrences,
            names,
          );
        const byQuery =
          next.query &&
          visibleContractRows(
            inStory,
            { query: next.query },
            occurrences,
            names,
          );
        if (inContext && inContext.length) {
          next.query = undefined;
          matching = inContext;
        } else if (byQuery && byQuery.length) {
          next.context = undefined;
          matching = byQuery;
        } else {
          next.context = undefined;
          next.query = undefined;
          matching = inStory;
        }
      }
    }
    const retained =
      listTarget &&
      matching.some((row) => matchesContractTarget(row, listTarget));
    onView({ ...next, selection: retained ? selected : undefined });
  };
  const select = (target: DeliveryOpenTarget) =>
    onView({
      ...view,
      selection: target,
      requested: false,
      focus: false,
      exampleLabel: undefined,
    });
  const selection: StoryGapBrowserSelection = {
    current,
    requestedRow,
    routeInstances:
      mode === 'routes' && current?.route
        ? instances.filter((row) => row.route?.id === current.route?.id)
        : [],
    concept,
    invalid,
    ambiguous,
  };
  return { groups, names, visible, filter, select, selection };
}
