import { lstat, readFile, rm } from 'node:fs/promises';
import { withStagedOutputs, writeFileAtomically } from './atomicIo.js';
import {
  committedModelDigest,
  isModelSourcePath,
  isStorySourcePath,
  ModelSourceChangedError,
  readModelRootFiles,
  readStableModelRoot,
  type StableModelRoot,
} from './modelRoot.js';
import {
  publishModelTransaction,
  type ModelTransactionOptions,
} from './modelTransaction.js';
import path from 'node:path';

import {
  parseModelSourceFiles,
  serializeDomainModel,
  type ModelSourceFile,
  type ModelSourceIssue,
  type ModelSourceParseResult,
} from '@evidence/model-core';
import { equalJsonData, type DomainModelDocument } from '@evidence/schema';

export interface WriteModelResult {
  written: string[];
  unchanged: string[];
  removed: string[];
}

function sameStorySource(
  path: string,
  current: string | undefined,
  content: string,
) {
  if (!current || !isStorySourcePath(path)) return false;
  try {
    return equalJsonData(JSON.parse(current), JSON.parse(content));
  } catch {
    return false;
  }
}
const entryAt = (file: string) =>
  lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });

const assertRegularFile = async (file: string) => {
  const entry = await entryAt(file);
  if (entry && !entry.isFile())
    throw new Error(`MODEL_UNSAFE_PATH: ${file} is not a regular file`);
};

const assertSourceFile = async (root: string, relative: string) => {
  const segments = relative.split('/');
  if (
    !isModelSourcePath(relative) ||
    segments.some((segment) => !segment || segment.includes('\\'))
  )
    throw new Error(
      `MODEL_UNSAFE_PATH: ${relative} is not a model source path`,
    );

  // The source scan already checks managed tree roots. Retained paths
  // may also cross nested directories missing during that scan.
  if (segments.length > 2) {
    let directory = root;
    for (const segment of segments.slice(0, -1)) {
      directory = path.join(directory, segment);
      const entry = await entryAt(directory);
      if (!entry) break;
      if (!entry.isDirectory())
        throw new Error(`MODEL_UNSAFE_PATH: ${directory} is not a directory`);
    }
  }
  await assertRegularFile(path.join(root, relative));
};

/** Resolves an authoring document in the same order as a model directory read. */
export function resolveModelDirectorySnapshot(
  document: DomainModelDocument,
  sourcePaths: ReadonlyMap<string, string>,
): ModelSourceParseResult {
  return parseOrderedModelFiles(
    serializeDomainModel(document, { sourcePaths }),
  );
}

function parseOrderedModelFiles(files: ModelSourceFile[]) {
  return parseModelSourceFiles(
    files.sort((a, b) => a.path.localeCompare(b.path)),
  );
}

function assertValidStorySources(issues: readonly ModelSourceIssue[]): void {
  const storyIssues = issues.filter(
    ({ path, code }) => isStorySourcePath(path) || code?.startsWith('story.'),
  );
  if (storyIssues.length)
    throw new Error(
      storyIssues.map(({ path, message }) => `${path}: ${message}`).join('\n'),
    );
}

export type ModelDirectorySnapshot = Pick<
  StableModelRoot,
  'document' | 'issues' | 'sourcePaths' | 'files'
> & { sourceDigest: string };

/** Read authoring inputs together with the byte revision required for a commit. */
export async function readModelDirectory(
  root: string,
): Promise<ModelDirectorySnapshot> {
  const { document, issues, sourcePaths, files, digest } =
    await readStableModelRoot(root);
  return { document, issues, sourcePaths, files, sourceDigest: digest };
}

const readIfPresent = (absolute: string) =>
  readFile(absolute, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });

const assertExpected = (
  relative: string,
  found: string | undefined,
  expected?: ReadonlyMap<string, string>,
) => {
  if (expected && found !== expected.get(relative))
    throw new ModelSourceChangedError(`模型文件已被外部修改：${relative}`);
};

const removeStaleFiles = async (
  root: string,
  desired: ReadonlySet<string>,
  existing: readonly ModelSourceFile[],
  expected?: ReadonlyMap<string, string>,
): Promise<string[]> => {
  const removed: string[] = [];

  for (const file of existing) {
    if (desired.has(file.path)) {
      continue;
    }

    const absolute = path.join(root, file.path);
    await assertRegularFile(absolute);
    assertExpected(file.path, await readIfPresent(absolute), expected);
    await rm(absolute);
    removed.push(file.path);
  }

  return removed;
};

/**
 * Writes a document to a model root, touching only files that changed.
 *
 * - unchanged files are left byte-identical (no git churn);
 * - new or edited files are written through a temp file and atomic rename;
 * - `.json` files under the managed source trees that no longer exist in the
 *   document are removed (rename or delete of a modeled object);
 * - other trees (`validation/`, `generated/`…) are never touched.
 */
