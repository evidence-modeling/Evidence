import {
  StorySetSchema,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
  type ReadStoryAST,
  type StorySet,
} from '@evidence/schema';
import {
  indexDomainHierarchies,
  rootedAggregateRefs,
} from '../queries/domainHierarchy.js';
import {
  compileDomainStory,
  projectAggregateStory,
  projectStandaloneDomainQuery,
} from './storySourceDomain.js';
import {
  compileFulfillmentStory,
  projectFulfillmentStory,
  projectStandaloneFulfillmentQuery,
} from './storySourceFulfillment.js';
import { copyStories, lowerCatalog } from './lowerCatalog.js';
import { isQuery, orderStories } from './storySourceQueries.js';
import { StorySourceProjectionError } from './storySourceProjectionError.js';

export { StorySourceProjectionError } from './storySourceProjectionError.js';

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

/** Remove optional keys left undefined by Zod and by execution mappings. */
function stripAbsent(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) stripAbsent(item);
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (record[key] === undefined) delete record[key];
      else stripAbsent(record[key]);
    }
  }
}

/**
 * Migration boundary for the retired classified source payload.
 * New model files enter through `applyStoryCatalog`; this adapter is retained
 * only for callers importing historical `business/domain/fulfillment` files.
 */
export function applyStorySources(
  document: DomainModelDocument,
  set: StorySet,
): void {
  if (document.storyCatalog)
    throw new Error('Cannot replace authored stories with execution indexes.');
  compileExecutionIndexes(document, StorySetSchema.parse(set));
}

/** Validate only the retired classified payload at its explicit migration boundary. */
export function legacyStorySourceIssues(set: StorySet) {
  const result = StorySetSchema.safeParse(set);
  return result.success ? [] : result.error.issues;
}

export function compileExecutionIndexes(
  document: DomainModelDocument,
  parsed: StorySet,
): void {
  const stories: DomainModelDocument['stories'] = [];
  const domainStories: NonNullable<DomainModelDocument['domainStories']> = [];
  const readStories: DomainModelDocument['readStories'] = [];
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
    if (owner) stories.push(owner);
    if (read) readStories.push(read);
  }
  const presentations = parsed.businessStories;
  stripAbsent([stories, domainStories, readStories, presentations]);
  document.stories = stories;
  document.readStories = readStories;
  if (domainStories.length) document.domainStories = domainStories;
  else delete document.domainStories;
  if (presentations.length) document.businessStories = presentations;
  else delete document.businessStories;
}

type QueryPartitioner = (
  read: ReadStoryAST,
) => Map<string | undefined, ReadStoryAST['steps']>;

function partitionQueriesByAggregate(
  document: DomainModelDocument,
): QueryPartitioner {
  const entities = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  );
  const hierarchyOf = indexDomainHierarchies(document);
  const roots = new Map<string, string>();
  for (const entity of document.entities) {
    if (entity.category !== 'context' || entity.kind !== 'domain') continue;
    for (const [id, { rootRef }] of rootedAggregateRefs(hierarchyOf(entity)))
      roots.set(id, rootRef);
  }
  return (read: ReadStoryAST) => {
    const groups = new Map<string | undefined, ReadStoryAST['steps']>();
    for (const step of read.steps) {
      const resource = entities.get(step.targetEntityRef);
      const context =
        resource?.category === 'participant'
          ? entities.get(resource.contextRef)
          : undefined;
      const root =
        context?.category === 'context' && context.kind === 'domain'
          ? (roots.get(step.targetEntityRef) ?? step.targetEntityRef)
          : undefined;
      const steps = groups.get(root);
      if (steps) steps.push(step);
      else groups.set(root, [step]);
    }
    return groups;
  };
}

/**
 * Compile the unified catalog into a transient execution index. The returned
 * partitions are never an authoring or persistence format.
 */
export function storySources(document: DomainModelDocument): StorySet {
  if (document.storyCatalog)
    return lowerCatalog(copyStories(document.storyCatalog.sources), document);
  return importExecutionIndexes(document);
}

/**
 * Migration-only fallback for pre-catalog documents and read-only compiled
 * records. New production writes must not use this reverse projection.
 */
