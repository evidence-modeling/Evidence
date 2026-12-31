import { migrateStorySet, selectStoryPlans } from '@evidence/model-core';
import type { DomainModelDocument, StorySet } from '@evidence/schema';

/** Import the old navigation fixtures with real operation targets. */
export function readingPlans(model: DomainModelDocument, set: StorySet) {
  model.stories = migrateStorySet(set);
  const contract = model.entities.find((e) => e.category === 'evidence')!;
  const participant = model.entities.find((e) => e.category === 'participant')!;
  for (const story of model.stories) {
    for (const scene of story.scenes)
      for (const step of scene.steps) {
        if (step.kind !== 'operation') continue;
        const id = step.objectRef;
        const existing = model.entities.find((entity) => entity.id === id);
        if (existing && 'contextRef' in existing)
          story.contextRef = existing.contextRef;
        else if (story.contextRef)
          model.entities.push({
            ...(story.rootEntityRef ? participant : contract),
            id,
            contextRef: story.contextRef,
          });
      }
  }
  return selectStoryPlans(model);
}
