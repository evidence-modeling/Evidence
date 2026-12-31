import {
  equalJsonData,
  type Assumption,
  type DisputePlayback,
  type DomainModelDocument,
  type Story,
  type StoryStepAST,
  type StoryProvenance,
} from '@evidence/schema';
import { createDomainGraph } from '../model/graph.js';
import { projectRehearsalFacts } from '../trace/rehearsalFacts.js';
import {
  planIssueLineage,
  simulationRefs,
  type ResolvedStoryLineage,
} from '../trace/storyResolver.js';
import type { FlowStepTrace } from '../trace/types.js';
import { storyPlanTarget, type StoryExecutionRow } from './executionPlan.js';
import { uniqueMatch } from '../trace/storyLocations.js';
import { selectStoryPlans } from './selectStoryPlans.js';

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

type Occurrence = Pick<FlowStepTrace, 'ref' | 'storyId' | 'stepId'>;
type Link = { storyId: string; stepId: string };

export interface StoryReviewIndex {
  target(storyId: string, stepId: string): StoryExecutionRow | undefined;
  fact(
    storyId: string,
    stepId: string,
  ):
    | {
        ref: string;
        story: Story;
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
  lineageOf(storyId: string): ResolvedStoryLineage | null | undefined;
}

/** An occurrence ref is unique only within its root, not across the catalog. */
export function indexStoryReview(
  model: DomainModelDocument,
  graph = createDomainGraph(model),
): StoryReviewIndex {
  const plans = Map.groupBy(selectStoryPlans(model), (plan) => plan.storyId);
  const planFor = (id: string) => uniqueMatch(plans.get(id));
  const lineages = new Map<string, ResolvedStoryLineage | null>();
  const lineageOf = (storyId: string) => {
    if (!lineages.has(storyId)) {
      const plan = planFor(storyId);
      lineages.set(
        storyId,
        plan && !plan.diagnostics.length ? planIssueLineage(plan) : null,
      );
    }
    return lineages.get(storyId);
  };
  const targets = new Map<string, StoryExecutionRow | undefined>();
  const target = (storyId: string, stepId: string) => {
    const key = `${storyId}#${stepId}`;
    if (!targets.has(key)) {
      const plan = planFor(storyId);
      targets.set(key, plan && storyPlanTarget(plan, stepId));
    }
    return targets.get(key);
  };
  const fact = (storyId: string, stepId: string) => {
    const occurrence = target(storyId, stepId);
    if (!occurrence) return;
    const { ref } = occurrence;
    const step = lineageOf(storyId)?.steps.find((step) => step.ref === ref);
    if (!step) return;
    const story = planFor(step.storyId)?.source;
    if (!story) return;
    return { ref, story, step, lineageId: storyId, lineageRef: ref };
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
    for (const story of model.stories)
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
    const { entityRef: entityId } = occurrence;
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
                  occurrence.path[0] === link.stepId &&
                  planFor(id)?.source.scenes.some(({ steps }) =>
                    steps.some(
                      (step) =>
                        step.kind === 'reference' && step.id === link.stepId,
                    ),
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
  const simulatedByStory = new Map<string, Set<string> | undefined>();
  const sampleProvenance: StoryReviewIndex['sampleProvenance'] = (
    storyId,
    stepId,
  ) => {
    const found = fact(storyId, stepId);
    if (!found) return;
    const { story, step, lineageId, lineageRef } = found;
    if (
      story.provenance === 'simulation' ||
      step.provenance ||
      planFor(storyId)?.source.provenance === 'simulation'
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
