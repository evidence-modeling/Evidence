import {
  indexStoryReview,
  uniqueMatch,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import { disputeStepIn } from '../state/disputeStepIn';

export interface TriageItem {
  id: string;
  kind: 'assumption' | 'dispute';
  title: string;
  flowId: string;
  flowTitle: string;
  sequence: number;
  stepKey: string;
  processed?: boolean;
}

export type TriageFilter = 'all' | TriageItem['kind'];

export function buildTriage(
  document: DomainModelDocument,
  flows: readonly FlowScenarioTrace[],
) {
  const reviewable = flows.map((flow) => ({
    ...flow,
    steps: flow.steps.filter(
      ({ origin }) => flow.composed || origin === 'local',
    ),
  }));
  const review =
    document.assumptions?.length || document.disputes?.length
      ? indexStoryReview(document)
      : undefined;
  const inbox: TriageItem[] = [];
  const history: TriageItem[] = [];
  const byFlow = new Map<string, TriageItem[]>();
  const seen = new Set<string>();
  function add(
    item: Pick<TriageItem, 'id' | 'kind' | 'title' | 'processed'>,
    owner: string | undefined,
    findStep: (
      steps: FlowScenarioTrace['steps'],
      flowId: string,
    ) => FlowScenarioTrace['steps'][number] | undefined,
  ) {
    const identity = JSON.stringify([item.kind, item.id]);
    if (seen.has(identity)) return;
    seen.add(identity);
    const targets = reviewable.flatMap(({ flowId, flowTitle, steps }) => {
      const step = findStep(steps, flowId);
      if (!step) return [];
      const target = {
        ...item,
        flowId,
        flowTitle,
        sequence: step.sequence,
        stepKey: step.ref,
      };
      const storyItems = byFlow.get(flowId) ?? [];
      storyItems.push(target);
      byFlow.set(flowId, storyItems);
      return [target];
    });
    const target =
      targets.find(({ flowId }) => flowId === owner) ?? uniqueMatch(targets);
    if (target) (item.processed ? history : inbox).push(target);
  }
  for (const assumption of document.assumptions ?? []) {
    add(
      {
        id: assumption.id,
        kind: 'assumption',
        title: assumption.summary,
        processed: assumption.status !== 'ai_assumed',
      },
      assumption.targetRefs[0]?.storyId,
      (steps, flowId) => {
        const matches = steps.filter((step) =>
          review
            ?.ownAssumptions(flowId, step.ref)
            .some(({ id }) => id === assumption.id),
        );
        return assumption.targetRefs.some(({ stepId }) => stepId !== undefined)
          ? uniqueMatch(matches)
          : matches[0];
      },
    );
  }
  for (const dispute of document.disputes ?? []) {
    add(
      {
        id: dispute.id,
        kind: 'dispute',
        title: dispute.title,
        processed: dispute.status === 'accepted',
      },
      (dispute.fieldTarget?.targetStepRef ?? dispute.evidenceChain[0]?.stepRef)
        ?.storyId,
      (steps, flowId) => disputeStepIn(steps, dispute, flowId, review),
    );
  }
  for (const items of byFlow.values())
    items.sort((a, b) => a.sequence - b.sequence);
  return { inbox, byFlow, history };
}

export function nextTriageItem(
  items: readonly TriageItem[],
  current?: { assumptionId?: string; disputeId?: string },
) {
  const index = items.findIndex(
    ({ kind, id }) =>
      id ===
      (kind === 'assumption' ? current?.assumptionId : current?.disputeId),
  );
  return items[index + 1] ?? (index > 0 ? items[0] : undefined);
}
