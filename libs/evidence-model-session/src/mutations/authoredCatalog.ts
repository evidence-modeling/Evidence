import { current, isDraft } from 'immer';
import {
  applyStoryCatalog,
  isGeneratedStoryComposition,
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

/** Calls and custom presentations must be edited together with their owners.
 * Only an automatic composition can be pruned by the cascade. */
export function needsCatalogDeletion(
  document: DomainModelDocument,
  id: string,
) {
  const source = document.stories.find((story) => story.id === id);
  if (!source) return false;
  if (
    source.composition ||
    !source.scenes.some((scene) =>
      scene.steps.some(
        (step) => step.kind === 'operation' && step.operation.action !== 'read',
      ),
    )
  )
    return true;
  return document.stories.some(
    (story) =>
      story.scenes.some((scene) =>
        scene.steps.some(
          (step) => step.kind === 'reference' && step.storyRef === id,
        ),
      ) && !isGeneratedStoryComposition(document, story),
  );
}
