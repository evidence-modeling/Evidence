import {
  buildStoryFlowGroups,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import type { DomainStoryAST, StorySet } from '@evidence/schema';
import type { StorySearchFilter } from '../../model/storySearch';
import type { FlowNavigatorTreeRow } from './FlowNavigatorStoryTree';

export type SourceStory = StorySet[keyof StorySet][number];

// Keep execution targets for expansion, never as additional destinations.
export function storyNavigation(
  set: StorySet | undefined,
  generated: ReadonlySet<string> | undefined,
  stories: readonly DomainStoryAST[],
  journeys: readonly FlowScenarioTrace[],
  structural: readonly FlowScenarioTrace[],
  filter: StorySearchFilter,
) {
  const byId = new Map<string, SourceStory>();
  const authored: SourceStory[] = [];
  const breach = filter === 'breach';
  if (set) {
    for (const group of [
      set.businessStories,
      set.domainStories,
      set.fulfillmentStories,
    ]) {
      for (const story of group) {
        byId.set(story.id, story);
        if (generated?.has(story.id)) continue;
        if (
          breach &&
          !(
            story.type === 'fulfillment_story' && story.kind === 'breach_branch'
          )
        )
          continue;
        authored.push(story);
      }
    }
  }
  // Graph-only drafts and structural previews can still be opened when no
  // source exists. A projection must never compete with its source row.
  const available = (id: string) => !byId.has(id) && !generated?.has(id);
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
  const independent = journeys.filter(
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
          !trace.journey,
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
