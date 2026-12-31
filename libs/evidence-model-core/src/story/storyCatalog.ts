import {
  StoryCatalogSchema,
  type DomainModelDocument,
  type Story,
} from '@evidence/schema';
import { installStories } from './storySources.js';
import { copyStories } from './lowerCatalog.js';
export { compileStoryCatalog } from './lowerCatalog.js';
export { migrateStorySet } from './migrateStories.js';

export function applyStoryCatalog(
  document: DomainModelDocument,
  stories: readonly Story[],
) {
  installStories(document, copyStories(StoryCatalogSchema.parse(stories)));
}

/** Return an editable, detached copy, including opaque JSON inside steps. */
export function authoredStories(document: DomainModelDocument): Story[] {
  return copyStories(document.stories);
}
