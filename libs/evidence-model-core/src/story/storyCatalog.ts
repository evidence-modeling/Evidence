import {
  StoryCatalogSchema,
  assertStoryExecutionLinks,
  equalJsonData,
  storyOperation,
  type DomainModelDocument,
  type StorySet,
  type Story,
  type OperationStep,
  type BusinessStory,
} from '@evidence/schema';
import { compileExecutionIndexes, storySources } from './storySources.js';
import { copyStories, lowerCatalog } from './lowerCatalog.js';
export { compileStoryCatalog } from './lowerCatalog.js';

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

/** Preserve authored grouping without publishing inlined helpers as user stories. */
export function applyStoryCatalog(
  document: DomainModelDocument,
  stories: readonly Story[],
) {
  const parsed = copyStories(StoryCatalogSchema.parse(stories));
  const compiled = lowerCatalog(copyStories(parsed), document);
  assertStoryExecutionLinks(compiled);
  const generated = generatedIds(parsed, compiled);
  compileExecutionIndexes(document, compiled);
  document.storyCatalog = { sources: parsed, generated };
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

/** Never accept a compiled permission or instance that disagrees with its source. */
export function storyIndexMismatch(
  document: DomainModelDocument,
  compiled: StorySet,
) {
  const catalog = document.storyCatalog;
  if (!catalog) return;
  assertStoryExecutionLinks(compiled);
  const expected = { ...document };
  compileExecutionIndexes(expected, compiled);
  for (const key of [
    'stories',
    'readStories',
    'businessStories',
    'domainStories',
  ] as const)
    if (!equalJsonData(expected[key], document[key])) return key;
  if (
    !equalJsonData(generatedIds(catalog.sources, compiled), catalog.generated)
  )
    return 'generated';
  return undefined;
}

/** Editable copy. Execution-only inputs (e.g. legacy import) have no authored catalog. */
export function authoredStories(document: DomainModelDocument): Story[] {
  return document.storyCatalog
    ? copyStories(document.storyCatalog.sources)
    : storyCatalog(storySources(document));
}
