import type { AssumptionResolution } from '../storyReviewInputs.js';
import { current } from 'immer';
import {
  createDomainGraph,
  indexStoryReview,
  projectDisputeEvidenceChain,
} from '@evidence/model-core';
import {
  equalJsonData,
  type Assumption,
  type DisputePlayback,
  type DomainModelDocument,
} from '@evidence/schema';
import { fail } from './guards.js';

export function recordAssumptions(
  draft: DomainModelDocument,
  assumptions: Assumption[],
) {
  const current = new Map(
    (draft.assumptions ?? []).map((item) => [item.id, item]),
  );
  const createdIds: string[] = [];
  for (const item of assumptions) {
    const previous = current.get(item.id);
    if (previous && previous.status !== 'ai_assumed')
      fail('operator.rejected', '已审阅的业务口径须经业务方重新选择。');
    if (!previous) createdIds.push(item.id);
    current.set(item.id, { ...item, status: 'ai_assumed' });
  }
  draft.assumptions = [...current.values()];
  return { createdIds };
}

export function resolveAssumptions(
  draft: DomainModelDocument,
  resolutions: AssumptionResolution[],
) {
  const current = new Map(
    (draft.assumptions ?? []).map((item) => [item.id, item]),
  );
  for (const resolution of resolutions) {
    const item = current.get(resolution.id);
    if (!item) fail('operator.rejected', `假设「${resolution.id}」已不存在。`);
    switch (resolution.action) {
      case 'confirm':
        item.status = 'user_confirmed';
        break;
      case 'dismiss':
        item.status = 'dismissed';
        break;
      case 'reopen':
        item.status = 'ai_assumed';
        break;
      case 'override':
        item.alternatives = item.alternatives.map((option) =>
          option.label === resolution.choice
            ? {
                ...option,
                label: item.currentChoice,
                businessEffect: `恢复原口径：${item.currentChoice}`,
              }
            : option,
        );
        item.currentChoice = resolution.choice;
        item.status = 'user_overridden';
        break;
      case 'select_alternative': {
        const alternative = item.alternatives.find(
          ({ id }) => id === resolution.alternativeId,
        );
        if (!alternative) fail('operator.rejected', '所选备选口径已变化。');
        const previous = item.currentChoice;
        item.currentChoice = alternative.label;
        item.status = 'user_overridden';
        item.alternatives = item.alternatives.map((option) =>
          option.id === alternative.id
            ? {
                ...option,
                label: previous,
                businessEffect: `恢复原口径：${previous}`,
              }
            : option,
        );
        break;
      }
    }
  }
  return { createdIds: [] };
}

export function upsertDisputePlaybacks(
  draft: DomainModelDocument,
  disputes: DisputePlayback[],
) {
  const byId = new Map((draft.disputes ?? []).map((item) => [item.id, item]));
  const createdIds: string[] = [];
  for (const proposed of disputes) {
    const previous = byId.get(proposed.id);
    const item = previous?.fieldTarget
      ? { ...proposed, fieldTarget: previous.fieldTarget }
      : proposed;
    if (!previous) createdIds.push(item.id);
    const unchanged =
      previous && equalJsonData({ ...previous, status: item.status }, item);
    const stillMissing =
      previous?.status === 'gap_reported' &&
      projectDisputeEvidenceChain(indexStoryReview(current(draft)), item).some(
        ({ status }) => status !== 'supported',
      );
    byId.set(
      item.id,
      unchanged
        ? previous
        : {
            ...item,
            status: stillMissing ? 'gap_reported' : 'pending_review',
          },
    );
  }
  draft.disputes = [...byId.values()];
  return { createdIds };
}

export function reviewDispute(
  draft: DomainModelDocument,
  id: string,
  status: DisputePlayback['status'],
) {
  const dispute = draft.disputes?.find((item) => item.id === id);
  if (!dispute) fail('operator.rejected', '该争议已不存在。');
  if (
    status === 'accepted' &&
    projectDisputeEvidenceChain(indexStoryReview(current(draft)), dispute).some(
      (item) => item.status !== 'supported',
    )
  )
    fail('operator.rejected', '请先补齐或核对有缺口的凭证。');
  dispute.status = status;
  return { createdIds: [] };
}

/** An acceptance applies to the evidence chain that the user actually reviewed. */
export function reopenChangedEvidence(
  before: DomainModelDocument,
  draft: DomainModelDocument,
) {
  const accepted = before.disputes?.filter(
    ({ status }) => status === 'accepted',
  );
  if (!accepted?.length) return;
  const after = current(draft);
  const oldGraph = createDomainGraph(before);
  const newGraph = createDomainGraph(after);
  const oldIndex = indexStoryReview(before, oldGraph);
  const newIndex = indexStoryReview(after, newGraph);
  const evidence = (
    graph: typeof oldGraph,
    index: typeof oldIndex,
    dispute: DisputePlayback,
  ) =>
    projectDisputeEvidenceChain(index, dispute).map((item) => {
      const { storyId, stepId } = item.stepRef;
      const fact = index.fact(storyId, stepId);
      const step = fact?.step;
      const entityId = step?.workObjectRef;
      const attribute =
        entityId &&
        graph
          .attributesOf(entityId)
          .find(({ name }) => name === item.proofField);
      const rule = entityId
        ? graph.derivationRule(entityId, item.proofField)
        : undefined;
      return {
        ...item,
        ref: fact?.ref,
        entityId,
        asOf: step?.asOf,
        source: attribute ? attribute.source : undefined,
        rule: rule && {
          id: rule.id,
          target: rule.target,
          bindings: rule.bindings,
          expression: rule.expression,
        },
      };
    });
  for (const previous of accepted) {
    const next = after.disputes?.find(({ id }) => id === previous.id);
    if (next?.status !== 'accepted') continue;
    if (
      !equalJsonData(
        evidence(oldGraph, oldIndex, previous),
        evidence(newGraph, newIndex, next),
      )
    ) {
      const item = draft.disputes!.find(({ id }) => id === previous.id)!;
      item.status = 'pending_review';
    }
  }
}
