import { createHash } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProcurementModel } from '@evidence/model-core/testing';
import {
  modelDigestOf,
  readModelRoot,
  readModelRootBytes,
  readStableModelRoot,
  writeModelDirectory,
} from '../index.js';

vi.mock('node:fs/promises', { spy: true });

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'evidence-model-source-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('model source selection', () => {
  it.each([false, true])(
    'returns original bytes in path order across read batches (reverse creation: %s)',
    async (reverse) => {
      const files = Array.from({ length: 42 }, (_, i) => ({
        path: `entities/${i % 3}/${String(i).padStart(2, '0')}.json`,
        bytes: Buffer.from([0xff, i, 0, 0x0d, 0x0a]),
      }));
      for (const file of reverse ? files.toReversed() : files) {
        const absolute = path.join(root, file.path);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, file.bytes);
      }
      const ignored = path.join(root, 'entities', 'generated');
      await mkdir(ignored);
      await writeFile(path.join(ignored, 'discard.json'), 'discard');
      const ordered = files.toSorted((a, b) => a.path.localeCompare(b.path));
      expect(await readModelRootBytes(root)).toEqual(ordered);
      await symlink(
        path.join(root, 'entities/0'),
        path.join(root, 'entities/link.json'),
        'junction',
      );
      await expect(readModelRootBytes(root)).rejects.toThrow(
        'MODEL_UNSAFE_PATH',
      );
    },
  );

  it.skipIf(process.platform === 'win32')(
    'rejects POSIX backslash filenames without overwriting their slash aliases',
    async () => {
      const document = createProcurementModel();
      await writeModelDirectory(root, document);
      const manifest = path.join(root, 'model.json');
      const original = await readFile(manifest, 'utf8');
      const nested = path.join(root, 'stories', 'nested', 'story.json');
      const literal = path.join(root, 'stories', 'nested\\story.json');
      await mkdir(path.dirname(nested), { recursive: true });
      const story = {
        type: 'story',
        title: 'Decision',
        provenance: 'record',
        inputs: {},
        scenes: [
          {
            id: 'decision',
            title: 'Decision',
            steps: [{ kind: 'narrative', id: 'decide', text: 'Approved.' }],
          },
        ],
      };
      const nestedBytes = JSON.stringify({ ...story, id: 'nested' });
      const literalBytes = JSON.stringify({ ...story, id: 'literal' });
      await writeFile(nested, nestedBytes);
      await writeFile(literal, literalBytes);
      document.manifest.name = 'Must not publish';
      await expect(readModelRoot(root)).rejects.toThrow(
        'contains a literal backslash',
      );
      await expect(writeModelDirectory(root, document)).rejects.toThrow(
        'contains a literal backslash',
      );
      expect(await readFile(manifest, 'utf8')).toBe(original);
      expect(await readFile(nested, 'utf8')).toBe(nestedBytes);
      expect(await readFile(literal, 'utf8')).toBe(literalBytes);
    },
  );

  it.each(['', 'stories', 'assumptions', 'disputes'])(
    'rejects a symlink in place of the model/%s directory',
    async (directory) => {
      const model = path.join(root, 'model');
      if (directory) await mkdir(model);
      const outside = path.join(root, 'outside');
      await mkdir(outside);
      const file = path.join(outside, 'external.json');
      await writeFile(file, '{}');
      await symlink(outside, path.join(model, directory), 'junction');
      await expect(readModelRoot(model)).rejects.toThrow(
        `MODEL_UNSAFE_PATH: ${path.join(model, directory)} is not a directory`,
      );
      await expect(
        writeModelDirectory(model, createProcurementModel()),
      ).rejects.toThrow('MODEL_UNSAFE_PATH');
      expect(await readFile(file, 'utf8')).toBe('{}');
    },
  );

  it('skips directory links, ignored segments and non-manifest root files', async () => {
    const model = path.join(root, 'model');
    await writeModelDirectory(model, createProcurementModel());
    const before = await readStableModelRoot(model);
    for (const relative of [
      'README.md',
      'scratch.json',
      'generated/output.json',
      'notes/draft.txt',
      'notes/.hidden/input.json',
      'notes/generated/output.json',
      'notes/__pycache__/cached.json',
    ]) {
      const file = path.join(model, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, '{');
    }
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'external.json'), '{}');
    await symlink(outside, path.join(model, 'shortcut'), 'junction');
    await symlink(outside, path.join(model, 'notes', 'link'), 'junction');
    expect(await before.rereadDigest()).toBe(before.digest);
    const result = await writeModelDirectory(model, before.document);
    expect(result.removed).toEqual([]);
  });

  it('reports each JSON file in an unknown tree without importing it', async () => {
    const document = createProcurementModel();
    await writeModelDirectory(root, document);
    const before = await readStableModelRoot(root);
    await mkdir(path.join(root, 'notes', 'drafts'), { recursive: true });
    const files = ['notes/drafts/one.json', 'notes/two.json'];
    for (const file of files)
      await writeFile(path.join(root, file), JSON.stringify(document.rules[0]));
    const after = await readStableModelRoot(root);
    expect(after.issues).toMatchObject(
      files.map((path) => ({ path, code: 'source.tree.unknown' })),
    );
    expect(after.document).toEqual(before.document);
    expect(after.sourcePaths).toEqual(before.sourcePaths);
    expect(after.digest).not.toBe(before.digest);
    expect(await before.rereadDigest()).toBe(after.digest);
  });
});

