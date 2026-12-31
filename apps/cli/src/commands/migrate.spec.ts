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
import { parseSuite, resolveFlow } from '@evidence/acceptance';
import {
  storyExecutionIndex,
  storySources,
} from '@evidence/model-core/testing';
import {
  initializeWorkspace,
  migrateModelDirectory,
  readModelDirectory,
  type ModelMigrationReport,
} from '@evidence/model-io';
import { migrationDeliveryProjector } from '@evidence/runtime';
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

const fixture = () =>
  readModelDirectory(
    path.resolve(
      import.meta.dirname,
      '../../../../libs/evidence-model-core/tests/fixtures/acceptance/procurement/.evidence/model',
    ),
  );

beforeEach(async () => {
  output.length = errors.length = 0;
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'evidence-migrate-')));
  const { document } = await fixture();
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
  expect(await run('--dry-run', '--json'), output.join('\n')).toBe(0);
  const preview: ModelMigrationReport = JSON.parse(output.pop()!);
  const impact = new Map(
    preview.deliveryImpact?.map((item) => [item.dimension, item]),
  );
  for (const dimension of [
    'operations',
    'requestSchemas',
    'responseSchemas',
    'authorization',
    'positiveSteps',
    'negativeSteps',
    'bruno',
    'ruleResults',
  ] as const) {
    const item = impact.get(dimension)!;
    expect(item.before.count, dimension).toBeGreaterThan(0);
    expect(item.after).toEqual(item.before);
    expect(item).toMatchObject({ added: [], removed: [], changed: [] });
  }
  expect(preview).toMatchObject({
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
    deliveryImpact: preview.deliveryImpact,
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

it('blocks a changed calculation, HTTP expectations and Bruno requests before backup', async () => {
  const model = path.dirname(manifest);
  const project = migrationDeliveryProjector(root);
  const original = readFileSync(source);
  const result = await migrateModelDirectory(model, {
    projectDelivery(document) {
      if (document.manifest.storyFormat !== 2) return project(document);
      const rules = document.rules.map((rule) => ({
        ...rule,
        expression: `(${rule.expression}) + 1.0`,
      }));
      return project({ ...document, rules });
    },
  });
  expect(result.status).toBe('blocked');
  expect(result.issues.map(({ path }) => path)).toEqual(
    expect.arrayContaining([
      'delivery.ruleResults',
      'delivery.positiveSteps',
      'delivery.bruno',
    ]),
  );
  expect(
    result.deliveryImpact?.find((row) => row.dimension === 'ruleResults')
      ?.changed,
  ).toContainEqual(expect.stringContaining('rule.total-amount'));
  expect(existsSync(path.join(model, '.model.backup-stories-v1.json'))).toBe(
    false,
  );
  expect(readFileSync(source)).toEqual(original);
});

it('preserves the GET shape of archived collections and nested singleton samples', async () => {
  const { document } = await fixture();
  const model = path.dirname(manifest);
  rmSync(source);
  const write = (dir: string, value: unknown) => {
    mkdirSync(path.join(model, dir), { recursive: true });
    const file = path.join(model, dir, 'old.json');
    writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const { sourceOrder: _paymentOrder, ...payment } =
    storyExecutionIndex(document).issueStories[0]!;
  write('stories', payment);
  const { sourceOrder: _queryOrder, ...query } =
    storyExecutionIndex(document).readStories[0]!;
  const file = write('read-stories', {
    ...query,
    steps: payment.steps.map((s, i) => ({
      id: 'get-' + i,
      sequence: i + 1,
      actorRef: s.actorRef,
      readKind: i ? 'contextual_collection' : 'top_level_collection',
      targetEntityRef: s.workObjectRef,
      sourceStepRef: 'payment#' + s.id,
    })),
  });
  const original = readFileSync(file);
  expect(await run('--dry-run'), output.join('\n')).toBe(0);
  expect(output.pop()).toContain('authorization:');
  expect(await run('--json'), output.join('\n')).toBe(0);
  const migrated = await readModelDirectory(model);
  const [all, requests, receipt] = storyExecutionIndex(migrated.document)
    .readStories[0]!.steps;
  expect(all).not.toHaveProperty('sourceStepRef');
  expect(requests).toMatchObject({
    readKind: 'contextual_collection',
    sourceStepRef: 'payment#signed',
  });
  expect(receipt).toMatchObject({
    readKind: 'contextual_detail',
    sourceStepRef: 'payment#confirmed',
  });
  const plan = parseSuite(
    readFileSync(
      path.join(root, '.evidence/acceptance/evidence-acceptance.json'),
      'utf8',
    ),
  );
  const flow = resolveFlow(plan, query.id);
  expect(flow.steps.at(-1)!.route.id).toMatch(/^route\.read-from-/);
  expect(await run('--rollback')).toBe(0);
  expect(readFileSync(file)).toEqual(original);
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
