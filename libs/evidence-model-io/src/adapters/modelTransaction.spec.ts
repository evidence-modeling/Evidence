import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPaymentSource,
  createProcurementModel,
} from '@evidence/model-core/testing';
import type { ModelDirectorySnapshot } from './diskAdapter.js';

import {
  commitModelDirectory,
  ModelSourceChangedError,
  ModelTransactionUnknownError,
  readModelDirectory,
  readModelFingerprint,
  readModelRoot,
  recoverModelTransaction,
  writeModelDirectory,
} from '../index.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsp>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

const run = promisify(execFile);
const worker = fileURLToPath(
  new URL('./modelTransaction.fixture.mjs', import.meta.url),
);
const operationId = 'test-operation';

async function interrupt(
  root: string,
  stopAt: 'prepared' | 'partial' | 'unmarked' | 'committed',
) {
  await expect(
    run(
      process.execPath,
      [
        '--experimental-transform-types',
        '--conditions=@evidence/source',
        worker,
        root,
        stopAt,
      ],
      { timeout: 3000 },
    ),
  ).rejects.toMatchObject({ signal: 'SIGKILL', killed: false });
  return readFile(join(root, '.intent'), 'utf8');
}

function paymentRevision(id: string) {
  const model = createProcurementModel();
  model.stories = [
    {
      type: 'story',
      id: 'finance',
      title: '财务演练',
      provenance: 'simulation',
      inputs: {},
      composition: { rootStoryRef: id },
      scenes: [
        {
          id: 'root',
          title: '付款',
          steps: [
            { kind: 'reference', id: 'root', storyRef: id, bindings: {} },
          ],
        },
      ],
    },
    { ...createPaymentSource(), id },
  ];
  return model;
}

