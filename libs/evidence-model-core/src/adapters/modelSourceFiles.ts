import {
  DomainModelManifestSchema,
  DomainModelDocumentSyntaxSchema,
  EntityIdSchema,
  EntityKeySchema,
  createEmptyDomainModel,
  isRecord,
  type Story,
  type DomainModelDocument,
  type DomainModelManifest,
  type Assumption,
  type DisputePlayback,
  type EntityAST,
  type RelationshipAST,
  type RuleAST,
} from '@evidence/schema';
import { ZodError } from 'zod';
import { migrateParticipantAccess } from './migrateParticipantAccess.js';
import { StorySourceProjectionError } from '../story/storySourceProjectionError.js';
import { assertAuthoredStoryLinks } from '../story/operationFacts.js';
import { applyStoryCatalog } from '../story/storyCatalog.js';
import { copyStories } from '../story/copyStories.js';
import {
  DomainModelDocumentSchema,
  strictValidateDomainModel,
} from '../validation/strictValidate.js';

export const MODEL_MANIFEST_PATH = 'model.json';

export const MODEL_STORY_SOURCE_TREES = { story: 'stories' } as const;

/** JSON under these trees is diagnosed, never treated as writable source. */
export const RETIRED_MODEL_STORY_TREES = [
  'business-stories',
  'domain-stories',
  'fulfillment-stories',
  'read-stories',
  'journeys',
] as const;

/** Trees that hold model sources and are therefore rewritten by the adapter. */
export const MODEL_SOURCE_TREES = [
  'entities',
  'relationships',
  'rules',
  ...Object.values(MODEL_STORY_SOURCE_TREES),
  'assumptions',
  'disputes',
] as const;

const storyTree = MODEL_STORY_SOURCE_TREES.story;
const sourceTrees: readonly string[] = MODEL_SOURCE_TREES;
const retiredStoryTrees: readonly string[] = RETIRED_MODEL_STORY_TREES;

/** Sibling trees that are not model sources; the adapter never rewrites them. */
export const MODEL_NON_SOURCE_TREES = ['generated'] as const;

export interface ModelSourceFile {
  /** POSIX-style path relative to the model root. */
  path: string;
  content: string;
}

export interface ModelSourceIssue {
  path: string;
  message: string;
  code?: string;
}

export interface ModelSourceParseResult {
  document: DomainModelDocument;
  issues: ModelSourceIssue[];
  /** Actual model-root-relative paths keyed by source document ID. */
  sourcePaths: ReadonlyMap<string, string>;
}

export interface SerializeOptions {
  /** Sort object keys so the same document always produces the same bytes. */
  sortKeys?: boolean;
  /** Existing model-root-relative paths to retain for surviving source IDs. */
  sourcePaths?: ReadonlyMap<string, string>;
}

export interface ParseOptions {
  /** Run static FM checks after parsing and append their findings. */
  validate?: boolean;
}

