import { fail } from './guards.js';
import {
  deleteStoryWithCascadeMutator,
  type StoryDeleteOptions,
} from './storyCascadeGc.js';
import {
  assertValidDomainModel,
  storyExecutionIndex,
} from '@evidence/model-core';
import { saveCatalog } from './authoredCatalog.js';
import {
  type Story,
  type DomainModelDocument,
  type DomainStoryAST,
  type StoryForkAnchor,
} from '@evidence/schema';

export function requireStory(
  model: DomainModelDocument,
  id: string,
): DomainStoryAST {
  const story = storyExecutionIndex(model).issueStories.find(
    (item) => item.id === id,
  );
  if (!story)
    fail('story.notFound', `Unknown story '${id}'`, [], {
      kind: 'story',
      reference: id,
    });
  return story;
}

export function createStory(draft: DomainModelDocument, input: Story): void {
  const candidate = { ...draft };
  saveCatalog(candidate, [...draft.stories, input]);
  assertValidDomainModel(candidate);
  draft.stories = candidate.stories;
}

export function forkStory(
  draft: DomainModelDocument,
  input: Omit<Story, 'type' | 'kind' | 'forkedFrom'> & {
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
