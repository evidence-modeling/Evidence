import {
  authoredStories,
  createStoryIndex,
  type StoryIndex,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  equalJsonData,
  type DomainModelDocument,
} from '@evidence/schema';

/** A host-resolved selection of instances, not permission to edit their template. */
export interface ReviewOccurrenceScope {
  flowId: string;
  stepRefs: string[];
}

export type ReviewCommentScope = readonly {
  storyId: string;
  stepId: string;
  fieldName?: string;
}[];

export function equalExcept(
  left: object,
  right: object,
  ignored: Readonly<Record<string, true>>,
) {
  if (left === right) return true;
  for (const key of Object.keys(left)) {
    if (
      !Object.hasOwn(ignored, key) &&
      !equalJsonData(Reflect.get(left, key), Reflect.get(right, key))
    )
      return false;
  }
  return Object.keys(right).every(
    (key) => Object.hasOwn(ignored, key) || Object.hasOwn(left, key),
  );
}

const storiesAndDisputeStatus = {
  stories: true,
  storyCatalog: true,
  disputes: true,
} as const;
const scenesOnly = { scenes: true } as const;
const stepsOnly = { steps: true } as const;
const statusOnly = { status: true } as const;

/** Comments must address every named step field without editing other records.
 * An accepted proof can reopen automatically; publication still requires approval. */
export function validateReviewComments(
  before: DomainModelDocument,
  after: DomainModelDocument,
  comments: ReviewCommentScope,
): 'review.comments_outside_scope' | 'review.comments_incomplete' | undefined {
  if (
    !equalExcept(before, after, storiesAndDisputeStatus) ||
    before.stories.length !== after.stories.length ||
    before.disputes?.length !== after.disputes?.length ||
    before.disputes?.some((dispute, index) => {
      const next = after.disputes![index]!;
      return (
        !equalJsonData(dispute, next) &&
        !(
          dispute.status === 'accepted' &&
          next.status === 'pending_review' &&
          equalExcept(dispute, next, statusOnly)
        )
      );
    })
  )
    return 'review.comments_outside_scope';
  let covered = 0;
  const originals = before.storyCatalog?.sources ?? authoredStories(before);
  const edited = after.storyCatalog?.sources ?? authoredStories(after);
  if (originals.length !== edited.length)
    return 'review.comments_outside_scope';
  const scoped = originals.every((story, index) => {
    const next = edited[index]!;
    if (story === next) return true;
    if (
      !equalExcept(story, next, scenesOnly) ||
      story.scenes.length !== next.scenes.length
    )
      return false;
    return story.scenes.every((scene, i) => {
      const updated = next.scenes[i]!;
      if (
        !equalExcept(scene, updated, stepsOnly) ||
        scene.steps.length !== updated.steps.length
      )
        return false;
      return scene.steps.every((step, j) => {
        const proposed = updated.steps[j]!;
        if (equalJsonData(step, proposed)) return true;
        if (step.kind !== 'operation' || proposed.kind !== 'operation')
          return false;
        const oldValues = 'values' in step ? step.values : undefined;
        const newValues = 'values' in proposed ? proposed.values : undefined;
        const stepFields: Record<string, true> = Object.create(null);
        let values: Record<string, true> | undefined;
        for (const { storyId, stepId, fieldName } of comments) {
          if (storyId !== story.id || stepId !== step.id) continue;
          if (!fieldName) {
            stepFields.activity = stepFields.narration = true;
            if (
              step.activity !== proposed.activity ||
              ('narration' in step ? step.narration : undefined) !==
                ('narration' in proposed ? proposed.narration : undefined)
            )
              covered++;
          } else if (fieldName === 'asOf') {
            stepFields.asOf = true;
            if (step.asOf !== proposed.asOf) covered++;
          } else {
            values ??= Object.create(null) as Record<string, true>;
            values[fieldName] = true;
            if (!equalJsonData(oldValues?.[fieldName], newValues?.[fieldName]))
              covered++;
          }
        }
        if (values) stepFields.values = true;
        return (
          equalExcept(step, proposed, stepFields) &&
          (!values || equalExcept(oldValues ?? {}, newValues ?? {}, values))
        );
      });
    });
  });
  if (!scoped) return 'review.comments_outside_scope';
  return covered === comments.length ? undefined : 'review.comments_incomplete';
}

export function preservesOtherReviewOccurrences(
  before: StoryIndex,
  candidate: DomainModelDocument,
  { flowId, stepRefs }: ReviewOccurrenceScope,
): boolean {
  const current = before.flows.find(
    (flow) => flow.source === 'authored' && flow.flowId === flowId,
  );
  if (!current) return false;
  const refs = new Set(stepRefs);
  const targeted = current.steps.filter(({ ref }) => refs.has(ref));
  if (targeted.length !== refs.size) return false;

  const authoredIds = new Set<string>();
  const templateIds = new Set<string>();
  for (const step of targeted) {
    authoredIds.add(canonicalStepRef(step.storyId, step.stepId));
    if (current.journey || step.origin !== 'local' || step.storyId !== flowId)
      templateIds.add(step.storyId);
  }
  for (const story of before.graph.document.stories) {
    if (
      templateIds.has(story.id) &&
      !equalJsonData(
        story,
        candidate.stories.find(({ id }) => id === story.id),
      )
    )
      return false;
  }

  // Shared rule or binding edits can also change a receipt without touching
  // the authored step. Compare the persisted instances, not their list order.
  const after = new Map(
    createStoryIndex(candidate)
      .flows.filter(({ source }) => source === 'authored')
      .map((flow) => [flow.flowId, flow]),
  );
  for (const flow of before.flows) {
    if (flow.source !== 'authored') continue;
    const matching = after.get(flow.flowId)?.steps;
    let byRef: Map<string, (typeof flow.steps)[number]> | undefined;
    for (const step of flow.steps) {
      if (!authoredIds.has(canonicalStepRef(step.storyId, step.stepId)))
        continue;
      byRef ??= new Map(matching?.map((step) => [step.ref, step]));
      const next = byRef.get(step.ref);
      if (!next || next.storyId !== step.storyId || next.stepId !== step.stepId)
        return false;
      if (flow === current && refs.has(step.ref)) continue;
      if (
        next.stepHash !== step.stepHash ||
        next.narration !== step.narration ||
        next.provenance !== step.provenance ||
        !equalJsonData(next.values, step.values) ||
        !equalJsonData(next.receiptFields, step.receiptFields)
      )
        return false;
    }
  }
  return true;
}
