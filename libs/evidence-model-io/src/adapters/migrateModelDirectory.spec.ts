import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  serializeDomainModel,
  storyCompositions,
  storyExecutionIndex,
  storySources,
} from '@evidence/model-core';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import {
  commitModelDirectory,
  migrateModelDirectory,
  modelDigestOf,
  readModelDirectory,
  readModelRootBytes,
  writeModelDirectory,
} from '../index.js';

let root: string;
const legacyPayment = 'fulfillment-stories/nested/custom.json';
const legacyReview = 'business-stories/review.json';
const payment = 'stories/story--payment.json';
const review = 'stories/story--review.json';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'evidence-migrate-'));
  const model = createRehearsablePaymentModel();
  const { fulfillmentStories } = storySources(model);
  const manifest = { ...model.manifest };
  delete manifest.storyFormat;
  const business = {
    type: 'business_story',
    id: 'review',
    title: '付款记录',
    provenance: 'record',
    inputs: {},
    scenes: [
      {
        kind: 'narrative',
        id: 'intro',
        sectionId: 'start',
        title: '开始',
        text: '分两次付款。',
      },
      ...['deposit', 'balance'].map((id) => ({
        kind: 'fulfillment',
        id,
        sectionId: 'run',
        title: '付款',
        storyRef: 'payment',
        bindings: {},
      })),
    ],
  };
  const files = [
    ...serializeDomainModel(model).filter(
      ({ path }) => path !== 'model.json' && !path.startsWith('stories/'),
    ),
    { path: 'model.json', content: JSON.stringify(manifest) },
    {
      path: legacyPayment,
      content: ` ${JSON.stringify(fulfillmentStories[0])}\r\n`,
    },
    { path: legacyReview, content: JSON.stringify(business) },
    { path: 'generated/keep.json', content: 'unmanaged' },
  ];
  for (const file of files) {
    const absolute = join(root, file.path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, file.content);
  }
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('keeps the legacy reader explicit, previews without writes and restores the byte-exact original revision', async () => {
  const before = await readModelRootBytes(root);
  const names = await readdir(root);
  expect((await readModelDirectory(root)).issues).toContainEqual(
    expect.objectContaining({ code: 'story.format' }),
  );
  const model = createRehearsablePaymentModel();
  await expect(writeModelDirectory(root, model)).rejects.toThrow('model.json');
  await expect(commitModelDirectory(root, model)).rejects.toThrow('model.json');
  const preview = await migrateModelDirectory(root, { dryRun: true });
  expect(preview).toMatchObject({
    status: 'preview',
    issues: [],
    files: [legacyPayment, legacyReview, 'model.json', payment, review].sort(),
    stories: ['review', 'payment'],
  });
  expect(await readdir(root)).toEqual(names);
  expect(await readModelRootBytes(root)).toEqual(before);
  let deliveries = 0;
  const regenerate = async () => {
    const saved = await readModelDirectory(root);
    expect(saved.issues).toEqual([]);
    expect(saved.document.manifest.storyFormat).toBe(2);
    deliveries++;
  };
  const result = await migrateModelDirectory(root, { regenerate });
  expect(result).toMatchObject({
    status: 'migrated',
    issues: [],
    files: preview.files,
  });
  const backup = await readFile(result.backup!);
  const migrated = await readModelRootBytes(root);
  expect(
    JSON.parse(await readFile(join(root, review), 'utf8')).scenes,
  ).toMatchObject([
    { id: 'start', steps: [{ kind: 'narrative', text: '分两次付款。' }] },
    {
      id: 'run',
      steps: [
        { kind: 'reference', id: 'deposit', storyRef: 'payment' },
        { kind: 'reference', id: 'balance', storyRef: 'payment' },
      ],
    },
  ]);
  expect(
    JSON.parse(await readFile(join(root, payment), 'utf8')).scenes[0].steps[0],
  ).toMatchObject({ kind: 'operation', operation: { action: 'create' } });
  expect(await migrateModelDirectory(root, { regenerate })).toMatchObject({
    status: 'current',
    files: [],
  });
  expect(deliveries).toBe(1);
  expect(await readModelRootBytes(root)).toEqual(migrated);
  expect(await migrateModelDirectory(root, { rollback: true })).toMatchObject({
    status: 'rolled_back',
    issues: [],
  });
  expect(await readModelRootBytes(root)).toEqual(before);
  expect(await readFile(result.backup!)).toEqual(backup);
  expect(await readFile(join(root, 'generated/keep.json'), 'utf8')).toBe(
    'unmanaged',
  );
});

