import {
  StoryCatalogSchema,
  type DomainModelDocument,
  type Story,
} from '@evidence/schema';
import { assertAuthoredStoryLinks } from './operationFacts.js';
import { copyStories } from './copyStories.js';
export { migrateStorySet } from './migrateStories.js';

export function applyStoryCatalog(
  document: DomainModelDocument,
  stories: readonly Story[],
) {
  const next = copyStories(StoryCatalogSchema.parse(stories));
  assertAuthoredStoryLinks({ ...document, stories: next });
  document.stories = next;
}

/** Return an editable, detached copy, including opaque JSON inside steps. */
export function authoredStories(document: DomainModelDocument): Story[] {
  return copyStories(document.stories);
}
