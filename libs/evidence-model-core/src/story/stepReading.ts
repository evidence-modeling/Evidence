import {
  storyActivityText,
  type Story,
  type StoryContent,
} from '@evidence/schema';
import type { StoryProjection } from './types.js';
import type { StoryExecutionRow } from './executionRow.js';
import type {
  OperationCall,
  OperationIndex,
  StoryTimelineEntry,
} from './operationCalls.js';

type Narrative = Extract<StoryContent, { kind: 'narrative' }>;
type RoleName = (roleRef: string) => string | undefined;

export function narrativeText(
  { text, activity }: Narrative,
  cast: Story['cast'],
  roleName?: RoleName,
) {
  if (
    !roleName ||
    !cast?.length ||
    !activity ||
    text !== storyActivityText(activity)
  )
    return text;
  const replace = (name: string) => {
    let role: string | undefined;
    for (const person of cast) {
      if (person.name !== name) continue;
      if (role !== undefined) return name;
      role = person.roleRef;
    }
    return (role && roleName(role)) ?? name;
  };
  return storyActivityText({
    ...activity,
    actor: replace(activity.actor),
    recipient: activity.recipient && replace(activity.recipient),
  });
}

export function sourceReading(
  story: Story | undefined,
  included?: ReadonlySet<string>,
  roleName?: RoleName,
): StoryProjection['reading'] {
  if (!story) return;
  const reading: NonNullable<StoryProjection['reading']>[number][] = [];
  // A partial occurrence includes the opening and the prose after each
  // retained operation, not the prose belonging to the omitted suffix.
  let keep = true;
  for (const scene of story.scenes) {
    for (const step of scene.steps) {
      const { id, group, annotation } = step;
      if (step.kind !== 'narrative') keep = !included || included.has(id);
      if (!keep || step.kind === 'reference') continue;
      reading.push({
        id,
        ...(step.kind === 'narrative' && {
          text: narrativeText(step, story.cast, roleName),
        }),
        ...(group && { group }),
        ...(annotation && { annotation }),
      });
    }
  }
  return reading;
}

// Lineage expansion happens after reference expansion. Keep the caller's prose
// in place and insert prerequisites before its opening or delegates at the slot.
export function withLineageReading(
  index: OperationIndex,
  calls: readonly OperationCall[],
  timeline: readonly StoryTimelineEntry[],
  rows: readonly StoryExecutionRow[],
  graph: boolean,
) {
  const inherited = rows.filter(
    (row) => row.lineage && row.lineage.origin !== 'local',
  );
  if (!inherited.length) return timeline;
  const main = graph && (calls.find((call) => call.composition) ?? calls[0]);
  const byCall = new Map(calls.map((call) => [call.reference.id, call]));
  const positions = new Map(timeline.map(({ id }, i) => [id, i]));
  const openings = new Map<number, StoryTimelineEntry[]>();
  const slots = new Map<number, StoryTimelineEntry[]>();
  const lines = new Map<StoryExecutionRow, StoryTimelineEntry[]>();
  const occurrences = Map.groupBy(inherited, (row) => {
    const ref = row.lineage!.ref;
    return `${row.sceneId}/${ref.slice(0, ref.indexOf('#'))}`;
  });
  for (const [key, occurrence] of occurrences) {
    const first = occurrence[0]!;
    const story = index.lookup(first.storyId);
    const byStep = new Map(occurrence.map((row) => [row.stepId, row]));
    const reading = sourceReading(story, new Set(byStep.keys()), (role) => {
      for (const { lineage } of occurrence) {
        if (lineage!.actorRef === role)
          return lineage!.actorInstanceName ?? index.nodes.get(role)?.label;
        if (lineage!.targetActorRef === role)
          return lineage!.recipientInstanceName ?? index.nodes.get(role)?.label;
      }
      return undefined;
    })!;
    let anchor = first;
    for (const line of reading) {
      if (line.text === undefined) anchor = byStep.get(line.id)!;
      const items = lines.get(anchor) ?? [];
      items.push({
        ...line,
        id: line.text === undefined ? anchor.alias : `${key}/${line.id}`,
        stepId: line.id,
        storyId: story.id,
        title: anchor.title,
        sectionId: anchor.sectionId,
        path: [...anchor.path, line.id],
      });
      lines.set(anchor, items);
    }
  }
  for (const row of inherited) {
    const call = main || byCall.get(row.sceneId);
    if (!call) continue;
    const frame = row.lineage!.callStack?.[0];
    const slot =
      frame?.parentStoryId === call.source.id
        ? positions.get(`${call.reference.id}#${frame.slotStepId}`)
        : undefined;
    const at = slot ?? call.timelineStart;
    const target = slot === undefined ? openings : slots;
    const block = target.get(at) ?? [];
    block.push(...lines.get(row)!);
    target.set(at, block);
  }
  const result: StoryTimelineEntry[] = [];
  for (const [i, item] of timeline.entries()) {
    const opening = openings.get(i);
    if (opening) result.push(...opening);
    const replacement = slots.get(i);
    if (replacement) result.push(...replacement);
    else result.push(item);
  }
  return result;
}
