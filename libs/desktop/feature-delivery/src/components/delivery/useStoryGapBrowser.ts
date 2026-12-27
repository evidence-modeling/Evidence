import { useMemo } from 'react';
import type { DeliveryOccurrenceIndex } from '@evidence/acceptance-compiler';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import { canonicalStepRef, type DomainModelDocument } from '@evidence/schema';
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
  readStory?: DomainModelDocument['readStories'][number];
  requestedRead: boolean;
  concept?: DeliveryOpenTarget['concept'];
  invalid: boolean;
  ambiguous: boolean;
}

function storyGroups(document?: DomainModelDocument): StoryGapStoryGroup[] {
  return [
    {
      name: '主业务故事',
      items: document?.stories.filter((s) => s.kind === 'primary') ?? [],
    },
    {
      name: '违约分支',
      items: document?.stories.filter((s) => s.kind === 'breach_branch') ?? [],
    },
    { name: '领域生命周期', items: document?.domainStories ?? [] },
    { name: '查阅故事', items: document?.readStories ?? [] },
  ];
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
  const rows = useMemo(
    () => contractRows(analysis, mode, occurrences),
    [analysis, mode, occurrences],
  );
  const groups = storyGroups(document);
  const names = new Map(
    analysis.storyFlows.map(({ storyId, title }) => [storyId, title]),
  );
  for (const { items } of groups)
    for (const item of items) names.set(item.id, item.title);
  for (const route of analysis.reviewRoutes)
    for (const id of route.activatedByStories ?? [])
      if (!names.has(id)) names.set(id, id);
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
  const readStory = document?.readStories.find(({ id }) => id === view.storyId);
  const requestedRead = mode === 'routes' && readStory && selected?.stepRef;
  const invalid = Boolean(
    ambiguous ||
      (concept && !hasSpecificSelection) ||
      (concept?.revision !== undefined &&
        !stale &&
        concept.revision !== analysis.revision) ||
      (requestedRead &&
        analysis.readBindings?.filter(
          ({ ref, storyId, stepId, routeId }) =>
            storyId === readStory.id &&
            ref === requestedRead &&
            ref === canonicalStepRef(storyId, stepId) &&
            routeId === selected.routeId,
        ).length !== 1) ||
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
    readStory,
    requestedRead: Boolean(requestedRead),
    concept,
    invalid,
    ambiguous,
  };
  return { groups, names, visible, filter, select, selection };
}
