import { current, isDraft } from 'immer';
import {
  applyStoryCatalog,
  isGeneratedStoryComposition,
  storyExecutionIndex,
  authoredStories,
} from '@evidence/model-core';
import { type DomainModelDocument, type Story } from '@evidence/schema';
import { withCatalogErrors } from '../session/storySnapshot.js';

// Override expansion clones JSON values. Never give structuredClone an Immer proxy.
export function readCatalog(document: DomainModelDocument) {
  return withCatalogErrors(() =>
    authoredStories(isDraft(document) ? current(document) : document),
  );
}

export function saveCatalog(document: DomainModelDocument, stories: Story[]) {
  withCatalogErrors(() => applyStoryCatalog(document, stories));
}

/** IR recycling cannot remove a generated instance independently or rewrite
 * a source whose callers survive only in the unflattened layout. */
export function needsCatalogDeletion(
  document: DomainModelDocument,
  id: string,
) {
  const { businessStories, generated } = storyExecutionIndex(document);
  if (businessStories.some((s) => s.id === id) || generated.includes(id))
    return true;
  return document.stories.some((s) => {
    if (
      !s.scenes.some((scene) =>
        scene.steps.some(
          (step) => step.kind === 'reference' && step.storyRef === id,
        ),
      )
    )
      return false;
    const owner = s.composition && businessStories.find((b) => b.id === s.id);
    return !owner || !isGeneratedStoryComposition(document, owner);
  });
}