async function writeHistoricalSources() {
  await rm(join(root, legacyPayment));
  await rm(join(root, legacyReview));
  const story = storyExecutionIndex(createRehearsablePaymentModel())
    .issueStories[0]!;
  const sign = story.steps[0]!;
  const confirm = story.steps[2]!;
  const branch = {
    ...story,
    id: 'late',
    kind: 'breach_branch',
    forkedFrom: { storyId: story.id, stepId: 'request', reason: '付款超时' },
    steps: [
      {
        ...confirm,
        id: 'late-confirm',
        sequence: 1,
        basedOn: ['payment#request'],
      },
    ],
  };
  const receipt = {
    ...story,
    id: 'receipt',
    prerequisites: [{ storyId: story.id, alias: 'first' }],
    steps: [{ ...confirm, sequence: 1, basedOn: ['first#request'] }],
  };
  const journey = {
    type: 'journey',
    id: 'review',
    title: '付款记录',
    rootStoryId: receipt.id,
    prerequisiteBindings: [
      {
        targetRef: 'first',
        providerStoryId: story.id,
        stepId: 'request',
        instanceOverrides: { label: '第一次付款' },
      },
    ],
  };
  const query = {
    type: 'read_story',
    id: 'read.payments',
    title: '查阅付款',
    origin: 'ai_derived',
    primaryContextRef: story.primaryContextRef,
    prerequisites: [{ storyId: journey.id }],
    steps: [
      {
        id: 'get-1',
        sequence: 1,
        actorRef: sign.actorRef,
        readKind: 'contextual_collection',
        targetEntityRef: sign.workObjectRef,
      },
    ],
  };
  for (const [file, source] of Object.entries({
    // The existing filename is the *journey's* canonical destination.
    [review]: story,
    'stories/branch.json': branch,
    'stories/custom/receipt.json': receipt,
    'read-stories/query.json': query,
    'journeys/payment.json': journey,
  })) {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `  ${JSON.stringify(source)}\r\n`);
  }
  return { story, branch, receipt, query, journey };
}

