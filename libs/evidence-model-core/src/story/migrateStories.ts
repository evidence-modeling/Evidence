import {
  StoryCatalogSchema,
  StorySetSchema,
  storyOperation,
  type AggregateStory,
  type BusinessStory,
  type DomainModelDocument,
  type DomainStory,
  type DomainStoryAST,
  type FulfillmentStory,
  type OperationStep,
  type ReadStoryAST,
  type Story,
  type StorySet,
} from '@evidence/schema';
import {
  indexDomainHierarchies,
  rootedAggregateRefs,
} from '../queries/domainHierarchy.js';
import {
  projectAggregateStory,
  projectStandaloneDomainQuery,
} from './storySourceDomain.js';
import {
  projectFulfillmentStory,
  projectStandaloneFulfillmentQuery,
} from './storySourceFulfillment.js';
import { orderStories } from './storySourceQueries.js';
import { StorySourceProjectionError } from './storySourceProjectionError.js';
import { copyStories } from './lowerCatalog.js';

type System = (
  | StorySet['domainStories']
  | StorySet['fulfillmentStories']
)[number];

function operationSource(step: System['steps'][number]): OperationStep {
  const { operation, ...fields } = step;
  const common = {
    kind: 'operation' as const,
    operation: storyOperation(operation),
  };
  if ('entityRef' in fields) {
    const { entityRef, ...data } = fields;
    return { ...data, ...common, objectRef: entityRef } as OperationStep;
  }
  const { evidenceRef, ...data } = fields;
  return { ...data, ...common, objectRef: evidenceRef } as OperationStep;
}

function leafSource({ steps, ...story }: System): Story {
  return {
    ...story,
    type: 'story',
    scenes: [
      { id: 'main', title: story.title, steps: steps.map(operationSource) },
    ],
  };
}

function compositeSource({ assembly, scenes, ...story }: BusinessStory): Story {
  const sections: Story['scenes'] = [];
  for (const { sectionId, title, ...entry } of scenes) {
    let scene = sections.at(-1);
    if (scene?.id !== sectionId) {
      scene = { id: sectionId, title, steps: [] };
      sections.push(scene);
    }
    scene.steps.push(
      entry.kind === 'narrative' ? entry : { ...entry, kind: 'reference' },
    );
  }
  return {
    ...story,
    type: 'story',
    scenes: sections,
    ...(assembly && { composition: assembly }),
  };
}

function fromClassified(set: StorySet): Story[] {
  return [
    ...set.businessStories.map(compositeSource),
    ...set.domainStories.map(leafSource),
    ...set.fulfillmentStories.map(leafSource),
  ];
}

/** Explicit, one-time import of files from the retired classified layout. */
export function migrateStorySet(set: StorySet): Story[] {
  return copyStories(StoryCatalogSchema.parse(fromClassified(set)));
}

export function applyStorySources(
  document: DomainModelDocument,
  set: StorySet,
) {
  const imported = migrateStorySet(StorySetSchema.parse(set));
  if (document.stories.length)
    throw new Error('Cannot replace authored stories with execution indexes.');
  document.stories = imported;
}

type Graph = Pick<DomainModelDocument, 'entities' | 'relationships'>;
type QueryPartitioner = (
  read: ReadStoryAST,
) => Map<string | undefined, ReadStoryAST['steps']>;

function partitionQueriesByAggregate(document: Graph): QueryPartitioner {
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

/** Convert historical in-memory fixtures, including intentionally invalid drafts.
 * This boundary is never used to load a current document or save edits. */
export function migrateExecutionStories(
  graph: Graph,
  {
    stories = [],
    readStories = [],
    businessStories = [],
    domainStories = [],
  }: {
    stories?: readonly DomainStoryAST[];
    readStories?: readonly ReadStoryAST[];
    businessStories?: BusinessStory[];
    domainStories?: readonly AggregateStory[];
  },
): Story[] {
  const queriesByOwner = new Map<
    string,
    { read: ReadStoryAST; index: number }
  >();
  const standalone: { read: ReadStoryAST; index: number }[] = [];
  for (const [index, read] of readStories.entries()) {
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
  const fulfillments = stories.map((owner) => {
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
  const domains = domainStories.map((story, index) => ({
    sourceOrder: story.sourceOrder,
    story: projectAggregateStory(story, index),
  }));
  const usedIds = new Set(
    [
      ...stories,
      ...domainStories,
      ...businessStories,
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
    const groups = (partition ??= partitionQueriesByAggregate(graph))(read);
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
  return copyStories(fromClassified({ ...systems, businessStories }));
}