describe('readStableModelRoot', () => {
  it('parses and fingerprints the same source files, hashing the original bytes', async () => {
    await writeModelDirectory(root, createProcurementModel());
    const file = path.join(root, 'model.json');
    const manifest = await readFile(file);
    const offset = manifest.indexOf('"name": "') + '"name": "'.length;
    manifest[offset] = 0xff;
    await writeFile(file, manifest);

    const loaded = await readStableModelRoot(root, { verifyUnchanged: true });
    expect(loaded.issues).toEqual([]);
    expect(loaded).toMatchObject(await readModelRoot(root));
    expect(loaded.changedDuringRead).toBe(false);
    expect(loaded.fileDigests['model.json']).toBe(
      createHash('sha256').update(manifest).digest('hex'),
    );
    expect(Object.keys(loaded.fileDigests)).toEqual(
      loaded.files.map(({ path }) => path).sort(),
    );
    const bytes = await readModelRootBytes(root);
    expect(loaded.digest).toBe(
      modelDigestOf(bytes.map(({ path, bytes }) => ({ path, content: bytes }))),
    );
    expect(loaded.digest).toBe(
      `sha256:${createHash('sha256').update(JSON.stringify(loaded.fileDigests)).digest('hex')}`,
    );
  });

  it('reports a source added during the first pass without mixing the snapshots', async () => {
    await writeModelDirectory(root, createProcurementModel());
    const actual =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises',
      );
    vi.mocked(readFile).mockImplementationOnce(async (...args) => {
      const bytes = await actual.readFile(...args);
      await writeFile(path.join(root, 'rules', 'added.json'), '{}');
      return bytes;
    });

    const loaded = await readStableModelRoot(root, { verifyUnchanged: true });
    expect(loaded.changedDuringRead).toBe(true);
    expect(Object.keys(loaded.fileDigests)).not.toContain('rules/added.json');
    expect(await loaded.rereadDigest()).not.toBe(loaded.digest);
  });

  it('can defer verification and detect later changes through rereadDigest', async () => {
    await writeModelDirectory(root, createProcurementModel());
    vi.mocked(readFile).mockClear();
    const loaded = await readStableModelRoot(root);
    expect(vi.mocked(readFile)).toHaveBeenCalledTimes(loaded.files.length);
    expect(loaded.changedDuringRead).toBe(false);
    expect(await loaded.rereadDigest()).toBe(loaded.digest);

    await writeFile(path.join(root, 'model.json'), '{}');
    expect(await loaded.rereadDigest()).not.toBe(loaded.digest);
  });
});
