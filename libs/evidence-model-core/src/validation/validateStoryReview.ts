import { isEvidenceCreation } from '../story/operationSemantics.js';
import { isEvidenceEntity, type DomainModelDocument } from '@evidence/schema';
import { storyTarget } from '../story/executionPlan.js';
import { selectStoryPlans } from '../story/selectStoryPlans.js';
import {
  addIssue,
  entityOf,
  type IssueContext,
  type ModelIndex,
} from './modelIndex.js';

export function validateStoryReview(
  document: DomainModelDocument,
  index: ModelIndex,
  ctx: IssueContext,
  ids: Set<string>,
): void {
  const { stories } = document;
  if (
    !document.assumptions?.length &&
    !document.disputes?.length &&
    !stories.some(({ assumptionRefs }) => assumptionRefs?.length)
  )
    return;
  const roots = new Map(
    selectStoryPlans(document).map((plan) => [plan.storyId, plan]),
  );
  const check = (
    ok: boolean,
    ref: string,
    path: (string | number)[],
    id: string,
  ) => {
    if (!ok)
      addIssue(
        ctx,
        'story.reviewReference',
        path,
        `Invalid review reference '${ref}'.`,
        id,
      );
  };
  const checkTarget = (
    { storyId, stepId }: { storyId: string; stepId?: string },
    path: (string | number)[],
    id: string,
    kind: 'assumption' | 'field' | 'proof',
  ) => {
    const plan = roots.get(storyId);
    const known =
      !!plan &&
      (kind !== 'proof' ||
        plan.rows.some(
          ({ step, output }) =>
            !!output && ('objectRef' in step || isEvidenceCreation(step)),
        ));
    check(known, storyId, [...path, 'storyId'], id);
    if (!known || stepId === undefined) return;
    if (
      kind === 'assumption' &&
      (plan.timeline.some((scene) => scene.id === stepId) ||
        (plan.composite &&
          plan.occurrences.some((call) => call.sceneId === stepId)))
    )
      return;
    const target = storyTarget(document, storyId, stepId);
    let valid = !!target;
    if (target && kind === 'proof') {
      valid =
        !!target.output &&
        ('objectRef' in target.step || isEvidenceCreation(target.step)) &&
        isEvidenceEntity(entityOf(index, target.entityRef));
    }
    check(valid, stepId, [...path, 'stepId'], id);
  };
  for (const collection of ['assumptions', 'disputes'] as const) {
    for (const [i, { id }] of (document[collection] ?? []).entries()) {
      if (ids.has(id))
        addIssue(
          ctx,
          'id.duplicate',
          [collection, i, 'id'],
          `duplicate id '${id}' across model sources.`,
          id,
        );
      ids.add(id);
    }
  }
  const assumptions = new Map(
    (document.assumptions ?? []).map((item) => [item.id, item]),
  );
  for (const [i, assumption] of (document.assumptions ?? []).entries()) {
    for (const [j, target] of assumption.targetRefs.entries()) {
      const path = ['assumptions', i, 'targetRefs', j];
      checkTarget(target, path, assumption.id, 'assumption');
      for (const [k, id] of (target.entityIds ?? []).entries())
        check(
          index.entities.has(id),
          id,
          [...path, 'entityIds', k],
          assumption.id,
        );
      for (const [k, id] of (target.ruleIds ?? []).entries())
        check(index.rules.has(id), id, [...path, 'ruleIds', k], assumption.id);
    }
  }
  for (const [i, story] of stories.entries()) {
    const seen = new Set<string>();
    for (const [j, id] of (story.assumptionRefs ?? []).entries()) {
      check(
        assumptions.has(id) && !seen.has(id),
        id,
        ['stories', i, 'assumptionRefs', j],
        story.id,
      );
      seen.add(id);
    }
  }
  for (const [i, dispute] of (document.disputes ?? []).entries()) {
    if (dispute.fieldTarget)
      checkTarget(
        dispute.fieldTarget.targetStepRef,
        ['disputes', i, 'fieldTarget', 'targetStepRef'],
        dispute.id,
        'field',
      );
    for (const [j, item] of dispute.evidenceChain.entries())
      checkTarget(
        item.stepRef,
        ['disputes', i, 'evidenceChain', j, 'stepRef'],
        dispute.id,
        'proof',
      );
  }
}
