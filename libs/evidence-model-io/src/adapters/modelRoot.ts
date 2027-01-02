import { hash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  isIgnoredModelPathSegment,
  isModelInputPath,
  MODEL_MANIFEST_PATH,
  MODEL_SOURCE_TREE_BY_TYPE,
  MODEL_SOURCE_TREES,
  parseModelSourceFiles,
  type ModelSourceFile,
  type ModelSourceIssue,
  type ModelSourceParseResult,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import {
  ModelTransactionUnknownError,
  readIdleTransactionToken,
} from './modelTransactionGate.js';

export class ModelSourceChangedError extends Error {}

export function isModelSourcePath(relative: string): boolean {
  return (
    relative === MODEL_MANIFEST_PATH ||
    (isModelInputPath(relative) &&
      MODEL_SOURCE_TREES.includes(relative.slice(0, relative.indexOf('/'))))
  );
}

export function isStorySourcePath(relative: string): boolean {
  return (
    relative.startsWith(`${MODEL_SOURCE_TREE_BY_TYPE.story}/`) &&
    isModelInputPath(relative)
  );
}

export async function readModelRootFiles(
  root: string,
): Promise<ModelSourceFile[]> {
  return decodeModelRootFiles(await readModelRootBytes(root));
}

export interface ModelRootBytes {
  path: string;
  bytes: Buffer;
}

const collectSourcePaths = async (
  root: string,
  relativeDirectory: string,
  files: string[],
): Promise<void> => {
  const absolute = path.join(root, relativeDirectory);
  let entries: Dirent[];

  try {
    entries = await readdir(absolute, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }

    throw error;
  }

  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    if (isIgnoredModelPathSegment(entry.name)) continue;
    const relative =
      relativeDirectory === ''
        ? entry.name
        : `${relativeDirectory}/${entry.name}`;

    const inputFile = isModelInputPath(relative);
    if (
      entry.name.includes('\\') &&
      (inputFile ||
        entry.isDirectory() ||
        isModelSourcePath(relative.replaceAll('\\', '/')))
    )
      throw new Error(
        `MODEL_UNSAFE_PATH: ${path.join(root, relative)} contains a literal backslash`,
      );
    if (
      !relativeDirectory &&
      MODEL_SOURCE_TREES.includes(relative) &&
      !entry.isDirectory()
    )
      throw new Error(
        `MODEL_UNSAFE_PATH: ${path.join(root, relative)} is not a directory`,
      );
    if (
      inputFile &&
      !entry.isFile() &&
      (!relativeDirectory || !entry.isDirectory())
    )
      throw new Error(
        `MODEL_UNSAFE_PATH: ${path.join(root, relative)} is not a regular file`,
      );
    if (entry.isDirectory()) await collectSourcePaths(root, relative, files);
    else if (inputFile) files.push(relative);
  }
};

export async function readModelRootBytesUnchecked(
  root: string,
): Promise<ModelRootBytes[]> {
  const paths: string[] = [];
  await collectSourcePaths(root, '', paths);
  paths.sort((left, right) => left.localeCompare(right));
  const files: ModelRootBytes[] = [];
  const batchSize = 16;
  for (let i = 0; i < paths.length; i += batchSize)
    files.push(
      ...(await Promise.all(
        paths.slice(i, i + batchSize).map(async (relative) => ({
          path: relative,
          bytes: await readFile(path.join(root, relative)),
        })),
      )),
    );
  return files;
}

export async function readModelRootBytes(
  root: string,
): Promise<ModelRootBytes[]> {
  const token = readIdleTransactionToken(root);
  let files: ModelRootBytes[];
  try {
    files = await readModelRootBytesUnchecked(root);
  } catch (error) {
    if (readIdleTransactionToken(root) !== token)
      throw new ModelTransactionUnknownError(error);
    throw error;
  }
  if (readIdleTransactionToken(root) !== token)
    throw new ModelTransactionUnknownError();
  return files;
}

export const decodeModelRootFiles = (
  files: readonly ModelRootBytes[],
): ModelSourceFile[] =>
  files.map(({ path, bytes }) => ({ path, content: bytes.toString('utf8') }));

type DigestInput = ModelRootBytes | { path: string; content: string | Buffer };

export const fileDigestsOf = (
  files: readonly DigestInput[],
  retained?: ReadonlyMap<string, string>,
): Record<string, string> =>
  Object.fromEntries(
    [...files]
      .sort((left, right) =>
        left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
      )
      .map((file) => [
        file.path,
        retained?.get(file.path) ??
          hash('sha256', 'bytes' in file ? file.bytes : file.content),
      ]),
  );

export const modelDigestFromFileDigests = (
  fileDigests: Readonly<Record<string, string>>,
): string => `sha256:${hash('sha256', JSON.stringify(fileDigests))}`;

export const modelDigestOf = (files: readonly DigestInput[]): string =>
  modelDigestFromFileDigests(fileDigestsOf(files));

export const committedModelDigest = (
  files: readonly ModelSourceFile[],
  retained: ReadonlyMap<string, string>,
): string => modelDigestFromFileDigests(fileDigestsOf(files, retained));

export async function readModelFingerprint(root: string) {
  const files = await readModelRootBytes(root);
  return files.length ? modelDigestOf(files) : null;
}

export interface StableModelRoot {
  readonly document: DomainModelDocument;
  readonly issues: readonly ModelSourceIssue[];
  readonly sourcePaths: ReadonlyMap<string, string>;
  readonly files: readonly ModelSourceFile[];
  readonly fileDigests: Readonly<Record<string, string>>;
  readonly digest: string;
  readonly changedDuringRead: boolean;
  readonly rereadDigest: () => Promise<string>;
}

export async function readStableModelRoot(
  root: string,
  { verifyUnchanged = false }: { verifyUnchanged?: boolean } = {},
): Promise<StableModelRoot> {
  const bytes = await readModelRootBytes(root);
  const fileDigests = fileDigestsOf(bytes);
  const digest = modelDigestFromFileDigests(fileDigests);
  const files = decodeModelRootFiles(bytes);
  const parsed = parseModelSourceFiles(files);
  const rereadDigest = async () =>
    modelDigestOf(await readModelRootBytes(root));
  return {
    ...parsed,
    files,
    fileDigests,
    digest,
    changedDuringRead: verifyUnchanged && (await rereadDigest()) !== digest,
    rereadDigest,
  };
}

export async function readModelRoot(
  root: string,
): Promise<ModelSourceParseResult & { files: ModelSourceFile[] }> {
  const files = await readModelRootFiles(root);
  return { ...parseModelSourceFiles(files), files };
}
