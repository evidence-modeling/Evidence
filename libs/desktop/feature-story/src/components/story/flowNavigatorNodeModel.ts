import {
  buildStoryFlowGroups,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import type { DomainStoryAST, StorySet } from '@evidence/schema';
import type { StorySearchFilter } from '../../model/storySearch';
import type { FlowNavigatorTreeRow } from './FlowNavigatorStoryTree';

// A projected fulfillment and its source share one row. A journey belongs to
// the business story that declares its assembly, not every story using its root.
export function fulfillmentNavigation(
  set: StorySet | undefined,
  stories: readonly DomainStoryAST[],
  journeys: readonly FlowScenarioTrace[],
  structural: readonly FlowScenarioTrace[],
  filter: StorySearchFilter,
) {
  const byContext = new Map<string, FlowNavigatorTreeRow[]>();
  const assembled = new Set(
    set?.businessStories
      .filter(
        (story) => story.assembly && story.assembly.status !== 'NEEDS_REBIND',
      )
      .map((story) => story.id),
  );
  const sources = new Map(
    set?.fulfillmentStories.map((story) => [story.id, story]),
  );
  const projected = new Set<string>();
  let count = 0;
  const breach = filter === 'breach';
  const add = (row: FlowNavigatorTreeRow) => {
    const { story } = row;
    projected.add(story.id);
    row.source = sources.get(story.id);
    sources.delete(story.id);
    if (breach && story.kind !== 'breach_branch') return;
    const rows = byContext.get(story.primaryContextRef);
    if (rows) rows.push(row);
    else byContext.set(story.primaryContextRef, [row]);
    count++;
  };
  for (const {
    root,
    branches,
    isOrphanDraft,
    lineageStatus,
  } of buildStoryFlowGroups(stories)) {
    add({ story: root, draft: isOrphanDraft ? lineageStatus : undefined });
    for (const branch of branches) add({ story: branch.story, branch });
  }
  const standalone = [...sources.values()].filter(
    (story) => !breach || story.kind === 'breach_branch',
  );
  const independent = journeys.filter(
    (trace) =>
      !assembled.has(trace.flowId) &&
      !projected.has(trace.flowId) &&
      (!breach || trace.kind === 'breach_branch' || trace.exception),
  );
  const derived = breach
    ? []
    : structural.filter(
        (trace) => !projected.has(trace.flowId) && !trace.journey,
      );
  return {
    byContext,
    standalone,
    independent,
    derived,
    assembled,
    count: count + standalone.length + independent.length + derived.length,
  };
}