it('converts independent step, query and journey files without changing IDs, bindings or existing path owners', async () => {
  const { story, branch, receipt, query, journey } =
    await writeHistoricalSources();
  const before = await readModelRootBytes(root);
  expect((await readModelDirectory(root)).issues).toContainEqual(
    expect.objectContaining({ code: 'story.format' }),
  );
  const preview = await migrateModelDirectory(root, { dryRun: true });
  expect(preview).toMatchObject({ status: 'preview', issues: [] });
  expect(preview.stories.sort()).toEqual(
    [story.id, branch.id, receipt.id, query.id, journey.id].sort(),
  );
  expect(await readModelRootBytes(root)).toEqual(before);
  const result = await migrateModelDirectory(root);
  expect(result).toMatchObject({ status: 'migrated', issues: [] });
  const { document, issues, files } = await readModelDirectory(root);
  expect(issues).toEqual([]);
  const { issueStories, readStories } = storyExecutionIndex(document);
  expect(issueStories).toEqual(
    expect.arrayContaining([
      expect.objectContaining(story),
      expect.objectContaining(branch),
      expect.objectContaining(receipt),
    ]),
  );
  expect(readStories).toMatchObject([query]);
  expect(storyCompositions(document)).toEqual([
    { ...journey, roleBindings: [] },
  ]);
  expect(
    files.some(({ path }) => /^(read-stories|journeys)\//.test(path)),
  ).toBe(false);
  expect(JSON.parse(await readFile(join(root, review), 'utf8'))).toMatchObject({
    id: story.id,
    scenes: [{ steps: story.steps.map(({ id }) => ({ id })) }],
  });
  expect(await migrateModelDirectory(root, { rollback: true })).toMatchObject({
    status: 'rolled_back',
    issues: [],
  });
  expect(await readModelRootBytes(root)).toEqual(before);
});

it('migrates a legacy member address into an authored detail read without retaining a list parent', async () => {
  const { story, query } = await writeHistoricalSources();
  const [step] = query.steps;
  const file = 'read-stories/query.json';
  await writeFile(
    join(root, file),
    JSON.stringify({
      ...query,
      prerequisites: [{ storyId: story.id }],
      steps: [{ ...step, sourceStepRef: 'payment#sign' }],
    }),
  );
  const result = await migrateModelDirectory(root, {
    historicalRoutes: () => [
      {
        id: 'route.read-from-payment',
        method: 'GET',
        entityRef: step!.targetEntityRef,
        contextRef: query.primaryContextRef,
        path: '/payments/{id}/contract',
        responseShape: 'item',
        parameterEntityRefs: {},
      },
    ],
  });
  expect(result).toMatchObject({ status: 'migrated', issues: [] });
  const { document } = await readModelDirectory(root);
  const operation = document.stories.find(({ id }) => id === query.id)!
    .scenes[0]!.steps[0]!;
  expect(operation).toMatchObject({
    operation: { action: 'read', cardinality: 'one' },
    readKind: 'contextual_detail',
    targetRef: 'payment#sign',
  });
  expect(operation).not.toHaveProperty('parentRef');
});

it.each([
  ['read-stories/query.json', { sourceOrder: 1 }],
  ['read-stories/query.json', { id: 'review' }],
  ['journeys/payment.json', { rootStoryId: 'unknown' }],
  ['journeys/payment.json', { status: 'NEEDS_REBIND' }],
] as const)(
  'rejects invalid historical source %s: %j',
  async (file, change) => {
    const { journey, query } = await writeHistoricalSources();
    const original = file === 'journeys/payment.json' ? journey : query;
    await writeFile(
      join(root, file),
      JSON.stringify({ ...original, ...change }),
    );
    const before = await readModelRootBytes(root);
    const result = await migrateModelDirectory(root);
    expect(result.status).toBe('blocked');
    expect(result.issues).toContainEqual(
      expect.objectContaining({ path: file }),
    );
    expect(result.backup).toBeUndefined();
    expect(await readModelRootBytes(root)).toEqual(before);
  },
);

it('does not infer a format from unversioned scenes or a misfiled journey', async () => {
  const { journey } = await writeHistoricalSources();
  const catalog = serializeDomainModel(createRehearsablePaymentModel());
  const source = catalog.find(({ path }) => path === payment)!;
  await writeFile(join(root, review), source.content);
  const misplaced = 'stories/misplaced.json';
  await writeFile(
    join(root, misplaced),
    JSON.stringify({ ...journey, id: 'other' }),
  );
  const before = await readModelRootBytes(root);
  const result = await migrateModelDirectory(root);
  expect(result.status).toBe('blocked');
  for (const path of [review, misplaced])
    expect(result.issues).toContainEqual(
      expect.objectContaining({ path, code: 'story.shape' }),
    );
  expect(await readModelRootBytes(root)).toEqual(before);
});

it('does not write a backup on projection failure or require a projector to recover', async () => {
  const before = await readModelRootBytes(root);
  const names = await readdir(root);
  const projectDelivery = () => {
    throw Error('projection unavailable');
  };
  for (const dryRun of [true, false]) {
    expect(
      await migrateModelDirectory(root, { dryRun, projectDelivery }),
    ).toMatchObject({
      status: 'blocked',
      issues: [{ path: 'delivery.before', message: 'projection unavailable' }],
    });
    expect(await readdir(root)).toEqual(names);
    expect(await readModelRootBytes(root)).toEqual(before);
  }
  expect((await migrateModelDirectory(root)).status).toBe('migrated');
  expect(
    (await migrateModelDirectory(root, { rollback: true, projectDelivery }))
      .status,
  ).toBe('rolled_back');
  expect(await readModelRootBytes(root)).toEqual(before);
});

it('rolls back a failed delivery and allows retry without replacing the immutable backup', async () => {
  const before = await readModelRootBytes(root);
  const failed = await migrateModelDirectory(root, {
    regenerate: async () => {
      throw Error('delivery failed');
    },
  });
  expect(failed).toMatchObject({
    status: 'blocked',
    issues: [{ path: 'delivery', message: 'delivery failed' }],
  });
  expect(await readModelRootBytes(root)).toEqual(before);
  const backup = await readFile(failed.backup!);
  expect(await migrateModelDirectory(root)).toMatchObject({
    status: 'migrated',
    backup: failed.backup,
  });
  expect(await readFile(failed.backup!)).toEqual(backup);
});

it('will not roll back over edits made since migration, including changes outside the story tree', async () => {
  const result = await migrateModelDirectory(root);
  expect(result.status).toBe('migrated');
  const rule = (await readModelRootBytes(root)).find(({ path }) =>
    path.startsWith('rules/'),
  )!;
  await writeFile(join(root, rule.path), `${rule.bytes.toString()} `);
  const edited = await readModelRootBytes(root);
  expect(await migrateModelDirectory(root, { rollback: true })).toMatchObject({
    status: 'blocked',
    issues: [{ path: result.backup }],
  });
  expect(await readModelRootBytes(root)).toEqual(edited);
});

it('preserves a concurrent edit rather than forcing a delivery rollback', async () => {
  const edited = join(root, payment);
  const result = await migrateModelDirectory(root, {
    regenerate: async () => {
      await writeFile(edited, 'edited externally');
      throw Error('delivery interrupted');
    },
  });
  expect(result.status).toBe('blocked');
  expect(result.issues).toContainEqual({
    path: 'delivery',
    message: 'delivery interrupted',
  });
  expect(await readFile(edited, 'utf8')).toBe('edited externally');
  expect(
    JSON.parse(await readFile(join(root, 'model.json'), 'utf8')).storyFormat,
  ).toBe(2);
});

it.each(['unresolved', 'rebind'])(
  'blocks %s references and names the source before creating a backup',
  async (kind) => {
    const path = join(root, legacyReview);
    const source = JSON.parse(await readFile(path, 'utf8'));
    if (kind === 'rebind')
      source.assembly = { rootStoryRef: 'payment', status: 'NEEDS_REBIND' };
    else source.scenes[1].storyRef = 'unknown';
    await writeFile(path, JSON.stringify(source));
    const before = await readModelRootBytes(root);
    const report = await migrateModelDirectory(root, { dryRun: true });
    expect(report.status).toBe('blocked');
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        path: legacyReview,
        message: expect.stringMatching(
          kind === 'rebind' ? /NEEDS_REBIND/ : /unknown/,
        ),
      }),
    );
    expect(await readModelRootBytes(root)).toEqual(before);
  },
);

