import {
  pendingAssumptionsOf,
  selectStoryPlans,
  storyPlanTarget,
  type SensorIssue,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';

export function runNativeAssumptionGate(
  model: DomainModelDocument,
  scopeRefs?: readonly string[],
): SensorIssue[] {
  const source = 'audit_story_complexity';
  const code = 'ASSUMPTION_UNRESOLVED';
  const pending = pendingAssumptionsOf(model);
  if (!pending.length) return [];
  const plans = new Map(
    selectStoryPlans(model).map((plan) => [plan.storyId, plan]),
  );
  const targets = new Map(model.assumptions?.map((a) => [a.id, a.targetRefs]));
  return pending.flatMap(({ id, summary, storyIds }) => {
    const contexts = new Set<string>();
    for (const storyId of storyIds) {
      const plan = plans.get(storyId);
      if (!plan) continue;
      const links = targets.get(id)!.filter((link) => link.storyId === storyId);
      if (!links.length || links.some((link) => !link.stepId)) {
        if (plan.source.contextRef) contexts.add(plan.source.contextRef);
        for (const row of plan.rows)
          if (row.contextRef) contexts.add(row.contextRef);
      } else {
        for (const link of links) {
          const row = storyPlanTarget(plan, link.stepId!);
          if (row?.contextRef) contexts.add(row.contextRef);
        }
      }
    }
    const visible = scopeRefs?.length
      ? scopeRefs.filter((ref) => contexts.has(ref))
      : [...contexts];
    if (scopeRefs?.length && !visible.length) return [];
    return [
      {
        issueId: `${source}:${code}:${id}`,
        source,
        severity: 'warn',
        code,
        message: summary,
        contextRef: visible.length === 1 ? visible[0] : undefined,
      },
    ];
  });
}