export async function writeModelDirectory(
  root: string,
  document: DomainModelDocument,
  options: {
    sortKeys?: boolean;
    expectedFiles?: readonly ModelSourceFile[];
  } = {},
): Promise<WriteModelResult> {
  // Preflight current sources before computing any replacements or removals.
  const existing = await readModelRootFiles(root);
  const current = parseModelSourceFiles(existing);
  assertValidStorySources(current.issues);
  const expected =
    options.expectedFiles &&
    new Map(options.expectedFiles.map(({ path, content }) => [path, content]));
  for (const file of existing)
    assertExpected(file.path, file.content, expected);
  const files = serializeDomainModel(document, {
    sortKeys: options.sortKeys,
    sourcePaths: current.sourcePaths,
  });
  assertValidStorySources(parseModelSourceFiles(files).issues);
  for (const file of files) await assertSourceFile(root, file.path);
  const desired = new Set(files.map((file) => file.path));
  const written: string[] = [];
  const unchanged: string[] = [];

  for (const file of files) {
    const absolute = path.join(root, file.path);
    await assertSourceFile(root, file.path);
    const current = await readIfPresent(absolute);
    assertExpected(file.path, current, expected);

    if (
      current === file.content ||
      sameStorySource(file.path, current, file.content)
    ) {
      unchanged.push(file.path);
      continue;
    }

    await writeFileAtomically(absolute, file.content, {
      beforeRename:
        expected &&
        (async () => {
          await assertSourceFile(root, file.path);
          assertExpected(file.path, await readIfPresent(absolute), expected);
        }),
    });
    written.push(file.path);
  }

  const removed = await removeStaleFiles(root, desired, existing, expected);

  return { written, unchanged, removed };
}

function isDerivedRead(path: string, content: string): boolean {
  if (!isStorySourcePath(path)) return false;
  const story = JSON.parse(content);
  return (
    (story.type === 'domain_story' || story.type === 'fulfillment_story') &&
    story.origin === 'ai_derived' &&
    story.steps.every(
      ({ operation }: { operation: string }) =>
        operation === 'read' || operation === 'list',
    )
  );
}

/** Stage and verify one guarded publication for all changed model sources. */
export async function commitModelDirectory(
  modelDirectory: string,
  document: DomainModelDocument,
  {
    expectedDigest,
    sourcePaths,
    transaction,
    derivedReadsOnly = false,
  }: {
    expectedDigest?: string;
    sourcePaths?: ReadonlyMap<string, string>;
    transaction?: ModelTransactionOptions;
    /** Maintenance may only add, replace or remove purely generated query sources. */
    derivedReadsOnly?: boolean;
  } = {},
): Promise<
  WriteModelResult & {
    sourceDigest: string;
    savedDocument: DomainModelDocument;
    sourcePaths: ReadonlyMap<string, string>;
  }
> {
  const current = await readStableModelRoot(modelDirectory);
  if (
    current.issues.length ||
    (expectedDigest !== undefined && expectedDigest !== current.digest)
  ) {
    throw new ModelSourceChangedError(
      [
        'WORKSPACE_CHANGED: 磁盘上的模型已变更，请先从磁盘重新加载。',
        ...current.issues.map(({ path, message }) => `${path}: ${message}`),
      ].join('\n'),
    );
  }
  const previous = new Map(
    current.files.map((file) => [file.path, file.content]),
  );
  const retainedDigests = new Map<string, string>();
  const desired = serializeDomainModel(document, {
    sourcePaths: sourcePaths ?? current.sourcePaths,
  });
  const written: string[] = [];
  const unchanged: string[] = [];
  const staged: { file: string; content: string | null }[] = [];
  for (const file of desired) {
    const content = previous.get(file.path);
    previous.delete(file.path);
    if (derivedReadsOnly && content !== file.content) {
      const managed = isDerivedRead(file.path, file.content);
      if (
        content === undefined
          ? !managed
          : managed !== isDerivedRead(file.path, content)
      )
        throw new Error(
          `Cannot replace ${file.path} during read synchronization`,
        );
      if (!managed) file.content = content!;
    }
    if (
      content === file.content ||
      sameStorySource(file.path, content, file.content)
    ) {
      // Unedited story sources retain their existing on-disk formatting.
      file.content = content!;
      retainedDigests.set(file.path, current.fileDigests[file.path]!);
      unchanged.push(file.path);
    } else {
      written.push(file.path);
      staged.push({ file: file.path, content: file.content });
    }
  }
  const removed = [...previous.keys()];
  for (const relative of removed) {
    if (derivedReadsOnly && !isDerivedRead(relative, previous.get(relative)!))
      throw new Error(`Cannot remove ${relative} during read synchronization`);
    staged.push({ file: relative, content: null });
  }

  const saved = parseOrderedModelFiles(desired);
  if (saved.issues.length)
    throw new Error(
      saved.issues.map(({ path, message }) => `${path}: ${message}`).join('\n'),
    );
  const sourceDigest = committedModelDigest(desired, retainedDigests);
  if (staged.length) {
    for (const { file } of staged) await assertSourceFile(modelDirectory, file);
    if (transaction) {
      await publishModelTransaction(
        modelDirectory,
        current,
        sourceDigest,
        staged,
        transaction,
      );
    } else {
      const beforePublish = async () => {
        if ((await current.rereadDigest()) !== current.digest)
          throw new ModelSourceChangedError(
            'WORKSPACE_CHANGED: 写入期间磁盘上的模型已变更，请检查文件后重新加载。',
          );
        for (const { file } of staged)
          await assertSourceFile(modelDirectory, file);
      };
      const first = staged[0]!;
      if (staged.length === 1 && first.content !== null) {
        // A single replacement needs no backup gap between two renames.
        await writeFileAtomically(
          path.join(modelDirectory, first.file),
          first.content,
          { beforeRename: beforePublish },
        );
      } else {
        const files = staged.map(({ file, content }) => ({
          file: path.join(modelDirectory, file),
          content,
        }));
        await withStagedOutputs({ files }, async (swap) => {
          await beforePublish();
          swap();
          return true;
        });
      }
    }
  }
  return {
    written,
    unchanged,
    removed,
    sourceDigest,
    savedDocument: saved.document,
    sourcePaths: saved.sourcePaths,
  };
}
