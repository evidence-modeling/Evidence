import { hash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import {
  isLegacyStorySourcePath,
  type ModelRootBytes,
  isModelSourcePath,
  modelDigestOf,
  ModelSourceChangedError,
  readModelRootBytesUnchecked,
  type StableModelRoot,
} from './modelRoot.js';
import {
  ModelTransactionUnknownError,
  readTransactionState,
  syncDirectory,
  transactionDirectory,
  writeTransactionState,
} from './modelTransactionGate.js';

export interface ModelTransactionOptions {
  operationId: string;
  /** Recheck authorization and cancellation immediately before publishing. */
  beforePublish: () => void | Promise<void>;
  /** Persist the expected byte digest before publication can start. */
  prepared: (expectedSourceDigest: string) => void | Promise<void>;
}

const operationIdSchema = z.string().min(1).max(256);
const fileDigest = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .nullable();
const sourceDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const journalSchema = z.object({
  version: z.literal(1),
  migration: z.literal(true).optional(),
  token: z.uuid(),
  operationId: operationIdSchema,
  oldSourceDigest: sourceDigest,
  newSourceDigest: sourceDigest,
  entries: z
    .array(
      z.object({
        file: z.string(),
        old: fileDigest,
        new: fileDigest,
        mode: z.number().int().min(0).max(0o777),
      }),
    )
    .min(1),
});

type Journal = z.infer<typeof journalSchema>;
type Image = 'old' | 'new';
type StagedFile = { file: string; content: string | null };

const entryAt = (file: string) => lstatSync(file, { throwIfNoEntry: false });
const digestOf = (bytes: string | Buffer) => hash('sha256', bytes);
const payloadPath = (work: string, image: Image, index: number) =>
  path.join(work, `${image}-${index}`);
const workPath = (directory: string) => path.join(directory, 'data');
const replacementPath = (work: string, index: number) =>
  path.join(work, `replacement-${index}`);

function assertRelativeSource(file: string, migration = false): void {
  if (
    !(
      isModelSourcePath(file) ||
      (migration && isLegacyStorySourcePath(file))
    ) ||
    file
      .split('/')
      .some(
        (segment) =>
          !segment ||
          segment.includes('\\') ||
          segment.includes(':') ||
          segment.includes('\0') ||
          /[. ]$/.test(segment),
      )
  ) {
    throw Error(`MODEL_UNSAFE_PATH: ${file} is not a model source path`);
  }
}

function assertDirectory(directory: string): void {
  if (!entryAt(directory)?.isDirectory())
    throw Error(`MODEL_UNSAFE_PATH: ${directory} is not a directory`);
}

function sourceEntry(root: string, file: string, migration?: boolean) {
  assertRelativeSource(file, migration);
  assertDirectory(root);
  let absolute = root;
  const segments = file.split('/');
  for (const [index, segment] of segments.entries()) {
    absolute = path.join(absolute, segment);
    const entry = entryAt(absolute);
    if (!entry) return undefined;
    if (index === segments.length - 1) {
      if (!entry.isFile())
        throw Error(`MODEL_UNSAFE_PATH: ${absolute} is not a regular file`);
      return entry;
    }
    if (!entry.isDirectory())
      throw Error(`MODEL_UNSAFE_PATH: ${absolute} is not a directory`);
  }
  return undefined;
}

function readPayload(file: string): Buffer {
  if (!entryAt(file)?.isFile())
    throw Error(`Invalid model journal payload: ${file}`);
  return readFileSync(file);
}

function loadImage(
  work: string,
  journal: Journal,
  image: Image,
): (Buffer | null)[] {
  return journal.entries.map((entry, index) => {
    const expected = entry[image];
    if (expected === null) return null;
    const bytes = readPayload(payloadPath(work, image, index));
    if (digestOf(bytes) !== expected)
      throw Error(`Corrupt model journal payload for ${entry.file}`);
    return bytes;
  });
}

function readJournal(work: string, token: string): Journal {
  assertDirectory(work);
  const journal = journalSchema.parse(
    JSON.parse(readPayload(path.join(work, 'journal.json')).toString('utf8')),
  );
  if (journal.token !== token) throw Error('Mismatched model journal token');
  const seen = new Set<string>();
  for (const entry of journal.entries) {
    assertRelativeSource(entry.file, journal.migration);
    if (seen.has(entry.file) || entry.old === entry.new)
      throw Error(`Invalid model journal entry for ${entry.file}`);
    seen.add(entry.file);
  }
  return journal;
}

function storePayload(file: string, bytes: string | Buffer): void {
  writeFileSync(file, bytes, { flag: 'wx', mode: 0o600, flush: true });
}

function stageReplacement(
  work: string,
  index: number,
  bytes: string | Buffer,
  mode: number,
): void {
  const staged = replacementPath(work, index);
  rmSync(staged, { force: true });
  const handle = openSync(staged, 'wx', 0o600);
  try {
    writeFileSync(handle, bytes);
    fchmodSync(handle, mode);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}

function cleanJournal(directory: string): void {
  const work = workPath(directory);
  if (entryAt(work)) {
    assertDirectory(work);
    rmSync(work, { recursive: true });
  }
  rmSync(path.join(directory, 'next-state'), { force: true });
}

function retireJournal(directory: string, token: string): void {
  // Retire before removing backups: an interruption leaves either a complete
  // recovery record or an idle gate with an unreferenced staging directory.
  writeTransactionState(directory, { phase: 'idle', token });
  cleanJournal(directory);
}

function syncSourceDirectories(root: string, directories: Set<string>) {
  // Include parents of any newly created nested source directories.
  for (const directory of directories) {
    syncDirectory(directory);
    if (directory !== root) directories.add(path.dirname(directory));
  }
}

function installImage(
  root: string,
  work: string,
  journal: Journal,
  image: Image,
  onMutation?: () => void,
) {
  const directories = new Set<string>();
  for (const [index, entry] of journal.entries.entries()) {
    const destination = path.join(root, entry.file);
    const current = sourceEntry(root, entry.file, journal.migration);
    const found = current ? digestOf(readFileSync(destination)) : null;
    const target = entry[image];
    const other = entry[image === 'new' ? 'old' : 'new'];
    const parent = path.dirname(destination);
    if (found === target) {
      // A previous publication/recovery may have reached this image without
      // flushing its directory entry before interruption.
      let directory = parent;
      while (!entryAt(directory)) directory = path.dirname(directory);
      directories.add(directory);
      continue;
    }
    if (found !== other)
      throw new ModelSourceChangedError(`模型文件已被外部修改：${entry.file}`);
    if (target === null) {
      onMutation?.();
      rmSync(destination);
    } else {
      const replacement = replacementPath(work, index);
      if (digestOf(readPayload(replacement)) !== target)
        throw Error(`Corrupt staged model file for ${entry.file}`);
      mkdirSync(parent, { recursive: true });
      // Stage first, then check the target again just before replacing it.
      const latest = sourceEntry(root, entry.file, journal.migration);
      if ((latest ? digestOf(readFileSync(destination)) : null) !== found)
        throw new ModelSourceChangedError(
          `模型文件已被外部修改：${entry.file}`,
        );
      onMutation?.();
      if (current) renameSync(replacement, destination);
      else linkSync(replacement, destination); // An addition must not clobber a new file.
    }
    directories.add(parent);
  }
  syncSourceDirectories(root, directories);
}

async function diskDigest(root: string) {
  return modelDigestOf(await readModelRootBytesUnchecked(root));
}

/** Undo an unfinished publication or finish a committed one. Caller holds the workspace lease. */
export async function recoverModelTransaction(
  modelDirectory: string,
): Promise<{ operationId: string; committed: boolean } | undefined> {
  const root = path.resolve(modelDirectory);
  const directory = transactionDirectory(root);
  try {
    const state = readTransactionState(root);
    if (!state || state.phase === 'idle') {
      if (entryAt(directory)) {
        assertDirectory(root);
        assertDirectory(directory);
        // A previous writer may have interrupted an idle transition before
        // the parent directory entry was flushed.
        syncDirectory(directory);
        cleanJournal(directory);
      }
      return undefined;
    }
    assertDirectory(root);
    const work = workPath(directory);
    const journal = readJournal(work, state.token);
    const committed = state.phase === 'committed';
    const image = committed ? 'new' : 'old';
    const expected = committed
      ? journal.newSourceDigest
      : journal.oldSourceDigest;
    const desired = loadImage(work, journal, image);
    const observed = new Map(
      (await readModelRootBytesUnchecked(root)).map((file) => [
        file.path,
        file.bytes,
      ]),
    );
    // Check *all* affected paths and the unaffected source in advance. If
    // another editor changed anything, preserve the journal and the scene.
    for (const [index, entry] of journal.entries.entries()) {
      sourceEntry(root, entry.file, journal.migration);
      const bytes = observed.get(entry.file);
      const found = bytes ? digestOf(bytes) : null;
      if (found !== entry.old && found !== entry.new)
        throw new ModelSourceChangedError(
          `模型文件已被外部修改：${entry.file}`,
        );
      const replacement = desired[index]!;
      if (replacement === null) observed.delete(entry.file);
      else observed.set(entry.file, replacement);
    }
    if (
      modelDigestOf([...observed].map(([path, bytes]) => ({ path, bytes }))) !==
      expected
    ) {
      throw new ModelSourceChangedError(
        'WORKSPACE_CHANGED: 磁盘上的模型已变更。',
      );
    }
    for (const [index, entry] of journal.entries.entries()) {
      const bytes = desired[index];
      if (bytes) stageReplacement(work, index, bytes, entry.mode);
    }
    installImage(root, work, journal, image);
    if ((await diskDigest(root)) !== expected)
      throw new ModelSourceChangedError(
        'WORKSPACE_CHANGED: 恢复期间磁盘上的模型已变更。',
      );
    retireJournal(directory, state.token);
    return { operationId: journal.operationId, committed };
  } catch (error) {
    if (error instanceof ModelTransactionUnknownError) throw error;
    throw new ModelTransactionUnknownError(error);
  }
}

/** Persistent variant of the guarded model write. Caller holds the workspace lease. */
export async function publishModelTransaction(
  modelDirectory: string,
  current: Pick<StableModelRoot, 'fileDigests' | 'digest'>,
  expectedSourceDigest: string,
  changes: readonly StagedFile[],
  transaction:
    | ModelTransactionOptions
    | {
        operationId: string;
        verifyMigration: (files: ModelRootBytes[]) => void;
      },
): Promise<void> {
  const operationId = operationIdSchema.parse(transaction.operationId);
  const migration = 'verifyMigration' in transaction;
  const root = path.resolve(modelDirectory);
  const directory = transactionDirectory(root);
  const work = workPath(directory);
  const token = randomUUID();
  assertDirectory(root);
  const state = readTransactionState(root);
  if (state && state.phase !== 'idle') throw new ModelTransactionUnknownError();
  if (!entryAt(directory)) {
    mkdirSync(directory, { mode: 0o700 });
    syncDirectory(root);
  }
  // An idle journal can only contain unpublished or already retired data.
  cleanJournal(directory);
  let mutating = false;
  try {
    mkdirSync(work, { mode: 0o700 });
    const entries = changes.map(({ file, content }, index) => {
      const entry = sourceEntry(root, file, migration);
      const oldBytes = entry ? readFileSync(path.join(root, file)) : null;
      const old = oldBytes === null ? null : digestOf(oldBytes);
      if (old !== (current.fileDigests[file] ?? null))
        throw new ModelSourceChangedError(`模型文件已被外部修改：${file}`);
      const next = content === null ? null : digestOf(content);
      if (oldBytes !== null)
        storePayload(payloadPath(work, 'old', index), oldBytes);
      const mode = entry ? entry.mode & 0o777 : 0o666 & ~process.umask();
      if (content !== null) {
        storePayload(payloadPath(work, 'new', index), content);
        stageReplacement(work, index, content, mode);
      }
      return { file, old, new: next, mode };
    });
    const journal: Journal = {
      version: 1,
      ...(migration && { migration: true as const }),
      token,
      operationId,
      oldSourceDigest: current.digest,
      newSourceDigest: expectedSourceDigest,
      entries,
    };
    storePayload(path.join(work, 'journal.json'), JSON.stringify(journal));
    syncDirectory(work);
    // Recovery is possible even if the first callback persists its receipt
    // and is interrupted before the first source replacement.
    writeTransactionState(directory, { phase: 'active', token });
    if (!migration) await transaction.prepared(expectedSourceDigest);
    if ((await diskDigest(root)) !== current.digest)
      throw new ModelSourceChangedError(
        'WORKSPACE_CHANGED: 写入期间磁盘上的模型已变更。',
      );
    if (!migration) await transaction.beforePublish();
    installImage(root, work, journal, 'new', () => {
      mutating = true;
    });
    const published = await readModelRootBytesUnchecked(root);
    if (modelDigestOf(published) !== expectedSourceDigest)
      throw new ModelSourceChangedError(
        'WORKSPACE_CHANGED: 写入期间磁盘上的模型已变更。',
      );
    if (migration) transaction.verifyMigration(published);
    writeTransactionState(directory, { phase: 'committed', token });
    retireJournal(directory, token);
  } catch (error) {
    try {
      const found = readTransactionState(root);
      if (found?.token === token && found.phase === 'active') {
        if (mutating) await recoverModelTransaction(root);
        else retireJournal(directory, token);
      } else if (mutating || (found && found.phase !== 'idle')) {
        // Once the committed flag exists, no cleanup failure is an ordinary
        // failed save. Keep evidence for the caller to reconcile the outcome.
        throw new ModelTransactionUnknownError();
      } else cleanJournal(directory);
    } catch (recoveryError) {
      throw new ModelTransactionUnknownError(
        new AggregateError([error, recoveryError]),
      );
    }
    throw error;
  }
}