const normalizePath = (path: string): string =>
  path.replaceAll('\\', '/').replace(/^\.\//, '');

const treeOf = (path: string): string => path.split('/', 1)[0]!;

const isIgnoredPath = (path: string): boolean => {
  const parts = path.split('/');

  return parts.some(
    (part) =>
      part.startsWith('.') ||
      part === '__pycache__' ||
      (MODEL_NON_SOURCE_TREES as readonly string[]).includes(part),
  );
};

const fileNameSegment = (value: string): string =>
  value.replaceAll('_', '-').replaceAll(/[^a-z0-9-]/g, '-');

const slugOf = (id: string): string => {
  const parts = id.split('.');
  const tail = parts.length > 1 ? parts.slice(1).join('-') : parts[0];

  return fileNameSegment(tail);
};

type ModelItem =
  | EntityAST
  | RelationshipAST
  | RuleAST
  | Story
  | Assumption
  | DisputePlayback;

const relativePathFor = (item: ModelItem): string => {
  if (item.type === 'entity') {
    const slug = slugOf(item.key);
    return `${MODEL_SOURCE_TREES[0]}/${fileNameSegment(item.category)}-${fileNameSegment(item.kind)}--${slug}.json`;
  }

  const slug = slugOf(item.id);
  if (item.type === 'relationship') {
    return `${MODEL_SOURCE_TREES[1]}/relation--${slug}.json`;
  }

  switch (item.type) {
    case 'story':
      return `${MODEL_STORY_SOURCE_TREES.story}/story--${slug}.json`;
    case 'assumption':
      return `assumptions/assumption--${slug}.json`;
    case 'dispute_playback':
      return `disputes/dispute--${slug}.json`;
  }

  return `${MODEL_SOURCE_TREES[2]}/rule--${slug}.json`;
};

/** A bundle and a directory have the same single source of authored stories. */
export function parseSourceDocument(input: unknown): DomainModelDocument {
  if (!isRecord(input)) throw new Error('Expected a model source object');
  const { entities, relationships, stories } = input;
  let source = input;
  if (
    Array.isArray(entities) &&
    Array.isArray(relationships) &&
    entities.every(isRecord) &&
    relationships.every(isRecord) &&
    entities.some(
      (entity) => entity.category === 'participant' && 'roleRefs' in entity,
    )
  ) {
    const participants = entities.map((entity) =>
      entity.category === 'participant' && !('access' in entity)
        ? { ...entity }
        : entity,
    );
    source = { ...input, entities: participants };
    migrateParticipantAccess({
      ...source,
      stories: DomainModelDocumentSyntaxSchema.shape.stories.parse(stories),
    } as DomainModelDocument);
  }
  const document = DomainModelDocumentSchema.parse(source);
  // JsonObjectSchema checks opaque samples without cloning them.
  document.stories = copyStories(document.stories);
  assertAuthoredStoryLinks(document);
  return document;
}

interface NamedItem {
  id: string;
  path: string;
  sortKey: string;
}

/** Deterministic, collision-free file names for a set of model sources. */
export const modelSourcePaths = (
  items: readonly ModelItem[],
  existingPaths?: ReadonlyMap<string, string>,
): Map<string, string> => {
  const desired: NamedItem[] = items
    .map((item) => ({
      id: item.id,
      path: relativePathFor(item),
      sortKey: item.type === 'entity' ? item.key : item.id,
    }))
    .sort((left, right) =>
      left.path === right.path
        ? left.sortKey.localeCompare(right.sortKey)
        : left.path.localeCompare(right.path),
    );
  const reserved = new Set(desired.map((entry) => entry.path));
  const assigned = new Set<string>();
  const paths = new Map<string, string>();
  if (existingPaths) {
    for (const { id, path: canonical } of desired) {
      const path = existingPaths.get(id);
      if (path === undefined) continue;
      const segments = path.split('/');
      if (
        path.includes('\\') ||
        segments.some(
          (segment) => !segment || segment === '.' || segment === '..',
        )
      )
        throw new Error(
          `MODEL_UNSAFE_PATH: ${path} is not a POSIX model source path`,
        );
      const tree = segments[0]!;
      if (retiredStoryTrees.includes(tree))
        throw new Error(
          `MODEL_LEGACY_STORY_SOURCE: ${path} is a retired story source path`,
        );
      const canonicalTree = treeOf(canonical);
      if (
        canonicalTree !== tree &&
        (canonicalTree === storyTree || tree === storyTree)
      )
        continue;
      if (assigned.has(path))
        throw new Error(
          `MODEL_UNSAFE_PATH: duplicate source destination '${path}'`,
        );
      paths.set(id, path);
      assigned.add(path);
    }
  }
  for (const entry of desired) {
    if (paths.has(entry.id)) continue;
    let path = entry.path;
    if (assigned.has(path)) {
      let suffix = 2;
      do {
        path = entry.path.replace(/\.json$/, `-${suffix++}.json`);
      } while (assigned.has(path) || reserved.has(path));
    }
    assigned.add(path);
    paths.set(entry.id, path);
  }

  return paths;
};

const sortKeysDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }

  if (typeof value !== 'object' || value === null) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, sortKeysDeep(entry)]),
  );
};

/** Pretty JSON with a trailing newline, matching the on-disk FM convention. */
export const stringifyModelJson = (
  value: unknown,
  options: SerializeOptions = {},
): string =>
  `${
    JSON.stringify(
      options.sortKeys === true ? sortKeysDeep(value) : value,
      null,
      2,
    ) ?? 'null'
  }\n`;

/**
 * Projects a document onto the `.evidence/model/` file layout.
 *
 * The manifest comes first, followed by each source collection in a stable order.
 */
