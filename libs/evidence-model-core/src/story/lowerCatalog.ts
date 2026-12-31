import {
  StoryCatalogSchema,
  assertStoryExecutionLinks,
  resolveOperationSemantics,
  type EntityAST,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
  type BusinessStory,
  type StorySet,
  type Story,
  type StoryContent,
  type OperationStep,
} from '@evidence/schema';
import { splitOperations } from './splitOperations.js';
import { flattenReferences } from './flattenReferences.js';

/** JSON payloads inside steps may be opaque schema values or draft proxies. */
export function copyStories(stories: readonly Story[]): Story[] {
  return JSON.parse(JSON.stringify(stories)) as Story[];
}

function resolveStep(
  nodes: ReadonlyMap<string, EntityAST>,
  step: OperationStep,
  resource: boolean,
) {
  const { kind, objectRef, operation, contextRef, rootEntityRef, ...fields } =
    step;
  const node = nodes.get(objectRef);
  if (!node) throw new Error(`${step.id}: unknown target '${objectRef}'`);
  const method = resolveOperationSemantics(node, operation);
  if (resource !== (node.category === 'participant'))
    throw new Error(
      `${step.id}: target '${objectRef}' does not belong to this operation group`,
    );
  return {
    ...fields,
    operation: method,
    ...(resource ? { entityRef: objectRef } : { evidenceRef: objectRef }),
  };
}

/** The partitions below are compiler inputs, not story types selected by the author. */
export function compileStoryCatalog(
  stories: readonly Story[],
  model: Pick<DomainModelDocument, 'entities' | 'relationships'>,
): StorySet {
  const set = lowerCatalog(
    copyStories(StoryCatalogSchema.parse(stories)),
    model,
  );
  assertStoryExecutionLinks(set);
  return set;
}
export function lowerCatalog(
  stories: readonly Story[],
  model: Pick<DomainModelDocument, 'entities' | 'relationships'>,
): StorySet {
  const nodes = new Map(model.entities.map((node) => [node.id, node]));
  const prepared = flattenReferences(
    splitOperations(stories, model.entities, model.relationships, nodes),
  );
  const domainStories: unknown[] = [],
    fulfillmentStories: unknown[] = [],
    businessStories: unknown[] = [];
  const resources = new Set(
    prepared.filter((s) => s.rootEntityRef).map((s) => s.id),
  );
  for (const { scenes, composition, ...story } of prepared) {
    const content = scenes.flatMap((scene) => scene.steps);
    if (
      content.every((item): item is OperationStep => item.kind === 'operation')
    ) {
      if (composition)
        throw new Error(`${story.id}: a composition must specify its calls`);
      const resource = !!story.rootEntityRef;
      const steps = content.map((step) => {
        try {
          return resolveStep(nodes, step, resource);
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          throw new Error(`${story.id}#${error.message}`, { cause: error });
        }
      });
      // Records are the default in the execution index. The authored catalog
      // retains the explicit marker so saving is lossless.
      if (story.provenance === 'record') delete story.provenance;
      if (resource)
        domainStories.push({ ...story, type: 'domain_story', steps });
      else
        fulfillmentStories.push({ ...story, type: 'fulfillment_story', steps });
      continue;
    }
    function link(item: StoryContent) {
      if (item.kind === 'operation')
        throw new Error(`${story.id}: unresolved operation '${item.id}'`);
      return item.kind === 'narrative'
        ? item
        : {
            ...item,
            kind: resources.has(item.storyRef) ? 'domain' : 'fulfillment',
          };
    }
    const { contextRef: _context, rootEntityRef: _root, ...header } = story;
    businessStories.push({
      ...header,
      type: 'business_story',
      provenance: story.provenance ?? 'simulation',
      ...(composition && { assembly: composition }),
      scenes: scenes.flatMap(({ id, title, steps }) =>
        steps.map((item) => ({ ...link(item), title, sectionId: id })),
      ),
    });
  }
  // The unified catalog is the validated authoring boundary. These partitions
  // are an ephemeral execution index, not another persisted source format.
  return {
    domainStories: domainStories as DomainStory[],
    fulfillmentStories: fulfillmentStories as FulfillmentStory[],
    businessStories: businessStories as BusinessStory[],
  } as StorySet;
}
