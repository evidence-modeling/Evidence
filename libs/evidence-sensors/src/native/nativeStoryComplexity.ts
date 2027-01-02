import {
  isEvidenceCreation,
  selectStoryPlans,
  type StoryExecutionRow,
  type SensorIssue,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';

const signature = ({ entityRef, actorRef }: StoryExecutionRow) =>
  `${entityRef}/${actorRef}`;
const pairs = (steps: readonly StoryExecutionRow[]) =>
  steps.slice(1).map((step, i) => `${signature(steps[i]!)}>${signature(step)}`);

export function runNativeStoryComplexity(
  model: DomainModelDocument,
): SensorIssue[] {
  return selectStoryPlans(model).flatMap(({ source: story, rows }) => {
    const local: StoryExecutionRow[] = [];
    const prior = new Map<string, StoryExecutionRow[]>();
    for (const row of rows) {
      if ('operation' in row.step && !isEvidenceCreation(row.step)) continue;
      if (row.storyId === story.id) local.push(row);
      else if (story.forkedFrom) {
        const key = row.ref.split('#', 1)[0]!;
        const group = prior.get(key);
        if (group) group.push(row);
        else prior.set(key, [row]);
      }
    }
    if (!local.length) return [];
    const issues: SensorIssue[] = [];
    const add = (
      code: string,
      title: string,
      message: string,
      suggestion: string,
    ) =>
      issues.push({
        issueId: `audit_story_complexity:${code}:${story.id}`,
        source: 'audit_story_complexity',
        severity: 'warn',
        code,
        title,
        message,
        suggestion,
        contextRef:
          story.contextRef ??
          (local.every((row) => row.contextRef === local[0]!.contextRef)
            ? local[0]!.contextRef
            : undefined),
      });
    const localPairs = pairs(local);
    if (!story.forkedFrom) {
      const firstOccurrence = new Map<string, number>();
      const repeated = localPairs.some((pair, i) => {
        const first = firstOccurrence.get(pair);
        if (first === undefined) firstOccurrence.set(pair, i);
        return first !== undefined && first < i - 1;
      });
      if (repeated)
        add(
          'STORY_REPEATED_SEGMENT',
          `「${story.title}」有重复步骤段`,
          '相同经办方连续出具同类凭证的步骤段出现多次。',
          '确认是否是同一上下文内真实的多轮履约；只有确实重复建模时才提取可复用事实。',
        );
    } else {
      const priorPairs = new Set<string>();
      const priorIds = new Set<string>();
      for (const group of prior.values()) {
        for (const pair of pairs(group)) priorPairs.add(pair);
        for (const row of group) {
          const step = row.lineage ?? row.step;
          if ('values' in step && typeof step.values?.id === 'string')
            priorIds.add(step.values.id);
        }
      }
      if (
        localPairs.some((pair) => priorPairs.has(pair)) ||
        local.some((row) => {
          const step = row.lineage ?? row.step;
          return (
            'values' in step &&
            typeof step.values?.id === 'string' &&
            priorIds.has(step.values.id)
          );
        })
      )
        add(
          'STORY_BRANCH_REPLAYS_PREFIX',
          `「${story.title}」重演前置步骤`,
          '分支包含已有的前置凭证或重复的步骤段。',
          '保留异常触发后的动作，通过 forkedFrom 和 prerequisites 引用既有凭证。',
        );
    }
    return issues;
  });
}