export function serializeDomainModel(
  document: DomainModelDocument,
  options: SerializeOptions = {},
): ModelSourceFile[] {
  const collections = [
    document.entities,
    document.relationships,
    document.rules,
    document.stories,
    document.assumptions ?? [],
    document.disputes ?? [],
  ];
  const paths = modelSourcePaths(collections.flat(), options.sourcePaths);
  const files: ModelSourceFile[] = [
    {
      path: MODEL_MANIFEST_PATH,
      content: stringifyModelJson(document.manifest, options),
    },
  ];

  const emitted = new Set<string>([MODEL_MANIFEST_PATH]);
  for (const items of collections) {
    const treeFiles = items
      .map((item) => {
        const path = paths.get(item.id)!;
        if (emitted.has(path))
          throw new Error(
            `MODEL_UNSAFE_PATH: duplicate source destination '${path}'`,
          );
        emitted.add(path);
        return { path, content: stringifyModelJson(item, options) };
      })
      .sort((left, right) => left.path.localeCompare(right.path));

    files.push(...treeFiles);
  }

  return files;
}

/**
 * Parses a set of source files into a document.
 *
 * File-level problems (bad JSON, unknown document type, duplicate ids, missing
 * manifest) and story source contract violations are always reported as issues;
 * `validate: true` additionally runs the static FM checks.
 */
