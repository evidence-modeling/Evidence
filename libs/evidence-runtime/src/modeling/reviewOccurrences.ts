import { createStoryIndex, type StoryIndex } from '@evidence/model-core';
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
        next.provenance !== step.provenance ||
        !equalJsonData(next.values, step.values) ||
        !equalJsonData(next.receiptFields, step.receiptFields)
      )
        return false;
    }
  }
  return true;
}
