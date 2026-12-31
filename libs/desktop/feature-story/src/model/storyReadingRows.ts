import type {
  StoryExecutionPlan,
  StoryExecutionRow,
} from '@evidence/model-core';

import { canonicalStepRef, type StoryContent } from '@evidence/schema';

type Draft = {
  draft: StoryContent;
  text: string;
  title: string;
  sectionId: string;
  id: string;
};
type Narrative = StoryExecutionPlan['timeline'][number] & { text: string };

/** Interleave prose at the authored call sites, including nested prose and
 * calls whose prerequisites precede their first visible operation. */
export function* storyReadingRows(
  plan: StoryExecutionPlan,
): Generator<StoryExecutionRow | Narrative | Draft> {
  const { rows, timeline } = plan;
  if (!rows.length && plan.diagnostics.length) {
    // An invalid or unbound draft has source locations but no executable calls.
    for (const scene of plan.source.scenes)
      for (const draft of scene.steps) {
        yield {
          draft,
          sectionId: scene.id,
          title: scene.title,
          id:
            draft.kind === 'operation'
              ? canonicalStepRef(plan.storyId, draft.id)
              : draft.id,
          text:
            draft.kind === 'narrative'
              ? draft.text
              : draft.kind === 'reference'
                ? draft.storyRef
                : draft.activity,
        };
      }
    return;
  }
  if (!timeline.some((entry) => entry.text !== undefined)) {
    yield* rows;
    return;
  }
  const last = new Map<string, number>();
  for (const [i, row] of rows.entries()) last.set(row.sceneId, i);
  let cursor = 0;
  for (const entry of timeline) {
    if (entry.text !== undefined) yield { ...entry, text: entry.text };
    else {
      const through = last.get(entry.id);
      if (through !== undefined)
        while (cursor <= through) yield rows[cursor++]!;
    }
  }
  while (cursor < rows.length) yield rows[cursor++]!;
}
