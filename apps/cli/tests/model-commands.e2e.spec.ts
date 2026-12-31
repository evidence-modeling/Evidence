import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';

const cli = path.resolve(import.meta.dirname, '../dist/cli.js');
const fixture = path.resolve(
  import.meta.dirname,
  '../../../libs/evidence-model-core/tests/fixtures/acceptance/procurement/.evidence/model',
);
let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'evidence-model-cli-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const run = (args: string[], cwd = root) =>
  promisify(execFile)(process.execPath, [cli, ...args], {
    cwd,
    timeout: 15000,
  });

it('initializes an existing directory explicitly and refuses to replace it', async () => {
  await writeFile(path.join(root, 'code'), 'owner content');
  await expect(run(['inspect'])).rejects.toMatchObject({
    stderr: expect.stringContaining('WORKSPACE_NOT_FOUND'),
  });
  await run(['init', '--name', 'Example']);
  const manifest = JSON.parse(
    await readFile(path.join(root, '.evidence/model/model.json'), 'utf8'),
  );
  expect(manifest.storyFormat).toBe(2);
  await expect(run(['migrate'])).rejects.toMatchObject({
    stderr: expect.stringContaining('Unknown command: migrate'),
  });
  const { stdout } = await run(['inspect', '--json']);
  expect(JSON.parse(stdout)).toMatchObject({
    modelName: 'Example',
    entities: 0,
  });
  await expect(run(['init'])).rejects.toMatchObject({
    stderr: expect.stringContaining('WORKSPACE_ALREADY_EXISTS'),
  });
  expect(await readdir(root)).toEqual(['.evidence', '.github', 'code']);
  expect(await readFile(path.join(root, 'code'), 'utf8')).toBe('owner content');
  expect(await readdir(path.join(root, '.github/workflows'))).toEqual([
    'evidence-acceptance.yml',
    'evidence-contract-fuzz.yml',
    'evidence-contract-gate.yml',
  ]);
});

it('reports unsupported sources without suggesting a conversion command', async () => {
  const model = path.join(root, '.evidence/model');
  await cp(fixture, model, { recursive: true });
  const manifest = path.join(model, 'model.json');
  const source = JSON.parse(await readFile(manifest, 'utf8'));
  delete source.storyFormat;
  await writeFile(manifest, JSON.stringify(source));
  await mkdir(path.join(model, 'journeys'));
  await writeFile(path.join(model, 'journeys/old.json'), '{}');
  const checked = run(['check']);
  await expect(checked).rejects.toMatchObject({
    stderr: expect.stringContaining('model.json: Expected storyFormat 2'),
  });
  await expect(checked).rejects.toMatchObject({
    stderr: expect.stringContaining('journeys/old.json: Retired story'),
  });
  await expect(checked).rejects.toMatchObject({
    stderr: expect.not.stringContaining('migrate'),
  });
});

it('initializes a workspace without GitHub workflows when requested', async () => {
  await run(['init', '--no-github']);
  expect(await readdir(root)).toEqual(['.evidence']);
});

it('derives a checked snapshot and lineage inside .evidence from a nested cwd', async () => {
  await cp(fixture, path.join(root, '.evidence/model'), { recursive: true });
  const code = path.join(root, 'code');
  await mkdir(code);
  await run(['compile', '--compact'], code);
  await run(['lineage'], code);
  const compiled = await readFile(
    path.join(root, '.evidence/derived/model.json'),
    'utf8',
  );
  expect(compiled.trim().split('\n')).toHaveLength(1);
  expect(JSON.parse(compiled).entities.length).toBeGreaterThan(0);
  expect(
    JSON.parse(
      await readFile(path.join(root, '.evidence/derived/lineage.json'), 'utf8'),
    ),
  ).toBeTypeOf('object');
  expect(await readdir(code)).toEqual([]);
});

it('runs the compiled check command without loading interactive or delivery services', async () => {
  const hook = path.join(root, 'check-loads.mjs');
  await writeFile(
    hook,
    "import { registerHooks } from 'node:module';\n" +
      'registerHooks({resolve(name, context, next) {\n' +
      "  if (['@evidence/runtime', '@evidence/agent', '@evidence/mcp', '@evidence/delivery-pipeline','@evidence/acceptance'].includes(name)) throw Error('Unexpected dependency: '+name);\n" +
      '  return next(name, context);\n' +
      '}});\n',
  );
  await cp(fixture, path.join(root, '.evidence/model'), { recursive: true });
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', pathToFileURL(hook).href, cli, 'check', '--json'],
    { cwd: root, timeout: 15000 },
  );
  expect(JSON.parse(stdout)).toMatchObject({ valid: true });
});
