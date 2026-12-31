import {
  assertStoryExecutionLinks,
  type AggregateStory,
  type BusinessStory,
  type DomainModelDocument,
  type DomainStoryAST,
  type ReadStoryAST,
  type Story,
  type StorySet,
} from '@evidence/schema';
import { compileDomainStory } from './storySourceDomain.js';
import { compileFulfillmentStory } from './storySourceFulfillment.js';
import { copyStories, lowerCatalog } from './lowerCatalog.js';
import { isQuery } from './storySourceQueries.js';

export { StorySourceProjectionError } from './storySourceProjectionError.js';
export {
  applyStorySources,
  migrateExecutionStories,
} from './migrateStories.js';

export interface StoryExecutionIndex {
  readonly sources: StorySet;
  readonly issueStories: DomainStoryAST[];
  readonly domainStories: AggregateStory[];
  readonly readStories: ReadStoryAST[];
  readonly businessStories: BusinessStory[];
  readonly generated: string[];
}

/** Preserve source order only when the execution partition would change it. */
function partitionIsInterleaved<T>(
  stories: T[],
  isIndexed: (story: T) => boolean,
) {
  let seenIndexed = false;
  for (const story of stories) {
    if (isIndexed(story)) seenIndexed = true;
    else if (seenIndexed) return true;
  }
  return false;
}

/** The compiler owns this graph. Do not let a consumer poison a shared index. */
function freezeIndex(value: unknown): void {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (record[key] === undefined) delete record[key];
    else freezeIndex(record[key]);
  }
  Object.freeze(record);
}

function generatedIds(stories: readonly Story[], compiled: StorySet) {
  const ids = new Set(stories.map(({ id }) => id));
  const generated: string[] = [];
  for (const group of [
    compiled.businessStories,
    compiled.domainStories,
    compiled.fulfillmentStories,
  ])
    for (const { id } of group) if (!ids.has(id)) generated.push(id);
  return generated;
}

function buildIndex(
  document: DomainModelDocument,
  stories: Story[],
): StoryExecutionIndex {
  const parsed = lowerCatalog(copyStories(stories), document);
  const issueStories: DomainStoryAST[] = [];
  const domainStories: AggregateStory[] = [];
  const readStories: ReadStoryAST[] = [];
  const orderDomains = partitionIsInterleaved(
    parsed.domainStories,
    (story) => story.origin !== undefined && story.steps.every(isQuery),
  );
  const orderFulfillment = partitionIsInterleaved(
    parsed.fulfillmentStories,
    (story) => story.steps.every(isQuery),
  );
  for (const [index, source] of parsed.domainStories.entries()) {
    const compiled = compileDomainStory(
      source,
      orderDomains ? index + 1 : undefined,
    );
    if (compiled.type === 'read_story') readStories.push(compiled);
    else domainStories.push(compiled);
  }
  for (const [index, source] of parsed.fulfillmentStories.entries()) {
    const { owner, read } = compileFulfillmentStory(
      source,
      orderFulfillment ? index + 1 : undefined,
    );
    if (owner) issueStories.push(owner);
    if (read) readStories.push(read);
  }
  const index = {
    sources: parsed,
    issueStories,
    domainStories,
    readStories,
    businessStories: parsed.businessStories,
    generated: generatedIds(stories, parsed),
  };
  freezeIndex(index);
  return index;
}

interface CachedIndex {
  index: StoryExecutionIndex;
  signature?: string;
}
const cache = new WeakMap<DomainModelDocument, CachedIndex>();

function deeplyFrozen(value: unknown): boolean {
  return (
    !value ||
    typeof value !== 'object' ||
    (Object.isFrozen(value) && Object.values(value).every(deeplyFrozen))
  );
}

/** Immer snapshots can reuse by identity. Mutable drafts and plain JSON may
 * change in place, including nested overrides and aggregate ownership. */
function signature(document: DomainModelDocument) {
  return document.stories.length
    ? JSON.stringify([
        document.stories,
        document.entities,
        document.relationships,
      ])
    : '';
}

function remember(
  document: DomainModelDocument,
  index: StoryExecutionIndex,
  key?: string,
) {
  const immutable =
    Object.isFrozen(document) &&
    deeplyFrozen(document.stories) &&
    deeplyFrozen(document.entities) &&
    deeplyFrozen(document.relationships);
  cache.set(document, {
    index,
    signature: immutable ? undefined : (key ?? signature(document)),
  });
}

/** A transient read-only view. No index or cache key is stored on the document. */
export function storyExecutionIndex(
  document: DomainModelDocument,
): StoryExecutionIndex {
  const previous = cache.get(document);
  if (previous && previous.signature === undefined) return previous.index;
  const key = previous && signature(document);
  if (previous && key === previous.signature) {
    // Editor snapshots can become immutable after initial validation.
    if (Object.isFrozen(document)) remember(document, previous.index, key);
    return previous.index;
  }
  const index = buildIndex(document, document.stories);
  remember(document, index, key);
  return index;
}

/** Validate a replacement before publishing either the source or its index. */
export function installStories(
  document: DomainModelDocument,
  stories: Story[],
) {
  const index = buildIndex(document, stories);
  assertStoryExecutionLinks(index.sources);
  document.stories = stories;
  remember(document, index);
}

/** Independent copy for callers preparing an execution variant. */
export function storySources(document: DomainModelDocument): StorySet {
  return structuredClone(storyExecutionIndex(document).sources);
}
