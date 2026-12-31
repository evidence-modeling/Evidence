import {
  equalJsonData,
  type Assumption,
  type DisputePlayback,
  type DomainModelDocument,
  type StorySet,
  type StoryStepAST,
  type StoryProvenance,
} from '@evidence/schema';
import { createDomainGraph } from '../model/graph.js';
import { projectRehearsalFacts } from '../trace/rehearsalFacts.js';
import {
  resolveJourney,
  resolveStory,
  simulationRefs,
} from '../trace/storyResolver.js';
import type { FlowStepTrace } from '../trace/types.js';
import { storyTarget } from './executionPlan.js';
import { storySources } from './storySources.js';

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
          ...(model.storyCatalog?.sources ?? model.stories)
            .filter(({ assumptionRefs }) => assumptionRefs?.includes(id))
            .map(({ id }) => id),
        ]),
      ].sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export type PendingAssumption = ReturnType<typeof pendingAssumptionsOf>[number];

type Occurrence = Pick<FlowStepTrace, 'ref' | 'storyId' | 'stepId'>;
type Link = { storyId: string; stepId: string };

export interface StoryReviewIndex {
  target(storyId: string, stepId: string): ReturnType<typeof storyTarget>;
  fact(
    storyId: string,
    stepId: string,
  ):
    | {
        ref: string;
        story: DomainModelDocument['stories'][number];
        step: StoryStepAST;
        lineageId: string;
        lineageRef: string;
      }
    | undefined;
  matches(flowId: string, step: Occurrence, link: Link): boolean;
  ownAssumptions(storyId: string, stepId: string): readonly Assumption[];
  sampleValue(storyId: string, stepId: string, field: string): unknown;
  sampleProvenance(
    storyId: string,
    stepId: string,
  ): StoryProvenance | undefined;
  lineageOf(
    storyId: string,
  ): ReturnType<typeof resolveStory> | null | undefined;
}

