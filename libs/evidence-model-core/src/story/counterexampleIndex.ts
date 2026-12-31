import type { RuleCounterexample } from '@evidence/schema';
import type { DomainGraph } from '../model/graph.js';
import type { FlowStepTrace } from '../trace/types.js';
import { storyTarget } from './executionPlan.js';

type CounterexampleEntry = { ruleId: string; example: RuleCounterexample };
export type CounterexampleIndex = (
  flowId: string,
  step: Pick<FlowStepTrace, 'storyId' | 'stepId' | 'ref'>,
) => readonly CounterexampleEntry[] | undefined;

/** A graph ref can occur in several roots. An explicit leaf target, unlike a
 * caller's instance path, applies wherever that leaf is used. */
export function indexCounterexamples(graph: DomainGraph): CounterexampleIndex {
  const byTarget = new Map<string, CounterexampleEntry[]>();
  for (const rule of graph.rules()) {
    if (!rule.counterexamples || graph.hasDuplicateRule(rule.id)) continue;
    for (const example of rule.counterexamples) {
      const { storyId, atStepId } = example;
      const target = storyTarget(graph.document, storyId, atStepId);
      if (!target) continue;
      const key = `${storyId}/${target.ref}`;
      const cases = byTarget.get(key) ?? [];
      cases.push({ ruleId: rule.id, example });
      byTarget.set(key, cases);
    }
  }
  return (flowId, step) => {
    if (!byTarget.size) return;
    const occurrence = byTarget.get(`${flowId}/${step.ref}`);
    if (flowId === step.storyId) return occurrence;
    const template = byTarget.get(
      `${step.storyId}/${step.storyId}#${step.stepId}`,
    );
    return occurrence && template
      ? [...occurrence, ...template]
      : (occurrence ?? template);
  };
}