function importExecutionIndexes(document: DomainModelDocument): StorySet {
  const queriesByOwner = new Map<
    string,
    { read: ReadStoryAST; index: number }
  >();
  const standalone: { read: ReadStoryAST; index: number }[] = [];
  for (const [index, read] of document.readStories.entries()) {
    if (read.fulfillmentStoryRef === undefined)
      standalone.push({ read, index });
    else {
      if (queriesByOwner.has(read.fulfillmentStoryRef)) {
        throw new StorySourceProjectionError(
          `Multiple query indexes for fulfillment story '${read.fulfillmentStoryRef}'.`,
          read.fulfillmentStoryRef,
          ['readStories', index, 'fulfillmentStoryRef'],
        );
      }
      queriesByOwner.set(read.fulfillmentStoryRef, { read, index });
    }
  }
  const fulfillments = document.stories.map((owner) => {
    const query = queriesByOwner.get(owner.id)?.read;
    queriesByOwner.delete(owner.id);
    return {
      sourceOrder: owner.sourceOrder,
      story: projectFulfillmentStory(owner, query),
    };
  });
  const orphan = queriesByOwner.entries().next().value;
  if (orphan) {
    const [ownerId, { index }] = orphan;
    throw new StorySourceProjectionError(
      `Missing issue index for fulfillment story '${ownerId}'.`,
      ownerId,
      ['readStories', index, 'fulfillmentStoryRef'],
    );
  }
  const domains = (document.domainStories ?? []).map((story, index) => ({
    sourceOrder: story.sourceOrder,
    story: projectAggregateStory(story, index),
  }));
  const usedIds = new Set(
    [
      ...document.stories,
      ...(document.domainStories ?? []),
      ...(document.businessStories ?? []),
      ...standalone.map(({ read }) => read),
    ].map(({ id }) => id),
  );
  let partition: QueryPartitioner | undefined;
  for (const { read, index } of standalone) {
    const { rootEntityRef } = read;
    const append = (query: ReadStoryAST, root: string | undefined) => {
      if (root === undefined)
        fulfillments.push({
          sourceOrder: query.sourceOrder,
          story: projectStandaloneFulfillmentQuery(query),
        });
      else
        domains.push({
          sourceOrder: query.sourceOrder,
          story: projectStandaloneDomainQuery(query, root),
        });
    };
    if (
      rootEntityRef !== undefined ||
      read.implicitOrigin ||
      read.steps.some(
        (step) =>
          step.sourcePosition !== undefined ||
          step.sourceDefaults !== undefined ||
          step.activity !== undefined ||
          step.scope !== undefined,
      )
    ) {
      append(read, rootEntityRef);
      continue;
    }
    const groups = (partition ??= partitionQueriesByAggregate(document))(read);
    if (groups.size < 2) {
      append(read, groups.keys().next().value);
      continue;
    }
    const localIds = new Set(read.steps.map(({ id }) => id));
    let group = 0;
    for (const [root, steps] of groups) {
      const memberIds = new Set(steps.map(({ id }) => id));
      const crossGroup = steps.find(
        ({ sourceStepRef }) =>
          sourceStepRef !== undefined &&
          localIds.has(sourceStepRef) &&
          !memberIds.has(sourceStepRef),
      );
      if (crossGroup) {
        throw new StorySourceProjectionError(
          `Query '${read.id}#${crossGroup.id}' refers to another system in the same read story; separate the systems before saving.`,
          read.id,
          [
            'readStories',
            index,
            'steps',
            read.steps.indexOf(crossGroup),
            'sourceStepRef',
          ],
        );
      }
      let id = read.id;
      if (group > 0) {
        do id = `${read.id}-queries-${++group}`;
        while (usedIds.has(id));
        usedIds.add(id);
      } else group++;
      append({ ...read, id, steps }, root);
    }
  }
  const systems: {
    domainStories: DomainStory[];
    fulfillmentStories: FulfillmentStory[];
  } = {
    domainStories: orderStories(domains),
    fulfillmentStories: orderStories(fulfillments),
  };
  // The IR can be a session draft backed by proxies. Clone JSON data without
  // exposing its mutable objects or passing the proxies to structuredClone.
  return JSON.parse(
    JSON.stringify({
      ...systems,
      businessStories: document.businessStories ?? [],
    }),
  ) as StorySet;
}
