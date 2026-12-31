import {
  pendingAssumptionsOf,
  storyExecutionIndex,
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
  const { issueStories } = storyExecutionIndex(model);
  return pending.flatMap(({ id, summary, storyIds }) => {
    const story = issueStories.find(
      ({ id, primaryContextRef }) =>
        storyIds.includes(id) &&
        (!scopeRefs?.length || scopeRefs.includes(primaryContextRef)),
    );
    if (scopeRefs?.length && !story) return [];
    return [
      {
        issueId: `${source}:${code}:${id}`,
        source,
        severity: 'warn',
        code,
        message: summary,
        contextRef: story?.primaryContextRef,
      },
    ];
  });
}
