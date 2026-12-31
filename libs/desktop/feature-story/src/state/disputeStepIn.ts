import { uniqueMatch, type StoryReviewIndex } from '@evidence/model-core';
import type { DisputePlayback } from '@evidence/schema';

type Occurrence = {
  storyId: string;
  stepId: string;
  ref?: string;
  stepRef?: string;
};

export function reviewStepIn<Step extends Occurrence>(
  steps: readonly Step[],
  link: { storyId: string; stepId: string },
  flowId?: string,
  review?: StoryReviewIndex,
): Step | undefined {
  return uniqueMatch(
    steps.filter((item) => {
      const ref = item.ref ?? item.stepRef;
      if (review && flowId && ref)
        return review.matches(flowId, { ...item, ref }, link);
      if (
        flowId === link.storyId &&
        ref &&
        (ref === link.stepId || flowId + '/' + ref === link.stepId)
      )
        return true;
      return item.storyId === link.storyId && item.stepId === link.stepId;
    }),
  );
}

/** A field dispute has exactly one anchor. Evidence links are ordered, but
 * two calls to the same definition are never ordered alternatives. */
export function disputeStepIn<Step extends Occurrence>(
  steps: readonly Step[],
  { fieldTarget, evidenceChain }: DisputePlayback,
  flowId?: string,
  review?: StoryReviewIndex,
): Step | undefined {
  const refs = fieldTarget
    ? [fieldTarget.targetStepRef]
    : evidenceChain.map(({ stepRef }) => stepRef);
  for (const link of refs) {
    const step = reviewStepIn(steps, link, flowId, review);
    if (step) return step;
  }
  return undefined;
}
