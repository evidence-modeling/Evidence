import type { StoryActSummary, StoryScene } from '@evidence/model-core';
import type { Storytelling } from '@evidence/schema';

interface Sentence {
  key: string;
  text: string;
  group?: string;
  annotation?: string;
  scene?: StoryScene;
  /** The exact act occurrence this activity opens or follows. */
  anchorScene?: StoryScene;
}

export interface StorySentenceFocus {
  flowId: string;
  stepRef?: string;
  text: string;
}

function narrativeIndex(scope: Storytelling, prefix: string) {
  const after = new Map<string | undefined, Sentence[]>();
  for (const item of scope.activities ?? []) {
    const at = after.get(item.afterStepId) ?? [];
    at.push({
      key: `activity:${prefix}:${item.id}`,
      text: `${item.actor}${item.recipient ? `向${item.recipient}` : ''}${item.activity}${item.workObject}`,
      group: item.group,
      annotation: item.annotation,
    });
    after.set(item.afterStepId, at);
  }
  const notes = new Map(scope.steps?.map((note) => [note.stepId, note]));
  return { after, notes };
}

export function narrativeLines(
  scenes: readonly StoryScene[],
  scope: Storytelling,
  acts?: readonly StoryActSummary[],
) {
  const lines: Sentence[] = [];
  const root = narrativeIndex(scope, '');
  const byStep = new Map<number, typeof root>();
  for (const act of acts ?? []) {
    if (!act.storytelling) continue;
    const index = narrativeIndex(act.storytelling, act.actKey);
    for (const step of act.stepIndexes) byStep.set(step, index);
  }
  for (const scene of scenes) {
    const { after, notes } = byStep.get(scene.stepIndex) ?? root;
    const opening = after.get(undefined);
    if (opening) {
      for (const line of opening) lines.push({ ...line, anchorScene: scene });
      after.delete(undefined);
    }
    lines.push({
      key: `step:${scene.stepIndex}`,
      scene,
      text: scene.narrative.prose,
      ...notes.get(scene.stepId),
    });
    const following = after.get(scene.stepId);
    if (following) {
      for (const line of following) lines.push({ ...line, anchorScene: scene });
      after.delete(scene.stepId);
    }
  }
  return lines;
}
