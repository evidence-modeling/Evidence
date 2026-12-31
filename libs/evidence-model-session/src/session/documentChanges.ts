import {
  equalJsonData,
  type Assumption,
  type DomainModelDocument,
} from '@evidence/schema';

import type { EntityIdentity } from '../mutations/entityMutations.js';
import { storyUsers } from './storySnapshot.js';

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
}

function objectsById(document: DomainModelDocument) {
  const objects = [
    ...document.entities,
    ...document.relationships,
    ...document.rules,
    ...document.stories,
    ...(document.assumptions ?? []),
    ...(document.disputes ?? []),
  ];
  const index = new Map<string, (typeof objects)[number]>();
  for (const item of objects) index.set(item.id, item);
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
    };
  const previous = objectsById(before);
  const next = objectsById(after);
  const affectedIds = new Set<string>();
  const createdIds: string[] = [];
  for (const id of new Set([...previous.keys(), ...next.keys()])) {
    const left = previous.get(id);
    const right = next.get(id);
    if (equalJsonData(left, right)) continue;
    affectedIds.add(id);
    if (!left) createdIds.push(id);
    for (const item of [left, right]) {
      if (item?.type === 'relationship') {
        affectedIds.add(item.sourceRef);
        affectedIds.add(item.targetRef);
      }
    }
  }
  const newIds = new Set(createdIds);
  const createdEntities: EntityIdentity[] = after.entities
    .filter(({ id }) => newIds.has(id))
    .map(({ id, key }) => ({ id, key }));
  const addedStoryIds: string[] = [];
  const modifiedStoryIds: string[] = [];
  // Transactions identify edited objects; checkpoints also identify the
  // authored stories whose rehearsal changed through a reference.
  const affectedStories =
    affectedIds.size && after.stories.length
      ? storyUsers(after, affectedIds)
      : affectedIds;
  for (const { id } of after.stories) {
    if (newIds.has(id)) addedStoryIds.push(id);
    else if (affectedStories.has(id)) modifiedStoryIds.push(id);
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
  };
}
