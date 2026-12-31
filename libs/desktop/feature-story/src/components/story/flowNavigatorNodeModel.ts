import {
  buildStoryFlowGroups,
  type StoryExecutionPlan,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import type { IssuanceProgram, Story } from '@evidence/schema';
import type { StorySearchFilter } from '../../model/storySearch';
import type { FlowNavigatorTreeRow } from './FlowNavigatorStoryTree';

export type SourceStory = Story;

// Keep execution targets for expansion, never as additional destinations.
export function storyNavigation(
  plans: readonly StoryExecutionPlan[] | undefined,
  stories: readonly IssuanceProgram[],
  composedFlows: readonly FlowScenarioTrace[],
  structural: readonly FlowScenarioTrace[],
  filter: StorySearchFilter,
) {
  const byId = new Map<string, StoryExecutionPlan>();
  const authored: Story[] = [];
  const breach = filter === 'breach';
  for (const plan of plans ?? []) {
    byId.set(plan.storyId, plan);
    if (!breach || plan.source.kind === 'breach_branch')
      authored.push(plan.source);
  }
  // A projection must never compete with its source row.
  const available = (id: string) => !byId.has(id);
  const byContext = new Map<string, FlowNavigatorTreeRow[]>();
  const projected = new Set<string>();
  let count = authored.length;
  const add = (row: FlowNavigatorTreeRow) => {
    const { story } = row;
    projected.add(story.id);
    if (breach && story.kind !== 'breach_branch') return;
    const rows = byContext.get(story.primaryContextRef);
    if (rows) rows.push(row);
    else byContext.set(story.primaryContextRef, [row]);
    count++;
  };
  const fallback = stories.filter(({ id }) => available(id));
  for (const {
    root,
    branches,
    isOrphanDraft,
    lineageStatus,
  } of buildStoryFlowGroups(fallback)) {
    add({ story: root, draft: isOrphanDraft ? lineageStatus : undefined });
    for (const branch of branches) add({ story: branch.story, branch });
  }
  const independent = composedFlows.filter(
    (trace) =>
      available(trace.flowId) &&
      !projected.has(trace.flowId) &&
      (!breach || trace.kind === 'breach_branch' || trace.exception),
  );
  const derived = breach
    ? []
    : structural.filter(
        (trace) =>
          available(trace.flowId) &&
          !projected.has(trace.flowId) &&
          !trace.composed,
      );
  return {
    authored,
    byId,
    byContext,
    independent,
    derived,
    count: count + independent.length + derived.length,
  };
}
