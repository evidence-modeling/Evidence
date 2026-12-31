import * as fs from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BusinessStory } from '@evidence/schema';

import {
  applyStoryCatalog,
  storyCatalog,
  applyStorySources,
  authoredStories,
  serializeDomainModel,
  storySources,
  upsertStoryComposition,
} from '@evidence/model-core';
import {
  catalogIds,
  createPaymentStory,
  createCatalogModel,
  createProcurementModel,
} from '@evidence/model-core/testing';

import {
  commitModelDirectory,
  modelDigestOf,
  ModelSourceChangedError,
  readModelDirectory,
  writeModelDirectory,
} from '../index.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

const canonical = (document: ReturnType<typeof createProcurementModel>) => ({
  ...document,
  entities: [...document.entities].sort((left, right) =>
    left.id.localeCompare(right.id),
  ),
  relationships: [...document.relationships].sort((left, right) =>
    left.id.localeCompare(right.id),
  ),
  rules: [...document.rules].sort((left, right) =>
    left.id.localeCompare(right.id),
  ),
});

const readAll = async (root: string) => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
};

describe('writeModelDirectory', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'evidence-model-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('returns the verified commit digest and refuses a second write from the old revision', async () => {
    const original = createProcurementModel();
    await writeModelDirectory(root, original);
    const expectedDigest = modelDigestOf(
      (await readModelDirectory(root)).files,
    );
    const next = structuredClone(original);
    next.manifest.name = 'Updated';
    const committed = await commitModelDirectory(root, next, {
      expectedDigest,
    });
    expect(committed.written).toEqual(['model.json']);
    expect(committed.sourceDigest).toBe(
      modelDigestOf((await readModelDirectory(root)).files),
    );
    await expect(
      commitModelDirectory(root, original, { expectedDigest }),
    ).rejects.toBeInstanceOf(ModelSourceChangedError);
    expect((await readModelDirectory(root)).document.manifest.name).toBe(
      'Updated',
    );
  });

  it('restores the original story and its dependents when multi-file publication is interrupted', async () => {
    const original = createProcurementModel();
    const story = createPaymentStory();
    original.stories = [story];
    upsertStoryComposition(original, {
      type: 'journey',
      id: 'finance',
      title: '财务演练',
      rootStoryId: story.id,
      prerequisiteBindings: [],
      roleBindings: [],
    });
    await writeModelDirectory(root, original);
    const before = await readModelDirectory(root);
    const next = structuredClone(before.document);
    const sources = authoredStories(next);
    sources.find((s) => s.id === 'payment')!.id = 'revised-payment';
    const business = sources.find((s) => s.id === 'finance')!;
    business.composition!.rootStoryRef = 'revised-payment';
    for (const scene of business.scenes)
      for (const step of scene.steps)
        if (step.kind === 'reference') step.storyRef = 'revised-payment';
    applyStoryCatalog(next, sources);
    const journeyFile = join(root, before.sourcePaths.get('finance')!);
    const interrupted = vi.mocked(fs.renameSync);
    const rename = interrupted.getMockImplementation()!;
    interrupted.mockImplementation((source, target) => {
      if (target === journeyFile && String(source).endsWith('/content'))
        throw Error('interrupted at journey publication');
      rename(source, target);
    });
    try {
      await expect(
        commitModelDirectory(root, next, {
          expectedDigest: modelDigestOf(before.files),
          sourcePaths: before.sourcePaths,
        }),
      ).rejects.toThrow('interrupted at journey publication');
    } finally {
      interrupted.mockReset();
    }
    expect((await readModelDirectory(root)).files).toEqual(before.files);
    expect((await readAll(root)).some((file) => file.includes('.stage-'))).toBe(
      false,
    );
  });

  it('writes the manifest and the three source trees', async () => {
    const result = await writeModelDirectory(root, createProcurementModel());

    expect(result.written).toContain('model.json');
    expect(result.written).toContain(
      'entities/evidence-contract--procurement.json',
    );
    expect(result.written).toContain(
      'relationships/relation--request-references-contract.json',
    );
    expect(result.written).toContain('rules/rule--payment-completed.json');
    expect(result.removed).toEqual([]);
    expect((await readAll(root)).some((path) => path.includes('.tmp-'))).toBe(
      false,
    );
  });

  it('commits against the original bytes of unchanged domain stories', async () => {
    const model = createCatalogModel();
    const story = authoredStories(model)[0];
    if (!story) throw new Error('Expected catalog domain story');
    const file = 'stories/story--publish.json';
    await writeModelDirectory(root, model);
    const bytes = JSON.stringify(
      Object.fromEntries(Object.entries(story).reverse()),
    );
    await writeFile(join(root, file), bytes);
    const digest = async () =>
      modelDigestOf((await readModelDirectory(root)).files);
    model.manifest.name = 'First edit';
    const first = await commitModelDirectory(root, model, {
      expectedDigest: await digest(),
    });
    expect(first.unchanged).toContain(file);
    expect(await readFile(join(root, file), 'utf8')).toBe(bytes);
    expect(first.sourceDigest).toBe(await digest());
    expect(first.savedDocument).toEqual(
      (await readModelDirectory(root)).document,
    );
    model.manifest.name = 'Second edit';
    const second = await commitModelDirectory(root, model, {
      expectedDigest: first.sourceDigest,
    });
    expect(second.sourceDigest).toBe(await digest());
    await writeFile(join(root, file), bytes + ' ');
    model.manifest.name = 'Must not overwrite';
    await expect(
      commitModelDirectory(root, model, {
        expectedDigest: second.sourceDigest,
      }),
    ).rejects.toBeInstanceOf(ModelSourceChangedError);
    expect((await readModelDirectory(root)).document.manifest.name).toBe(
      'Second edit',
    );
  });

  it('retains custom paths and untouched domain story bytes', async () => {
    const model = createCatalogModel();
    const source = storySources(model);
    const file = 'stories/catalog/custom-publish.json';
    await writeModelDirectory(root, model);
    await mkdir(join(root, 'stories/catalog'));
    await rename(join(root, 'stories/story--publish.json'), join(root, file));
    const bytes = JSON.stringify(authoredStories(model)[0]);
    await writeFile(join(root, file), bytes);
    const loaded = await readModelDirectory(root);
    expect(loaded.sourcePaths.get('publish')).toBe(file);
    expect(storySources(loaded.document)).toEqual(source);
    expect((await writeModelDirectory(root, model)).unchanged).toContain(file);
    expect(await readFile(join(root, file), 'utf8')).toBe(bytes);
    source.domainStories[0]!.title = '改版';
    applyStorySources(model, source);
    expect((await commitModelDirectory(root, model)).written).toEqual([file]);
    await expect(
      writeModelDirectory(root, model, { expectedFiles: loaded.files }),
    ).rejects.toThrow(ModelSourceChangedError);
    source.domainStories = [];
    applyStorySources(model, source);
    expect((await writeModelDirectory(root, model)).removed).toEqual([file]);
  });
  it('writes, updates and removes an individual fulfillment source', async () => {
    const model = createProcurementModel();
    await writeModelDirectory(root, model);
    model.stories.push(createPaymentStory());
    const file = 'stories/story--payment.json';
    expect((await writeModelDirectory(root, model)).written).toEqual([file]);
    model.stories[0]!.title = '申请付款';
    expect((await writeModelDirectory(root, model)).written).toEqual([file]);
    const loaded = await readModelDirectory(root);
    expect(loaded.document.stories[0]?.title).toEqual('申请付款');
    expect(JSON.parse(await readFile(join(root, file), 'utf8'))).toMatchObject({
      type: 'story',
      title: '申请付款',
      scenes: [
        {
          steps: [
            { kind: 'operation', operation: { action: 'create' } },
            expect.anything(),
            expect.anything(),
          ],
        },
      ],
    });
    model.stories = [];
    expect((await writeModelDirectory(root, model)).removed).toEqual([file]);
  });

  it.each([
    ['business-stories/nested/old.json', '{}'],
    ['stories/misfiled.json', '{"type":"read_story","id":"old"}'],
  ])(
    'refuses to overwrite or remove retired story source %s',
    async (file, bytes) => {
      const model = createProcurementModel();
      await writeModelDirectory(root, model);
      const before = await readModelDirectory(root);
      const absolute = join(root, file);
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, bytes);
      const invalid = await readModelDirectory(root);
      expect(invalid.issues).toEqual([
        {
          path: file,
          code: 'story.source.retired',
          message: expect.stringMatching(/Retired story/),
        },
      ]);
      expect(invalid.sourceDigest).not.toBe(before.sourceDigest);
      model.manifest.name = 'Do not publish';
      await expect(writeModelDirectory(root, model)).rejects.toThrow(file);
      await expect(commitModelDirectory(root, model)).rejects.toThrow(file);
      expect((await readModelDirectory(root)).files).toEqual(invalid.files);
      expect(await readFile(absolute, 'utf8')).toBe(bytes);

      await rm(absolute);
      expect((await commitModelDirectory(root, model)).written).toEqual([
        'model.json',
      ]);
    },
  );

  it('does not retain a story path when its ID is reused by a rule', async () => {
    const model = createProcurementModel();
    const rule = model.rules.find(({ id }) => id === 'rule.payment-completed')!;
    model.rules = model.rules.filter(({ id }) => id !== rule.id);
    const source = storySources(model);
    source.businessStories.push({
      type: 'business_story',
      id: rule.id,
      title: 'Decision',
      provenance: 'record',
      inputs: {},
      scenes: [
        {
          kind: 'narrative',
          id: 'decide',
          sectionId: 'decision',
          title: 'Decision',
          text: 'Approved.',
        },
      ],
    });
    applyStorySources(model, source);
    await writeModelDirectory(root, model);
    const before = await readModelDirectory(root);
    const oldPath = before.sourcePaths.get(rule.id)!;
    source.businessStories = [];
    applyStorySources(model, source);
    model.rules.push(rule);
    const committed = await commitModelDirectory(root, model);
    expect(committed.written).toEqual(['rules/rule--payment-completed.json']);
    expect(committed.removed).toEqual([oldPath]);
    expect((await readModelDirectory(root)).document.rules).toContainEqual(
      rule,
    );
  });

  it('preserves inter-scene bindings when reading and committing separate source files', async () => {
    const model = createCatalogModel();
    await writeModelDirectory(root, model);
    const { document, sourceDigest } = await readModelDirectory(root);
    const source = {
      domainStories: [],
      fulfillmentStories: [],
      businessStories: [],
    } as ReturnType<typeof storySources>;
    source.domainStories.push({
      type: 'domain_story',
      id: 'inspect',
      title: '查看出版结果',
      contextRef: catalogIds.context,
      rootEntityRef: catalogIds.publisher,
      inputs: { publication: catalogIds.publisher },
      steps: [
        {
          id: 'inspect',
          operation: 'read',
          actorRef: catalogIds.admin,
          activity: '检查出版结果',
          entityRef: catalogIds.publisher,
          targetRef: 'input.publication',
          scope: 'own',
        },
      ],
    });
    const business: BusinessStory = {
      type: 'business_story',
      id: 'review-publication',
      title: '出版及检查',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        {
          kind: 'domain',
          id: 'publication',
          sectionId: 'publish',
          title: '出版',
          storyRef: 'publish',
          bindings: {},
        },
        {
          kind: 'domain',
          id: 'inspection',
          sectionId: 'inspect',
          title: '检查',
          storyRef: 'inspect',
          bindings: { publication: 'publication#new' },
        },
      ],
    };
    source.businessStories.push(business);
    applyStoryCatalog(document, [
      ...authoredStories(document),
      ...storyCatalog(source),
    ]);
    await commitModelDirectory(root, document, {
      expectedDigest: sourceDigest,
    });

    const loaded = await readModelDirectory(root);
    expect(loaded.issues).toEqual([]);
    expect(loaded.sourcePaths.get('review-publication')).toBe(
      'stories/story--review-publication.json',
    );
    expect(storySources(loaded.document).businessStories).toEqual([business]);
  });

  it('checks new story sources before updating any workspace file', async () => {
    const model = createProcurementModel();
    await writeModelDirectory(root, model);
    const before = await readModelDirectory(root);
    model.manifest.name = 'Do not publish';
    model.stories = [{ ...createPaymentStory(), title: '' }];
    await expect(writeModelDirectory(root, model)).rejects.toThrow('title');
    await expect(commitModelDirectory(root, model)).rejects.toThrow('title');
    expect((await readModelDirectory(root)).files).toEqual(before.files);
  });

  it('reads back an equivalent document', async () => {
    const model = createProcurementModel();

    await writeModelDirectory(root, model);

    const parsed = await readModelDirectory(root);

    expect(parsed.issues).toEqual([]);
    expect(canonical(parsed.document)).toEqual(canonical(model));
  });

  it('is idempotent: a second write touches nothing', async () => {
    const model = createProcurementModel();

    await writeModelDirectory(root, model);

    const second = await writeModelDirectory(root, model);

    expect(second.written).toEqual([]);
    expect(second.removed).toEqual([]);
    expect(second.unchanged.length).toBe(serializeDomainModel(model).length);
  });

  it('only rewrites the file that changed', async () => {
    const model = createProcurementModel();

    await writeModelDirectory(root, model);

    const edited = createProcurementModel();

    edited.entities.find(
      (entity) => entity.id === '186b3e07-8be8-5cea-ad93-f899c416d066',
    )!.label = '付款申请';

    const result = await writeModelDirectory(root, edited);

    expect(result.written).toEqual([
      'entities/evidence-fulfillment-request--payment.json',
    ]);
    expect(
      JSON.parse(
        await readFile(
          join(root, 'entities/evidence-fulfillment-request--payment.json'),
          'utf8',
        ),
      ).label,
    ).toBe('付款申请');
  });

  it('removes files of deleted objects', async () => {
    const model = createProcurementModel();

    await writeModelDirectory(root, model);

    const reduced = createProcurementModel();

    reduced.entities = reduced.entities.filter(
      (entity) => entity.id !== '3c0e5263-42ec-5f9e-aeb0-40fcae87db65',
    );
    reduced.relationships = reduced.relationships.filter(
      (relationship) =>
        relationship.sourceRef !== '3c0e5263-42ec-5f9e-aeb0-40fcae87db65' &&
        relationship.targetRef !== '3c0e5263-42ec-5f9e-aeb0-40fcae87db65',
    );

    const result = await writeModelDirectory(root, reduced);

    expect(result.removed).toEqual([
      'entities/participant-party--seller-sales.json',
    ]);
  });

  it('keeps ignored JSON outside stale-file cleanup and retained destinations', async () => {
    const model = createProcurementModel();
    await writeModelDirectory(root, model);
    const relative = 'entities/generated/scratch.json';
    await mkdir(join(root, 'entities/generated'));
    await writeFile(join(root, relative), 'unmanaged');
    const snapshot = await readModelDirectory(root);
    expect((await writeModelDirectory(root, model)).removed).toEqual([]);
    await expect(
      commitModelDirectory(root, model, {
        sourcePaths: new Map([[model.entities[0]!.id, relative]]),
        expectedDigest: snapshot.sourceDigest,
      }),
    ).rejects.toThrow('MODEL_UNSAFE_PATH');
    expect(await readFile(join(root, relative), 'utf8')).toBe('unmanaged');
  });
  it('never touches trees owned by other skills', async () => {
    await writeModelDirectory(root, createProcurementModel());
    await mkdir(join(root, 'validation'), { recursive: true });
    await writeFile(join(root, 'validation', 'suite.json'), '{}');

    const reduced = createProcurementModel();

    reduced.entities = reduced.entities.filter(
      (entity) => entity.id !== '3c0e5263-42ec-5f9e-aeb0-40fcae87db65',
    );
    reduced.relationships = reduced.relationships.filter(
      (relationship) =>
        relationship.sourceRef !== '3c0e5263-42ec-5f9e-aeb0-40fcae87db65' &&
        relationship.targetRef !== '3c0e5263-42ec-5f9e-aeb0-40fcae87db65',
    );

    const result = await writeModelDirectory(root, reduced);

    expect(result.removed).not.toContain('validation/suite.json');
    expect(await readFile(join(root, 'validation', 'suite.json'), 'utf8')).toBe(
      '{}',
    );
  });

  it('sorts keys when requested', async () => {
    await writeModelDirectory(root, createProcurementModel(), {
      sortKeys: true,
    });

    const manifest = JSON.parse(
      await readFile(join(root, 'model.json'), 'utf8'),
    ) as Record<string, unknown>;

    expect(Object.keys(manifest)).toEqual([
      'entryContextRefs',
      'id',
      'name',
      'ruleLanguage',
      'storyFormat',
      'type',
    ]);
  });

  it('reports a missing source tree instead of throwing', async () => {
    await rm(root, { recursive: true, force: true });
    root = await mkdtemp(join(tmpdir(), 'evidence-model-'));

    const parsed = await readModelDirectory(root);

    expect(parsed.document.entities).toEqual([]);
    expect(parsed.issues.map((issue) => issue.message)).toEqual([
      'model.json is required at the model root.',
    ]);
  });
});
