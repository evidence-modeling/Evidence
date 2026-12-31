import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { storySources } from '@evidence/model-core';
import { initializeWorkspace, readModelDirectory } from '@evidence/model-io';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { dispatch } from '../router.js';

let root: string;
let source: string;
let manifest: string;
const output: string[] = [];
const errors: string[] = [];
function run(...args: string[]) {
  return dispatch(['migrate', ...args], {
    cwd: root,
    color: false,
    stdout: (line) => output.push(line),
    stderr: (line) => errors.push(line),
  });
}

beforeEach(async () => {
  output.length = errors.length = 0;
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'evidence-migrate-')));
  const { document } = await readModelDirectory(
    path.resolve(
      import.meta.dirname,
      '../../../../libs/evidence-model-core/tests/fixtures/acceptance/procurement/.evidence/model',
    ),
  );
  document.assumptions = [
    {
      type: 'assumption',
      id: 'check-total',
      status: 'user_confirmed',
      category: 'pricing_and_derivation',
      impact: 'low',
      summary: 'Total reflects ordered quantity',
      rationale: 'Buyer confirmed this',
      currentChoice: 'As ordered',
      alternatives: [
        {
          id: 'delivered',
          label: 'As delivered',
          businessEffect: 'Price delivered items only',
        },
      ],
      targetRefs: [{ storyId: 'payment', stepId: 'confirmed' }],
    },
  ];
  const paths = await initializeWorkspace(root, document, {
    delivery: { githubWorkflows: false },
  });
  manifest = paths.manifest;
  const legacy = { ...document.manifest };
  delete legacy.storyFormat;
  writeFileSync(manifest, JSON.stringify(legacy));
  rmSync(paths.modelStories, { recursive: true });
  source = path.join(
    paths.model,
    'fulfillment-stories/fulfillment-story--payment.json',
  );
  mkdirSync(path.dirname(source));
  writeFileSync(
    source,
    JSON.stringify(
      storySources(document).fulfillmentStories.find((s) => s.id === 'payment'),
    ),
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('previews without writing, publishes from the new model once and restores the original sources', async () => {
  const original = readFileSync(source);
  const originalManifest = readFileSync(manifest);
  const contract = path.join(root, '.evidence/delivery/release/openapi.json');
  const destination = path.join(
    root,
    '.evidence/model/stories/story--payment.json',
  );
  expect(await run('--dry-run', '--json')).toBe(0);
  expect(JSON.parse(output.pop()!)).toMatchObject({
    status: 'preview',
    stories: ['payment'],
    rules: ['rule.total-amount'],
    references: [
      { sourceId: 'check-total', storyId: 'payment', stepId: 'confirmed' },
    ],
    files: expect.arrayContaining([
      'model.json',
      'stories/story--payment.json',
      'fulfillment-stories/fulfillment-story--payment.json',
    ]),
  });
  expect(readFileSync(manifest)).toEqual(originalManifest);
  expect(readFileSync(source)).toEqual(original);
  expect(existsSync(destination)).toBe(false);
  expect(existsSync(contract)).toBe(false);
  const status = await run('--json');
  expect(status, output.join('\n')).toBe(0);
  expect(JSON.parse(output.pop()!)).toMatchObject({
    status: 'migrated',
    backup: expect.any(String),
  });
  expect(JSON.parse(readFileSync(manifest, 'utf8')).storyFormat).toBe(2);
  expect(JSON.parse(readFileSync(destination, 'utf8'))).toMatchObject({
    id: 'payment',
    type: 'story',
  });
  expect(existsSync(source)).toBe(false);
  expect(
    JSON.parse(readFileSync(contract, 'utf8')).paths['/agreements'].post,
  ).toBeDefined();
  expect(
    existsSync(
      path.join(root, '.evidence/acceptance/evidence-acceptance.json'),
    ),
  ).toBe(true);
  expect(await run()).toBe(0);
  expect(output.pop()).toContain('Migration: current');
  expect(await run('--rollback')).toBe(0);
  expect(output.pop()).toContain('Migration: rolled_back');
  expect(readFileSync(source)).toEqual(original);
  expect(readFileSync(manifest)).toEqual(originalManifest);
  expect(existsSync(destination)).toBe(false);
  expect(errors).toEqual([]);
});

it('restores the original model if regeneration is blocked by workspace edits', async () => {
  const original = readFileSync(source);
  const originalManifest = readFileSync(manifest);
  const agents = path.join(root, 'AGENTS.md');
  const ownerContent = '<!-- EVIDENCE:START -->\nIncomplete section';
  writeFileSync(agents, ownerContent);
  expect(await run('--json')).toBe(1);
  expect(JSON.parse(output.pop()!)).toMatchObject({
    status: 'blocked',
    issues: expect.arrayContaining([
      expect.objectContaining({ path: 'delivery' }),
    ]),
  });
  expect(readFileSync(agents, 'utf8')).toBe(ownerContent);
  expect(readFileSync(source)).toEqual(original);
  expect(readFileSync(manifest)).toEqual(originalManifest);
  expect(
    existsSync(path.join(root, '.evidence/delivery/release/openapi.json')),
  ).toBe(false);
});

it('rejects conflicting options and reports blockers without replacing malformed sources', async () => {
  expect(await run('--dry-run', '--rollback')).toBe(1);
  expect(errors.pop()).toContain('mutually exclusive');
  writeFileSync(source, '{');
  expect(await run('--dry-run', '--json')).toBe(1);
  expect(JSON.parse(output.pop()!)).toMatchObject({
    status: 'blocked',
    issues: expect.arrayContaining([
      expect.objectContaining({
        path: expect.stringContaining('fulfillment-story--payment.json'),
      }),
    ]),
  });
  expect(await run()).toBe(1);
  expect(output.pop()).toContain('fulfillment-story--payment.json');
  expect(readFileSync(source, 'utf8')).toBe('{');
  expect(JSON.parse(readFileSync(manifest, 'utf8'))).not.toHaveProperty(
    'storyFormat',
  );
});
