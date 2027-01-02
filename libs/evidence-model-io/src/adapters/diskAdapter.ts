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
  MODEL_MANIFEST_PATH,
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

function assertWritableSources(issues: readonly ModelSourceIssue[]): void {
  const blocking = issues.filter(
    ({ path, code }) =>
      path === MODEL_MANIFEST_PATH ||
      isStorySourcePath(path) ||
      code?.startsWith('story.') ||
      code?.startsWith('source.'),
  );
  if (blocking.length)
    throw new Error(
      blocking.map(({ path, message }) => `${path}: ${message}`).join('\n'),
    );
}

export type ModelDirectorySnapshot = Pick<
  StableModelRoot,
  'document' | 'issues' | 'sourcePaths' | 'files'
> & { sourceDigest: string };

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
    await assertSourceFile(root, file.path);
    assertExpected(file.path, await readIfPresent(absolute), expected);
    await rm(absolute);
    removed.push(file.path);
  }

  return removed;
};

export async function writeModelDirectory(
  root: string,
  document: DomainModelDocument,
  options: {
    sortKeys?: boolean;
    expectedFiles?: readonly ModelSourceFile[];
  } = {},
): Promise<WriteModelResult> {
  const existing = await readModelRootFiles(root);
  const current = parseModelSourceFiles(existing);
  if (existing.length) assertWritableSources(current.issues);
  const expected =
    options.expectedFiles &&
    new Map(options.expectedFiles.map(({ path, content }) => [path, content]));
  for (const file of existing)
    assertExpected(file.path, file.content, expected);
  const files = serializeDomainModel(document, {
    sortKeys: options.sortKeys,
    sourcePaths: current.sourcePaths,
  });
  assertWritableSources(parseModelSourceFiles(files).issues);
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

export async function commitModelDirectory(
  modelDirectory: string,
  document: DomainModelDocument,
  {
    expectedDigest,
    sourcePaths,
    transaction,
  }: {
    expectedDigest?: string;
    sourcePaths?: ReadonlyMap<string, string>;
    transaction?: ModelTransactionOptions;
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
    if (
      content === file.content ||
      sameStorySource(file.path, content, file.content)
    ) {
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