describe('model publication journal', () => {
  let root: string;
  let before: ModelDirectorySnapshot;
  let next: typeof before.document;
  let compositionFile: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'evidence-model-transaction-'));
    await writeModelDirectory(root, paymentRevision('payment'));
    before = await readModelDirectory(root);
    next = paymentRevision('revised-payment');
    next.manifest.name = 'New model';
    compositionFile = join(root, before.sourcePaths.get('finance')!);
    await writeFile(join(root, '.next.json'), JSON.stringify(next));
  });

  afterEach(async () => {
    vi.mocked(fs.renameSync).mockReset();
    vi.mocked(fsp.readFile).mockReset();
    await rm(root, { recursive: true, force: true });
  });

  it('restores the original story and its dependents when publication without a journal is interrupted', async () => {
    const interrupted = vi.mocked(fs.renameSync);
    const rename = interrupted.getMockImplementation()!;
    interrupted.mockImplementation((source, target) => {
      if (target === compositionFile && String(source).endsWith('/content'))
        throw Error('interrupted at composition publication');
      rename(source, target);
    });
    await expect(
      commitModelDirectory(root, next, {
        expectedDigest: before.sourceDigest,
        sourcePaths: before.sourcePaths,
      }),
    ).rejects.toThrow('interrupted at composition publication');
    expect((await readModelDirectory(root)).files).toEqual(before.files);
    const files = await fsp.readdir(root, { recursive: true });
    expect(files.some((file) => file.includes('.stage-'))).toBe(false);
  });

  it.each(['prepared', 'partial'] as const)(
    'recovers the whole previous model after SIGKILL at %s',
    async (stopAt) => {
      const expected = await interrupt(root, stopAt);
      expect(expected).not.toBe(before.sourceDigest);
      const manifest = JSON.parse(
        await readFile(join(root, 'model.json'), 'utf8'),
      );
      expect(manifest.name).toBe(
        stopAt === 'prepared'
          ? before.document.manifest.name
          : next.manifest.name,
      );
      expect(await readFile(compositionFile, 'utf8')).toContain('"payment"');
      await expect(readModelDirectory(root)).rejects.toBeInstanceOf(
        ModelTransactionUnknownError,
      );
      await expect(readModelRoot(root)).rejects.toBeInstanceOf(
        ModelTransactionUnknownError,
      );
      await expect(readModelFingerprint(root)).rejects.toBeInstanceOf(
        ModelTransactionUnknownError,
      );
      await expect(recoverModelTransaction(root)).resolves.toEqual({
        operationId,
        committed: false,
      });
      expect((await readModelDirectory(root)).files).toEqual(before.files);
      await expect(recoverModelTransaction(root)).resolves.toBeUndefined();
    },
  );

  it('restores removed and newly added files when all replacements ran without a commit marker', async () => {
    await interrupt(root, 'unmarked');
    const oldStoryFile = join(root, before.sourcePaths.get('payment')!);
    await expect(readFile(oldStoryFile)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await readFile(compositionFile, 'utf8')).toContain(
      '"revised-payment"',
    );
    await expect(recoverModelTransaction(root)).resolves.toEqual({
      operationId,
      committed: false,
    });
    expect((await readModelDirectory(root)).files).toEqual(before.files);
  });

  it('keeps the complete new version after SIGKILL following the durable commit marker', async () => {
    const expected = await interrupt(root, 'committed');
    await expect(recoverModelTransaction(root)).resolves.toEqual({
      operationId,
      committed: true,
    });
    const after = await readModelDirectory(root);
    expect(after.document.manifest).toEqual(next.manifest);
    expect(after.document.stories).toEqual(next.stories);
    expect(after.sourceDigest).toBe(expected);
    expect(after.issues).toEqual([]);
  });

  it.each(['partial', 'committed'] as const)(
    'preserves external edits after interruption at %s',
    async (stopAt) => {
      await interrupt(root, stopAt);
      const manifestFile = join(root, 'model.json');
      const manifest = await readFile(manifestFile, 'utf8');
      const external = `${await readFile(compositionFile, 'utf8')}\n `;
      await writeFile(compositionFile, external);
      await expect(recoverModelTransaction(root)).rejects.toBeInstanceOf(
        ModelTransactionUnknownError,
      );
      expect(await readFile(compositionFile, 'utf8')).toBe(external);
      expect(await readFile(manifestFile, 'utf8')).toBe(manifest);
      await expect(readModelDirectory(root)).rejects.toBeInstanceOf(
        ModelTransactionUnknownError,
      );
    },
  );

  it('does not alter an interrupted publication when an unaffected source was edited', async () => {
    await interrupt(root, 'partial');
    const unchanged = join(
      root,
      before.files.find(({ path }) => path.startsWith('rules/'))!.path,
    );
    const external = `${await readFile(unchanged, 'utf8')}\n `;
    await writeFile(unchanged, external);
    await expect(recoverModelTransaction(root)).rejects.toBeInstanceOf(
      ModelTransactionUnknownError,
    );
    expect(await readFile(unchanged, 'utf8')).toBe(external);
    expect(
      JSON.parse(await readFile(join(root, 'model.json'), 'utf8')).name,
    ).toBe(next.manifest.name);
  });

  it('rejects symlinked affected paths without writing to the external destination', async () => {
    await interrupt(root, 'partial');
    const external = join(root, '.external');
    await writeFile(external, await readFile(compositionFile));
    await rm(compositionFile);
    await symlink(external, compositionFile);
    await expect(recoverModelTransaction(root)).rejects.toBeInstanceOf(
      ModelTransactionUnknownError,
    );
    expect(fs.lstatSync(compositionFile).isSymbolicLink()).toBe(true);
    expect(await readFile(external, 'utf8')).toContain('"payment"');
  });

  it('rethrows an ordinary failure after rolling back the earlier replacement', async () => {
    const rename = vi.mocked(fs.renameSync).getMockImplementation()!;
    const failure = Error('injected rename failure');
    vi.mocked(fs.renameSync).mockImplementation((source, destination) => {
      if (
        destination === compositionFile &&
        String(source).includes('/replacement-')
      )
        throw failure;
      rename(source, destination);
    });
    await expect(
      commitModelDirectory(root, next, {
        expectedDigest: before.sourceDigest,
        sourcePaths: before.sourcePaths,
        transaction: { operationId, prepared: vi.fn(), beforePublish: vi.fn() },
      }),
    ).rejects.toBe(failure);
    expect((await readModelDirectory(root)).files).toEqual(before.files);
    await expect(recoverModelTransaction(root)).resolves.toBeUndefined();
  });

  it('rejects a scan that straddles an entire transaction, even without verification enabled', async () => {
    const { promise: didRead, resolve: notifyRead } =
      Promise.withResolvers<void>();
    const { promise: continueRead, resolve: resume } =
      Promise.withResolvers<void>();
    const read = vi.mocked(fsp.readFile).getMockImplementation()!;
    const manifest = join(root, 'model.json');
    let waiting = false;
    vi.mocked(fsp.readFile).mockImplementation(async (...args) => {
      if (args[0] !== manifest || waiting) return read(...args);
      waiting = true;
      const bytes = await read(...args);
      notifyRead();
      await continueRead;
      return bytes;
    });
    const reading = readModelDirectory(root);
    try {
      await Promise.race([
        didRead,
        reading.then(() => {
          throw Error('The read did not pause');
        }),
      ]);
      const result = await commitModelDirectory(root, next, {
        expectedDigest: before.sourceDigest,
        sourcePaths: before.sourcePaths,
        transaction: { operationId, prepared: vi.fn(), beforePublish: vi.fn() },
      });
      expect(result.sourceDigest).toBe(
        (await readModelDirectory(root)).sourceDigest,
      );
    } finally {
      resume();
    }
    await expect(reading).rejects.toBeInstanceOf(ModelTransactionUnknownError);
  });

  it('aborts publication if JSON appears in an unknown tree after preparation', async () => {
    const file = join(root, 'notes', 'draft.json');
    await fsp.mkdir(join(root, 'notes'));
    await expect(
      commitModelDirectory(root, next, {
        expectedDigest: before.sourceDigest,
        transaction: {
          operationId,
          prepared: () => writeFile(file, '{}'),
          beforePublish: vi.fn(),
        },
      }),
    ).rejects.toBeInstanceOf(ModelSourceChangedError);
    expect(await readFile(file, 'utf8')).toBe('{}');
    await rm(file);
    expect((await readModelDirectory(root)).files).toEqual(before.files);
  });

  it('checks cancellation last and discards the journal without changing any model file', async () => {
    const failure = Error('cancelled');
    const prepared = vi.fn(async (expected: string) => {
      expect(expected).not.toBe(before.sourceDigest);
      expect(await readFile(join(root, 'model.json'), 'utf8')).toBe(
        before.files.find(({ path }) => path === 'model.json')!.content,
      );
    });
    const beforePublish = vi.fn(() => {
      expect(prepared).toHaveBeenCalledOnce();
      throw failure;
    });
    await expect(
      commitModelDirectory(root, next, {
        expectedDigest: before.sourceDigest,
        sourcePaths: before.sourcePaths,
        transaction: { operationId, prepared, beforePublish },
      }),
    ).rejects.toBe(failure);
    expect(beforePublish).toHaveBeenCalledOnce();
    expect((await readModelDirectory(root)).files).toEqual(before.files);
    await expect(recoverModelTransaction(root)).resolves.toBeUndefined();
  });
});