export function parseModelSourceFiles(
  files: readonly ModelSourceFile[],
  options: ParseOptions = {},
): ModelSourceParseResult {
  const issues: ModelSourceIssue[] = [];
  const document = createEmptyDomainModel();
  const stories: Story[] = [];
  const storyPaths: string[] = [];
  let manifest: DomainModelManifest | undefined;
  const seenPaths = new Map<string, string>();
  const seenIds = new Map<string, string>();
  const seenKeys = new Map<string, string>();

  for (const file of files) {
    const path = normalizePath(file.path);
    const tree = treeOf(path);
    if (
      path !== MODEL_MANIFEST_PATH &&
      (!path.includes('/') ||
        !path.endsWith('.json') ||
        isIgnoredPath(path) ||
        (!sourceTrees.includes(tree) && !retiredStoryTrees.includes(tree)))
    )
      continue;
    const previousPath = seenPaths.get(path);
    if (previousPath !== undefined) {
      issues.push({
        path: file.path,
        code: 'source.path.duplicate',
        message: `Source path also supplied as '${previousPath}'.`,
      });
      continue;
    }
    seenPaths.set(path, file.path);

    if (path === MODEL_MANIFEST_PATH) {
      const parsed = parseJson(path, file.content, issues);

      if (parsed !== undefined) {
        manifest = parsed as unknown as DomainModelManifest;
      }

      continue;
    }

    if (retiredStoryTrees.includes(tree)) {
      issues.push({
        path,
        code: 'story.source.retired',
        message: `Retired story source directory '${tree}/'. Only '${storyTree}/' accepts stories.`,
      });
      continue;
    }

    const parsed = parseJson(path, file.content, issues);

    if (parsed === undefined) {
      continue;
    }

    const type = parsed['type'];
    if (
      type === 'business_story' ||
      type === 'domain_story' ||
      type === 'fulfillment_story' ||
      type === 'read_story' ||
      type === 'journey'
    ) {
      issues.push({
        path,
        code: 'story.source.retired',
        message: `Retired story document type '${type}'. Expected type 'story' with scenes.`,
      });
      continue;
    }
    const isStory = type === 'story';
    if (isStory !== (tree === storyTree)) {
      issues.push({
        path,
        code: 'story.source.type',
        message: isStory
          ? `Story document type '${type}' belongs in '${storyTree}/'.`
          : `Unsupported document type ${JSON.stringify(type)} in story source directory '${tree}/'.`,
      });
      continue;
    }

    const id = parsed['id'];
    if (typeof id === 'string') {
      const previous = seenIds.get(id);

      if (previous !== undefined) {
        issues.push({
          path,
          ...(isStory || treeOf(previous) === storyTree
            ? { code: 'story.source.duplicate' }
            : {}),
          message: `duplicate id '${id}' also defined in ${previous}.`,
        });
        continue;
      }

      seenIds.set(id, path);
    }

    switch (type) {
      case 'entity': {
        const key = EntityKeySchema.safeParse(parsed['key']);
        if (!EntityIdSchema.safeParse(id).success)
          issues.push({
            path,
            code: 'id.invalid',
            message: 'Entity id must be a lowercase UUID.',
          });
        if (!key.success) {
          issues.push({
            path,
            code: 'entity.shape',
            message: 'Entity key must be a valid business key.',
          });
        } else {
          const previous = seenKeys.get(key.data);
          if (previous !== undefined)
            issues.push({
              path,
              code: 'key.duplicate',
              message: `duplicate entity key '${key.data}' also defined in ${previous}.`,
            });
          else seenKeys.set(key.data, path);
        }
        if (
          parsed.category === 'participant' &&
          'roleRefs' in parsed &&
          'access' in parsed
        ) {
          issues.push({
            path,
            code: 'entity.shape',
            message:
              'Use participant.access alone, not alongside legacy roleRefs.',
          });
          break;
        }
        document.entities.push(parsed as unknown as EntityAST);
        break;
      }
      case 'relationship':
        document.relationships.push(parsed as unknown as RelationshipAST);
        break;
      case 'story':
        stories.push(parsed as unknown as Story);
        storyPaths.push(path);
        break;
      case 'assumption':
        (document.assumptions ??= []).push(parsed as unknown as Assumption);
        break;
      case 'dispute_playback':
        (document.disputes ??= []).push(parsed as unknown as DisputePlayback);
        break;
      case 'rule':
        document.rules.push(parsed as unknown as RuleAST);
        break;
      default:
        issues.push({
          path,
          message: `unsupported document type ${JSON.stringify(parsed['type'])}.`,
        });
    }
  }

  if (manifest === undefined) {
    issues.push({
      path: MODEL_MANIFEST_PATH,
      message: 'model.json is required at the model root.',
    });
  } else {
    document.manifest = manifest;
    if (manifest.storyFormat !== 2)
      issues.push({
        path: MODEL_MANIFEST_PATH,
        code: 'story.format',
        message: 'Expected storyFormat 2 in model.json.',
      });
    if (options.validate !== true) {
      const result = DomainModelManifestSchema.safeParse(manifest);
      if (!result.success) {
        for (const issue of result.error.issues) {
          if (issue.path[0] === 'storyFormat') continue;
          issues.push({ path: MODEL_MANIFEST_PATH, message: issue.message });
        }
      }
    }
  }

  if (stories.length && manifest?.storyFormat === 2) {
    try {
      applyStoryCatalog(document, stories);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (error instanceof ZodError) {
        for (const issue of error.issues) {
          const [index, ...field] = issue.path;
          const path =
            typeof index === 'number' ? storyPaths[index] : undefined;
          const location = (path ? field : issue.path).join('.');
          issues.push({
            path: path ?? MODEL_MANIFEST_PATH,
            code: 'story.shape',
            message: location ? `${location}: ${issue.message}` : issue.message,
          });
        }
      } else {
        const ownerId =
          error instanceof StorySourceProjectionError
            ? error.ownerId
            : stories.find(
                (s) =>
                  typeof s.id === 'string' &&
                  (error.message.startsWith(`${s.id}#`) ||
                    error.message.startsWith(`${s.id}:`)),
              )?.id;
        issues.push({
          path: (ownerId && seenIds.get(ownerId)) || MODEL_MANIFEST_PATH,
          code: 'story.shape',
          message: error.message,
        });
      }
    }
  }

  try {
    migrateParticipantAccess(document);
  } catch (error) {
    if (!(error instanceof StorySourceProjectionError)) throw error;
    issues.push({
      path: seenIds.get(error.ownerId) ?? MODEL_MANIFEST_PATH,
      code: 'story.shape',
      message: error.message,
    });
  }
  if (options.validate === true) {
    for (const issue of strictValidateDomainModel(document).issues) {
      if (issue.path === 'manifest.storyFormat') continue;
      const storyPath =
        issue.objectId && issue.path.startsWith('stories[')
          ? seenIds.get(issue.objectId)
          : undefined;
      issues.push({
        path: storyPath ?? issue.path,
        message: storyPath ? `${issue.path}: ${issue.message}` : issue.message,
        code: issue.code,
      });
    }
  }

  return { document, issues, sourcePaths: seenIds };
}

const parseJson = (
  path: string,
  content: string,
  issues: ModelSourceIssue[],
): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(content);

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      issues.push({ path, message: 'source file must contain a JSON object.' });

      return undefined;
    }

    return parsed as Record<string, unknown>;
  } catch (error) {
    issues.push({
      path,
      message: `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    });

    return undefined;
  }
};