/** An occurrence ref is unique only within its root, not across the catalog. */
export function indexStoryReview(
  model: DomainModelDocument,
  graph = createDomainGraph(model),
): StoryReviewIndex {
  let sources: StorySet | undefined;
  const stories = new Map(model.stories.map((story) => [story.id, story]));
  const targets = new Map<string, ReturnType<typeof storyTarget>>();
  const target = (storyId: string, stepId: string) => {
    const key = `${storyId}#${stepId}`;
    if (!targets.has(key))
      targets.set(
        key,
        storyTarget(model, storyId, stepId, (sources ??= storySources(model))),
      );
    return targets.get(key);
  };
  const fact = (storyId: string, stepId: string) => {
    const occurrence = target(storyId, stepId);
    if (!occurrence) return;
    const story = stories.get(occurrence.storyId);
    if (!story) return;
    // Graph steps already include call overrides. Scene calls have an execution
    // leaf of their own, where local dependencies and derived fields resolve.
    const { ref, step } = occurrence;
    if ('workObjectRef' in step)
      return { ref, story, step, lineageId: storyId, lineageRef: ref };
    if (step.operation !== 'issue') return;
    const issued = story.steps.find((s) => s.id === occurrence.stepId);
    if (!issued) return;
    return {
      ref,
      story,
      step: issued,
      lineageId: story.id,
      lineageRef: `${story.id}#${issued.id}`,
    };
  };
  const matches: StoryReviewIndex['matches'] = (flowId, step, link) => {
    if (link.storyId !== flowId && link.storyId !== step.storyId) return false;
    const occurrence = target(link.storyId, link.stepId);
    return link.storyId === flowId
      ? occurrence?.ref === step.ref
      : occurrence?.storyId === step.storyId &&
          occurrence.stepId === step.stepId;
  };
  const byStory = new Map<string, Assumption[]>();
  for (const assumption of model.assumptions ?? []) {
    const ids = new Set(assumption.targetRefs.map(({ storyId }) => storyId));
    for (const story of model.storyCatalog?.sources ?? model.stories)
      if (story.assumptionRefs?.includes(assumption.id)) ids.add(story.id);
    for (const id of ids) {
      const records = byStory.get(id) ?? [];
      records.push(assumption);
      byStory.set(id, records);
    }
  }
  const ownAssumptions = (
    storyId: string,
    stepId: string,
  ): readonly Assumption[] => {
    if (!byStory.size) return [];
    const occurrence = target(storyId, stepId);
    if (!occurrence) return [];
    const { step, ref } = occurrence;
    const entityId =
      'workObjectRef' in step
        ? step.workObjectRef
        : 'evidenceRef' in step
          ? step.evidenceRef
          : step.entityRef;
    const recordsFor = (id: string) =>
      (byStory.get(id) ?? []).filter((assumption) => {
        const links = assumption.targetRefs.filter(
          (link) => link.storyId === id,
        );
        return (
          !links.length ||
          links.some((link) => {
            if (link.stepId !== undefined)
              return (
                matches(storyId, occurrence, {
                  storyId: id,
                  stepId: link.stepId,
                }) ||
                (id === storyId &&
                  ref.startsWith(link.stepId + '#') &&
                  sources?.businessStories.some(
                    (s) =>
                      s.id === id &&
                      s.scenes.some((scene) => scene.id === link.stepId),
                  ))
              );
            if (!link.entityIds?.length && !link.ruleIds?.length) return true;
            return (
              link.entityIds?.includes(entityId) ||
              graph
                .rulesAffecting(entityId)
                .some(({ id }) => link.ruleIds?.includes(id))
            );
          })
        );
      });
    const records = recordsFor(storyId);
    if (occurrence.storyId !== storyId && byStory.has(occurrence.storyId))
      for (const item of recordsFor(occurrence.storyId))
        if (!records.includes(item)) records.push(item);
    return records;
  };
  const rehearsals = new Map<
    string,
    ReturnType<typeof projectRehearsalFacts> | null
  >();
  const lineages = new Map<string, ReturnType<typeof resolveStory> | null>();
  const lineageOf = (storyId: string) => {
    if (!lineages.has(storyId)) {
      try {
        lineages.set(
          storyId,
          stories.has(storyId)
            ? resolveStory(model, storyId)
            : resolveJourney(model, storyId),
        );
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
    const found = fact(storyId, stepId);
    if (!found) return;
    const { story, step, lineageId, lineageRef } = found;
    if (
      story.provenance ||
      step.provenance ||
      stories.get(storyId)?.provenance ||
      (lineageId !== storyId &&
        model.businessStories?.some(
          (s) => s.id === storyId && s.provenance === 'simulation',
        ))
    )
      return 'simulation';
    if (!simulatedByStory.has(lineageId)) {
      const lineage = lineageOf(lineageId);
      simulatedByStory.set(
        lineageId,
        lineage ? simulationRefs(lineage) : undefined,
      );
    }
    return simulatedByStory.get(lineageId)?.has(lineageRef)
      ? 'simulation'
      : undefined;
  };
  const sampleValue = (storyId: string, stepId: string, field: string) => {
    const found = fact(storyId, stepId);
    if (!found) return;
    const { step, lineageId, lineageRef } = found;
    if (field === 'asOf') return step.asOf;
    if (Object.hasOwn(step.values, field)) return step.values[field];
    if (!rehearsals.has(lineageId)) {
      try {
        const lineage = lineageOf(lineageId);
        rehearsals.set(
          lineageId,
          lineage ? projectRehearsalFacts(graph, lineage) : null,
        );
      } catch {
        // An unresolved draft cannot supply proof for a computed field.
        rehearsals.set(lineageId, null);
      }
    }
    return rehearsals.get(lineageId)?.get(lineageRef)?.values[field];
  };
  return {
    target,
    fact,
    matches,
    ownAssumptions,
    sampleValue,
    sampleProvenance,
    lineageOf,
  };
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
