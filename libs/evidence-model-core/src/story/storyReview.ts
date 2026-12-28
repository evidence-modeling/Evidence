import {
  canonicalStepRef,
  equalJsonData,
  type Assumption,
  type DisputePlayback,
  type DomainModelDocument,
  type StoryProvenance,
} from '@evidence/schema';
import { createDomainGraph } from '../model/graph.js';
import { projectRehearsalFacts } from '../trace/rehearsalFacts.js';
import { resolveStory, simulationRefs } from '../trace/storyResolver.js';

export function pendingAssumptionsOf(model: DomainModelDocument) {
  return (model.assumptions ?? [])
    .filter(({ status }) => status === 'ai_assumed')
    .map(({ id, summary, impact, targetRefs }) => ({
      id,
      summary,
      impact,
      storyIds: [
        ...new Set([
          ...targetRefs.map(({ storyId }) => storyId),
          ...model.stories
            .filter(({ assumptionRefs }) => assumptionRefs?.includes(id))
            .map(({ id }) => id),
        ]),
      ].sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export type PendingAssumption = ReturnType<typeof pendingAssumptionsOf>[number];

export interface StoryReviewIndex {
  steps: Map<
    string,
    {
      readonly story: DomainModelDocument['stories'][number];
      readonly step: DomainModelDocument['stories'][number]['steps'][number];
    }
  >;
  ownAssumptions(storyId: string, stepId: string): readonly Assumption[];
  sampleValue(storyId: string, stepId: string, field: string): unknown;
  sampleProvenance(
    storyId: string,
    stepId: string,
  ): StoryProvenance | undefined;
}

/** Indexes the review records against authored facts, before journey expansion. */
export function indexStoryReview(
  model: DomainModelDocument,
  graph = createDomainGraph(model),
): StoryReviewIndex {
  const steps = new Map(
    model.stories.flatMap((story) =>
      story.steps.map(
        (step) =>
          [canonicalStepRef(story.id, step.id), { story, step }] as const,
      ),
    ),
  );
  const byStory = new Map<string, Assumption[]>();
  for (const assumption of model.assumptions ?? []) {
    const targetIds = new Set(
      assumption.targetRefs.map(({ storyId }) => storyId),
    );
    for (const story of model.stories) {
      if (
        !targetIds.has(story.id) &&
        !story.assumptionRefs?.includes(assumption.id)
      )
        continue;
      const records = byStory.get(story.id) ?? [];
      records.push(assumption);
      byStory.set(story.id, records);
    }
  }
  const rulesOf = (entityId: string) => graph.rulesAffecting(entityId);
  const ownAssumptions = (
    storyId: string,
    stepId: string,
  ): readonly Assumption[] => {
    const fact = steps.get(canonicalStepRef(storyId, stepId));
    if (!fact) return [];
    const entityId = fact.step.workObjectRef;
    return (byStory.get(storyId) ?? []).filter((assumption) => {
      const targets = assumption.targetRefs.filter(
        (target) => target.storyId === storyId,
      );
      return (
        targets.length === 0 ||
        targets.some((target) => {
          if (target.stepId !== undefined) return target.stepId === stepId;
          if (!target.entityIds?.length && !target.ruleIds?.length) return true;
          return (
            target.entityIds?.includes(entityId) ||
            rulesOf(entityId).some(({ id }) => target.ruleIds?.includes(id))
          );
        })
      );
    });
  };
  const rehearsals = new Map<
    string,
    ReturnType<typeof projectRehearsalFacts> | null
  >();
  const hasSimulations = model.stories.some(
    (story) =>
      story.provenance || story.steps.some(({ provenance }) => provenance),
  );
  const lineages = new Map<string, ReturnType<typeof resolveStory> | null>();
  const lineageOf = (storyId: string) => {
    if (!lineages.has(storyId)) {
      try {
        lineages.set(storyId, resolveStory(model, storyId));
      } catch {
        // A draft with unbound prerequisites may still have authored samples.
        lineages.set(storyId, null);
      }
    }
    return lineages.get(storyId);
  };
  const simulatedByStory = new Map<string, Set<string> | undefined>();
  const sampleProvenance: StoryReviewIndex['sampleProvenance'] = (
    storyId,
    stepId,
  ) => {
    if (!hasSimulations) return;
    const ref = canonicalStepRef(storyId, stepId);
    const fact = steps.get(ref);
    if (!fact) return;
    if (fact.story.provenance || fact.step.provenance)
      return 'simulation' as const;
    if (!simulatedByStory.has(storyId)) {
      const lineage = lineageOf(storyId);
      simulatedByStory.set(
        storyId,
        lineage ? simulationRefs(lineage) : undefined,
      );
    }
    return simulatedByStory.get(storyId)?.has(ref) ? 'simulation' : undefined;
  };
  const sampleValue = (storyId: string, stepId: string, field: string) => {
    const ref = canonicalStepRef(storyId, stepId);
    const fact = steps.get(ref);
    if (!fact) return;
    if (field === 'asOf') return fact.step.asOf;
    if (Object.hasOwn(fact.step.values, field)) return fact.step.values[field];
    if (!rehearsals.has(storyId)) {
      try {
        const lineage = lineageOf(storyId);
        rehearsals.set(
          storyId,
          lineage ? projectRehearsalFacts(graph, lineage) : null,
        );
      } catch {
        // An unresolved draft cannot supply proof for a computed field.
        rehearsals.set(storyId, null);
      }
    }
    return rehearsals.get(storyId)?.get(ref)?.values[field];
  };
  return { steps, ownAssumptions, sampleValue, sampleProvenance };
}

/** Read the proof value from the actual rehearsal receipt. */
export function projectDisputeEvidenceChain(
  index: StoryReviewIndex,
  dispute: DisputePlayback,
) {
  return dispute.evidenceChain.map((item) => {
    const { storyId, stepId } = item.stepRef;
    const provenance = index.sampleProvenance(storyId, stepId);
    const value = index.sampleValue(storyId, stepId, item.proofField);
    return {
      ...item,
      value,
      ...(provenance && { provenance }),
      status:
        value === undefined
          ? ('missing' as const)
          : item.proofValue === undefined ||
              equalJsonData(value, item.proofValue)
            ? ('supported' as const)
            : ('different' as const),
    };
  });
}
