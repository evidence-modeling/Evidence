import { decisionRequestRef, type RuleAST } from '@evidence/schema';
import type { DomainGraph } from '../model/graph.js';

import type { FlowScenarioTrace, FlowStepTrace } from './types.js';

type DecisionRule = RuleAST & { kind: 'completion' | 'breach' };

export function whatIfRulesForStep(
  graph: DomainGraph,
  requestId: string,
  candidates: readonly RuleAST[] = graph.rules(),
): readonly DecisionRule[] {
  if (!graph.fulfillmentDefinition(requestId)) return [];
  return candidates
    .filter(
      (rule): rule is DecisionRule => decisionRequestRef(rule) === requestId,
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

interface StoryInterruption {
  readonly blockedEntityIds?: readonly string[];
  readonly adjudication?: {
    readonly stepRef: string;
    readonly acceptedStepRefs: readonly string[];
  };
}

export function collectBlockedStorySteps(
  flow: Pick<FlowScenarioTrace, 'steps' | 'source'>,
  breachedStep: FlowStepTrace,
  { blockedEntityIds, adjudication }: StoryInterruption = {},
): readonly FlowStepTrace[] {
  const following = flow.steps
    .filter(({ sequence }) => sequence > breachedStep.sequence)
    .sort((a, b) => a.sequence - b.sequence);
  if (flow.source === 'structural' && blockedEntityIds) {
    const blocked = new Set(blockedEntityIds);
    return following.filter(({ objectRef }) => blocked.has(objectRef));
  }
  const blocked = new Set([breachedStep.ref]);
  const accepted = adjudication && new Set(adjudication.acceptedStepRefs);
  if (adjudication) blocked.add(adjudication.stepRef);
  return following.filter((step) => {
    if (accepted?.has(step.ref)) return false;
    if (!step.basedOn.some((ref) => blocked.has(ref))) return false;
    blocked.add(step.ref);
    return true;
  });
}
