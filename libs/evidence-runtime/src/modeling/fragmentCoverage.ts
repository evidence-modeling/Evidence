import { type FlowScenarioTrace, type StoryIndex } from '@evidence/model-core';

function* completeAuthoredJourneys(index: StoryIndex) {
  const available = new Set<string>();
  for (const { id, composition } of index.graph.document.stories)
    if (composition && composition.status !== 'NEEDS_REBIND') available.add(id);
  for (const flow of index.flows)
    if (
      flow.journey &&
      flow.source === 'authored' &&
      !flow.fragment &&
      available.has(flow.flowId)
    )
      yield flow;
}

function visitAuthoredSteps(
  flow: FlowScenarioTrace,
  visit: (storyId: string, stepId: string) => void,
) {
  for (const { storyId, stepId, callStack } of flow.steps) {
    visit(storyId, stepId);
    // The returned evidence replaces the authored slot in the trace.
    if (callStack)
      for (const { parentStoryId, slotStepId } of callStack)
        visit(parentStoryId, slotStepId);
  }
}

/** Find bound authored journeys that each exercise every local step. */
export function coveringAuthoredJourneys(
  index: StoryIndex | undefined,
  fragmentId: string,
): string[] {
  const covering: string[] = [];
  if (!index) return covering;
  const story = index.graph.document.stories.find(
    ({ id }) => id === fragmentId,
  );
  if (!story) return covering;
  for (const flow of completeAuthoredJourneys(index)) {
    const reached = new Set<string>();
    visitAuthoredSteps(flow, (storyId, stepId) => {
      if (storyId === fragmentId) reached.add(stepId);
    });
    if (
      story.scenes.every(({ steps }) =>
        steps.every(({ id }) => reached.has(id)),
      )
    )
      covering.push(flow.flowId);
  }
  return covering;
}

/** A complete expanded journey can stand in for a fragment's standalone replay. */
export function fragmentCoverage(
  index: StoryIndex | undefined,
  journeyIds?: ReadonlySet<string>,
) {
  const examples = new Map<string, string | undefined>();
  if (!index) return examples;
  for (const flow of index.flows)
    if (flow.fragment) examples.set(flow.flowId, undefined);
  if (!examples.size) return examples;

  const authored = new Map(
    index.graph.document.stories.map((story) => [story.id, story]),
  );
  for (const flow of completeAuthoredJourneys(index)) {
    if (journeyIds && !journeyIds.has(flow.flowId)) continue;
    const reached = new Map<string, Set<string>>();
    visitAuthoredSteps(flow, (storyId, stepId) => {
      if (!examples.has(storyId) || examples.get(storyId)) return;
      let seen = reached.get(storyId);
      if (!seen) reached.set(storyId, (seen = new Set()));
      seen.add(stepId);
    });
    for (const [storyId, seen] of reached) {
      // The expanded trace already validates effective prerequisites, which
      // can differ from the standalone lineage. Require every local step.
      if (
        authored
          .get(storyId)
          ?.scenes.every(({ steps }) => steps.every(({ id }) => seen.has(id)))
      )
        examples.set(storyId, flow.flowId);
    }
  }
  return examples;
}
