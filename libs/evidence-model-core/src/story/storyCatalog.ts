import {
  StoryCatalogSchema,
  StorySetSchema,
  storyOperation,
  resolveOperationSemantics,
  equalJsonData,
  type EntityAST,
  type DomainModelDocument,
  type StorySet,
  type Story,
  type StoryContent,
  type OperationStep,
  type BusinessStory,
} from '@evidence/schema';
import { applyStorySources, storySources } from './storySources.js';
import { isStoryEvidenceSlot } from '../queries/storyWorkObject.js';
import { splitOperations } from './splitOperations.js';
import { flattenReferences } from './flattenReferences.js';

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

/** Export only authored data. Query indexes and execution instances are never separate sources. */
export function storyCatalog(set: StorySet): Story[] {
  return StoryCatalogSchema.parse([
    ...set.businessStories.map(compositeSource),
    ...set.domainStories.map(leafSource),
    ...set.fulfillmentStories.map(leafSource),
  ]);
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
  // A receipt role is a slot bound to a provider, never a CRUD target itself.
  const category =
    isStoryEvidenceSlot(node) && operation.action === 'create'
      ? 'evidence'
      : node.category;
  const method = resolveOperationSemantics(category, operation);
  if (resource !== (category === 'participant'))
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
  return lowerCatalog(StoryCatalogSchema.parse(stories), model);
}
function lowerCatalog(
  stories: readonly Story[],
  model: Pick<DomainModelDocument, 'entities' | 'relationships'>,
): StorySet {
  const nodes = new Map(model.entities.map((node) => [node.id, node]));
  const prepared = flattenReferences(
    splitOperations(stories, model.entities, model.relationships),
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
      // Records are the default in the execution index. The authored layout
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
  return StorySetSchema.parse({
    domainStories,
    fulfillmentStories,
    businessStories,
  });
}

/** Preserve authored grouping without publishing inlined helpers as user stories. */
export function applyStoryCatalog(
  document: DomainModelDocument,
  stories: readonly Story[],
) {
  const parsed = StoryCatalogSchema.parse(stories);
  const compiled = lowerCatalog(parsed, document);
  const projected = new Map(storyCatalog(compiled).map((s) => [s.id, s]));
  const sources = parsed.filter((s) => {
    const normalized = projected.get(s.id);
    projected.delete(s.id);
    return !equalJsonData(s, normalized);
  });
  applyStorySources(document, compiled);
  if (sources.length || projected.size)
    document.storyLayout = { sources, generated: [...projected.keys()] };
  else delete document.storyLayout;
}

export function authoredStories(document: DomainModelDocument): Story[] {
  const set = storySources(document);
  const projected = storyCatalog(set);
  const layout = document.storyLayout;
  if (!layout) return projected;
  const originals = new Map(layout.sources.map((s) => [s.id, s]));
  const generated = new Set(layout.generated);
  const restored = projected
    .filter((s) => !generated.has(s.id))
    .map((s) => {
      const original = originals.get(s.id);
      return original ? { ...original, title: s.title } : s;
    });
  // Refuse to overwrite edits to generated instances that cannot be mapped to source.
  const expected = compileStoryCatalog(restored, document);
  const index = new Map(storyCatalog(expected).map((s) => [s.id, s]));
  for (const story of projected) {
    if (!equalJsonData(story, index.get(story.id)))
      throw new Error(
        `Cannot map changes to '${story.id}' back to its authored steps`,
      );
    index.delete(story.id);
  }
  if (index.size)
    throw new Error(`Missing execution group '${index.keys().next().value}'`);
  return StoryCatalogSchema.parse(restored);
}
