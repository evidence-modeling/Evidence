import {
  expectedStoryRejectionStatus,
  isEvidenceEntity,
  type DomainModelDocument,
  type StorySet,
} from '@evidence/schema';
import { storyTarget } from '../story/executionPlan.js';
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
  sources: StorySet | undefined,
): void {
  const stories = document.storyCatalog?.sources ?? document.stories;
  if (
    !document.assumptions?.length &&
    !document.disputes?.length &&
    !stories.some(({ assumptionRefs }) => assumptionRefs?.length)
  )
    return;
  if (!sources) return; // A source projection error has already been reported.
  const roots = new Set(
    (
      document.storyCatalog?.sources ?? [
        ...sources.domainStories,
        ...sources.fulfillmentStories,
        ...sources.businessStories,
      ]
    ).map(({ id }) => id),
  );
  const scenes = new Map(sources.businessStories.map((s) => [s.id, s.scenes]));
  const issuers = new Map(document.stories.map((story) => [story.id, story]));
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
    const known =
      roots.has(storyId) &&
      (kind !== 'proof' || issuers.has(storyId) || scenes.has(storyId));
    check(known, storyId, [...path, 'storyId'], id);
    if (!known || stepId === undefined) return;
    // Legacy assumptions may name a scene itself, including a narrative.
    if (
      kind === 'assumption' &&
      scenes.get(storyId)?.some((scene) => scene.id === stepId)
    )
      return;
    const target = storyTarget(document, storyId, stepId, sources);
    let valid = !!target;
    if (target && kind === 'proof') {
      // A lookup, rejected operation or unbound evidence role issues no proof.
      const step = issuers
        .get(target.storyId)
        ?.steps.find((s) => s.id === target.stepId);
      valid =
        !!step &&
        isEvidenceEntity(entityOf(index, step.workObjectRef)) &&
        expectedStoryRejectionStatus(step) === undefined;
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
        document.storyCatalog
          ? ['storyCatalog', 'sources', i, 'assumptionRefs', j]
          : ['stories', i, 'assumptionRefs', j],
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
