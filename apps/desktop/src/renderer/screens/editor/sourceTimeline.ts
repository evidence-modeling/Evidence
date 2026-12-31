import {
  projectStoryFacts,
  storyProjectionStepKey,
  uniqueMatch,
  occurrenceScene,
  type StoryScene,
} from '@evidence/model-core';
import {
  expectedStoryRejectionStatus,
  groupDefinedBy,
  isEvidenceEntity,
} from '@evidence/schema';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { SourceLine, SourceStories } from './useSourceStories';

type Operation = NonNullable<SourceLine['operation']>;
type TimelineState = Pick<EditorSessionState, 'flows' | 'graph' | 'document'>;

export function sourceTimeline(
  { current, lines }: Pick<SourceStories, 'current' | 'lines'>,
  state: TimelineState,
): ReadonlyMap<string, StoryScene> {
  const result = new Map<string, StoryScene>();
  if (!current || current.composition?.status === 'NEEDS_REBIND') return result;
  const flow = uniqueMatch(
    state.flows.filter(({ flowId }) => flowId === current.id),
  );
  if (!flow || flow.source === 'structural') return result;
  const steps = flow.steps.filter(
    (step) => !expectedStoryRejectionStatus({ expect: step.derivedAssertions }),
  );
  const { scenes } = projectStoryFacts(
    steps.length === flow.steps.length ? flow : { ...flow, steps },
    state.document,
    true,
  );
  const byKey = groupDefinedBy(scenes, storyProjectionStepKey);
  const byIndex = new Map<number, Operation>();
  const byRef = new Map<string, Operation>();
  for (const { key, operation, draft } of lines) {
    if (draft?.kind === 'operation' && !expectedStoryRejectionStatus(draft)) {
      const scene = uniqueMatch(byKey.get(key));
      if (
        scene?.storyId === current.id &&
        scene.stepId === draft.id &&
        scene.activity.workObject.entityId === draft.objectRef &&
        isEvidenceEntity(state.graph.getEntity(draft.objectRef))
      )
        result.set(key, scene);
      continue;
    }
    if (!operation || !operation.canOmit) continue;
    const { row } = operation;
    const scene = uniqueMatch(byKey.get(row.ref));
    if (
      !scene ||
      scene.storyId !== row.storyId ||
      scene.stepId !== row.stepId ||
      scene.activity.workObject.entityId !== row.entityRef ||
      !isEvidenceEntity(state.graph.getEntity(row.entityRef))
    )
      continue;
    result.set(key, scene);
    byIndex.set(scene.stepIndex, operation);
    byRef.set(row.ref, operation);
  }
  for (const { key, operation } of lines) {
    const scene = result.get(key);
    if (scene && operation)
      result.set(key, occurrenceScene(scene, operation, byIndex, byRef));
  }
  return result;
}
