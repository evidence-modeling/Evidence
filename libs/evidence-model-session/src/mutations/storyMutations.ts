import { fail } from './guards.js';
import {
  deleteStoryWithCascadeMutator,
  type StoryDeleteOptions,
} from './storyCascadeGc.js';
import { assertValidDomainModel } from '@evidence/model-core';
import {
  DomainStoryASTSchema,
  type DomainModelDocument,
  type DomainStoryAST,
  type StoryForkAnchor,
} from '@evidence/schema';

/** A business story and its optional journey are two views of one source. */
export function removeBusinessStory(draft: DomainModelDocument, id: string) {
  const business = draft.businessStories;
  if (!business?.some((story) => story.id === id)) return false;
  draft.businessStories = business.filter((story) => story.id !== id);
  draft.journeys = draft.journeys.filter((journey) => journey.id !== id);
  return true;
}

export function deleteJourney(draft: DomainModelDocument, id: string): void {
  if (!draft.journeys.some((journey) => journey.id === id))
    fail('journey.notFound', `Unknown journey '${id}'`, [], {
      kind: 'journey',
      reference: id,
    });
  if (!removeBusinessStory(draft, id))
    draft.journeys = draft.journeys.filter((journey) => journey.id !== id);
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
  const stories = [...draft.stories, DomainStoryASTSchema.parse(input)];
  assertValidDomainModel({ ...draft, stories });
  draft.stories = stories;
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
