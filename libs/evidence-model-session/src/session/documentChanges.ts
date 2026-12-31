import {
  equalJsonData,
  type Assumption,
  type DomainModelDocument,
} from '@evidence/schema';

import { authoredStories } from '@evidence/model-core';
import type { EntityIdentity } from '../mutations/entityMutations.js';
import { storyUsers } from '../mutations/authoredCatalog.js';

export interface DocumentChanges {
  assumptionDelta: {
    id: string;
    before: Assumption['status'] | undefined;
    after: Assumption['status'];
    choice: Assumption['currentChoice'];
  }[];
  affectedIds: string[];
  createdIds: string[];
  createdEntities: EntityIdentity[];
  addedStoryIds: string[];
  modifiedStoryIds: string[];
  addedJourneyIds: string[];
  modifiedJourneyIds: string[];
}

function objectsById(document: DomainModelDocument, bySource: boolean) {
  const objects = [
    ...document.entities,
    ...document.relationships,
    ...document.rules,
    ...(bySource
      ? (document.storyCatalog?.sources ?? authoredStories(document))
      : [
          ...document.stories,
          ...document.readStories,
          ...(document.domainStories ?? []),
          ...(document.businessStories ?? []),
        ]),
    ...(document.assumptions ?? []),
    ...(document.disputes ?? []),
  ];
  type ModelObject = (typeof objects)[number];
  const index = new Map<string, ModelObject | ModelObject[]>();
  for (const item of objects) {
    // A source may compile to multiple execution records under the same ID.
    const previous = index.get(item.id);
    if (Array.isArray(previous)) previous.push(item);
    else index.set(item.id, previous ? [previous, item] : item);
  }
  return index;
}

/** Array shifts and IPC copies preserve object identity by ID and JSON value. */
export function documentChanges(
  before: DomainModelDocument,
  after: DomainModelDocument,
): DocumentChanges {
  if (before === after)
    return {
      assumptionDelta: [],
      affectedIds: [],
      createdIds: [],
      createdEntities: [],
      addedStoryIds: [],
      modifiedStoryIds: [],
      addedJourneyIds: [],
      modifiedJourneyIds: [],
    };
  const bySource = !!(before.storyCatalog || after.storyCatalog);
  const previous = objectsById(before, bySource);
  const next = objectsById(after, bySource);
  const affectedIds = new Set<string>();
  const createdIds: string[] = [];
  for (const id of new Set([...previous.keys(), ...next.keys()])) {
    const left = previous.get(id);
    const right = next.get(id);
    if (equalJsonData(left, right)) continue;
    affectedIds.add(id);
    if (!left) createdIds.push(id);
    for (const items of [left, right]) {
      for (const item of Array.isArray(items) ? items : [items]) {
        if (item?.type === 'relationship') {
          affectedIds.add(item.sourceRef);
          affectedIds.add(item.targetRef);
        }
      }
    }
  }
  const newIds = new Set(createdIds);
  const createdEntities: EntityIdentity[] = after.entities
    .filter(({ id }) => newIds.has(id))
    .map(({ id, key }) => ({ id, key }));
  const addedStoryIds: string[] = [];
  const modifiedStoryIds: string[] = [];
  const addedJourneyIds: string[] = [];
  const modifiedJourneyIds: string[] = [];
  // Transactions identify edited objects; checkpoints also identify the
  // authored stories whose rehearsal changed through a reference.
  const affectedStories =
    affectedIds.size && (after.storyCatalog || after.businessStories?.length)
      ? storyUsers(after, affectedIds)
      : affectedIds;
  const recordStory = (id: string) => {
    if (newIds.has(id)) addedStoryIds.push(id);
    else if (affectedStories.has(id)) modifiedStoryIds.push(id);
  };
  if (after.storyCatalog) {
    for (const { id } of after.storyCatalog.sources) recordStory(id);
  } else {
    for (const story of after.stories) recordStory(story.id);
    for (const story of after.domainStories ?? []) recordStory(story.id);
    for (const story of after.readStories)
      if (!story.fulfillmentStoryRef) recordStory(story.id);
    for (const story of after.businessStories ?? []) recordStory(story.id);
  }
  for (const { id, assembly } of after.businessStories ?? []) {
    if (!assembly) continue;
    if (newIds.has(id)) addedJourneyIds.push(id);
    else if (affectedStories.has(id)) modifiedJourneyIds.push(id);
  }
  const assumptions = new Map(
    (before.assumptions ?? []).map((item) => [item.id, item]),
  );
  const assumptionDelta = (after.assumptions ?? []).flatMap((item) => {
    const prior = assumptions.get(item.id);
    return equalJsonData(prior, item)
      ? []
      : [
          {
            id: item.id,
            before: prior?.status,
            after: item.status,
            choice: item.currentChoice,
          },
        ];
  });
  return {
    assumptionDelta,
    affectedIds: [...affectedIds],
    createdIds,
    createdEntities,
    addedStoryIds,
    modifiedStoryIds,
    addedJourneyIds,
    modifiedJourneyIds,
  };
}
