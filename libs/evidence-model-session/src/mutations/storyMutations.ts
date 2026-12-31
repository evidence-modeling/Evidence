import { fail } from './guards.js';
import {
  deleteStoryWithCascadeMutator,
  type StoryDeleteOptions,
} from './storyCascadeGc.js';
import { assertValidDomainModel } from '@evidence/model-core';
import { readCatalog, saveCatalog } from './authoredCatalog.js';
import {
  DomainStoryASTSchema,
  type DomainModelDocument,
  type DomainStoryAST,
  type StoryForkAnchor,
} from '@evidence/schema';

export function removeBusinessStory(draft: DomainModelDocument, id: string) {
  const business = draft.businessStories;
  if (!business) return false;
  const index = business.findIndex((story) => story.id === id);
  if (index < 0) return false;
  if (draft.storyCatalog) {
    saveCatalog(
      draft,
      readCatalog(draft).filter((story) => story.id !== id),
    );
  } else if (business.length === 1) delete draft.businessStories;
  else business.splice(index, 1);
  return true;
}

export function deleteJourney(draft: DomainModelDocument, id: string): void {
  if (
    !draft.businessStories?.some((story) => story.id === id && story.assembly)
  )
    fail('journey.notFound', `Unknown journey '${id}'`, [], {
      kind: 'journey',
      reference: id,
    });
  removeBusinessStory(draft, id);
}

export function requireStory(
  model: DomainModelDocument,
  id: string,
): DomainStoryAST {
  const story = model.stories.find((item) => item.id === id);
  if (!story)
    fail('story.notFound', `Unknown story '${id}'`, [], {
      kind: 'story',
      reference: id,
    });
  return story;
}

export function createStory(
  draft: DomainModelDocument,
  input: DomainStoryAST,
): void {
  const parsed = DomainStoryASTSchema.parse(input);
  const candidate = { ...draft };
  if (draft.storyCatalog) {
    // Import just the new host input, never the existing compiled stories.
    const additions = readCatalog({
      ...draft,
      storyCatalog: undefined,
      stories: [parsed],
      readStories: [],
      domainStories: [],
      businessStories: [],
    });
    saveCatalog(candidate, [...readCatalog(draft), ...additions]);
  } else candidate.stories = [...draft.stories, parsed];
  assertValidDomainModel(candidate);
  Object.assign(draft, candidate);
}

export function forkStory(
  draft: DomainModelDocument,
  input: Omit<DomainStoryAST, 'type' | 'kind' | 'forkedFrom'> & {
    forkedFrom: StoryForkAnchor;
  },
): void {
  createStory(draft, {
    ...input,
    type: 'story',
    kind: 'breach_branch',
  });
}
export function deleteStory(
  draft: DomainModelDocument,
  storyId: string,
  options?: StoryDeleteOptions,
): void {
  deleteStoryWithCascadeMutator(draft, storyId, options);
}