it('requires a versioned manifest even if no story files exist', async () => {
  await rm(join(root, legacyReview));
  await rm(join(root, legacyPayment));
  expect((await readModelDirectory(root)).issues).toContainEqual(
    expect.objectContaining({ code: 'story.format' }),
  );
  expect(await migrateModelDirectory(root)).toMatchObject({
    status: 'migrated',
    files: ['model.json'],
    stories: [],
  });
  expect((await readModelDirectory(root)).issues).toEqual([]);
});

it('rejects changed semantics even when the supplied backup digest matches its bytes', async () => {
  const files = (await readModelDirectory(root)).files;
  const result = await migrateModelDirectory(root);
  const backup = JSON.parse(await readFile(result.backup!, 'utf8'));
  const file = files.find(({ path }) => path === legacyReview)!;
  file.content = file.content.replace('分两次付款。', '付款。');
  backup.files = files.filter(({ path }) =>
    [legacyReview, legacyPayment, 'model.json'].includes(path),
  );
  backup.before = modelDigestOf(files);
  await chmod(result.backup!, 0o600);
  await writeFile(result.backup!, JSON.stringify(backup));
  const before = await readModelRootBytes(root);
  const rollback = await migrateModelDirectory(root, { rollback: true });
  expect(rollback).toMatchObject({
    status: 'blocked',
    issues: [{ path: 'businessStories.review' }],
  });
  expect(await readModelRootBytes(root)).toEqual(before);
});

it.each([
  ['stories/story--new.json', '{}'],
  ['journeys/journey.json', '{}'],
  ['domain-stories/broken.json', '{'],
  [
    'fulfillment-stories/conflict.json',
    '{"type":"fulfillment_story","id":"review"}',
  ],
])(
  'blocks mixed, invalid or conflicting input at %s before writing',
  async (file, content) => {
    const bad = join(root, file);
    await mkdir(dirname(bad), { recursive: true });
    await writeFile(bad, content);
    const names = await readdir(root);
    const before = await readModelRootBytes(root);
    const result = await migrateModelDirectory(root);
    expect(result.status).toBe('blocked');
    expect(result.issues).toContainEqual(
      expect.objectContaining({ path: file }),
    );
    expect(await readdir(root)).toEqual(names);
    expect(await readModelRootBytes(root)).toEqual(before);
  },
);
