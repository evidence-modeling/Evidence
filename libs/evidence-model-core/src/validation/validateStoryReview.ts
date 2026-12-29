import {
  expectedStoryRejectionStatus,
  isEvidenceEntity,
  type DomainModelDocument,
  type StorySet,
} from '@evidence/schema';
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
  if (
    !document.assumptions?.length &&
    !document.disputes?.length &&
    !document.stories.some(({ assumptionRefs }) => assumptionRefs?.length)
  )
    return;
  const steps = new Map<string, Set<string>>();
  const evidence = new Map<string, Set<string>>();
  // Review can address any system step. Proof can only cite an issued evidence
  // fact, not a lookup of that fact or an unresolved evidence role slot.
  for (const story of document.stories) {
    steps.set(story.id, new Set(story.steps.map(({ id }) => id)));
    const issued = new Set<string>();
    for (const step of story.steps) {
      if (
        isEvidenceEntity(entityOf(index, step.workObjectRef)) &&
        expectedStoryRejectionStatus(step) === undefined
      )
        issued.add(step.id);
    }
    evidence.set(story.id, issued);
  }
  for (const story of document.readStories) {
    const id = story.fulfillmentStoryRef ?? story.id;
    const linked = steps.get(id) ?? new Set<string>();
    for (const step of story.steps) linked.add(step.id);
    steps.set(id, linked);
  }
  for (const story of document.domainStories ?? [])
    steps.set(story.id, new Set(story.steps.map(({ id }) => id)));
  for (const story of sources?.domainStories ?? [])
    if (!steps.has(story.id))
      steps.set(story.id, new Set(story.steps.map(({ id }) => id)));
  for (const story of sources?.fulfillmentStories ?? [])
    if (!steps.has(story.id))
      steps.set(story.id, new Set(story.steps.map(({ id }) => id)));
  const scenes = new Map(
    (sources?.businessStories ?? document.businessStories ?? []).map(
      (story) => [story.id, new Set(story.scenes.map(({ id }) => id))],
    ),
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
    targets: ReadonlyMap<string, ReadonlySet<string>>,
  ) => {
    const members = targets.get(storyId);
    check(members !== undefined, storyId, [...path, 'storyId'], id);
    if (stepId !== undefined && members)
      check(members.has(stepId), stepId, [...path, 'stepId'], id);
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
  const assumptionTargets = new Map([...steps, ...scenes]);
  for (const [i, assumption] of (document.assumptions ?? []).entries()) {
    for (const [j, target] of assumption.targetRefs.entries()) {
      const path = ['assumptions', i, 'targetRefs', j];
      checkTarget(target, path, assumption.id, assumptionTargets);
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
  for (const [i, story] of document.stories.entries()) {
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
        steps,
      );
    for (const [j, item] of dispute.evidenceChain.entries())
      checkTarget(
        item.stepRef,
        ['disputes', i, 'evidenceChain', j, 'stepRef'],
        dispute.id,
        evidence,
      );
  }
}
