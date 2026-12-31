import type { StorySet } from '@evidence/schema';
import { createCatalogModel } from '../testing/aggregateFixture.js';
import { describe, expect, it } from 'vitest';

import {
  MODEL_NON_SOURCE_TREES,
  applyStorySources,
  authoredStories,
  storyExecutionIndex,
  modelSourcePaths,
  parseModelSourceFiles,
  parseSourceDocument,
  serializeDomainModel,
  storySources,
  stringifyModelJson,
} from '../index.js';
import {
  createPaymentSource,
  createPaymentStory,
  issueScene,
  createProcurementModel,
} from '../testing/modelFixture.js';

/** Parsing follows file order, so compare collections as id-sorted sets. */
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

describe('bundled model sources', () => {
  const model = createProcurementModel();
  model.stories.push(createPaymentSource());
  const { manifest, entities, relationships, rules } = model;
  const source = {
    manifest,
    entities,
    relationships,
    rules,
    stories: authoredStories(model),
  };

  it('compiles the payment story from source and refuses a second authority', () => {
    const loaded = parseSourceDocument(source);
    expect(loaded.stories).toEqual(source.stories);
    expect(storyExecutionIndex(loaded).issueStories[0]?.id).toBe('payment');
    for (const key of [
      'businessStories',
      'domainStories',
      'fulfillmentStories',
      'issueStories',
      'readStories',
      'storyLayout',
      'storyCatalog',
      'journeys',
    ])
      expect(() => parseSourceDocument({ ...source, [key]: [] })).toThrow(key);
    expect(() =>
      parseSourceDocument({ ...source, stories: undefined }),
    ).toThrow();
  });
});

describe('modelSourcePaths', () => {
  it('names entity, relationship and rule files from their identity', () => {
    const model = createProcurementModel();
    const paths = modelSourcePaths([
      ...model.entities,
      ...model.relationships,
      ...model.rules,
    ]);

    expect(paths.get('bec92c11-2455-5e8f-a8c0-07e6e3759259')).toBe(
      'entities/evidence-contract--procurement.json',
    );
    expect(paths.get('60db6e9d-fb72-5844-a565-ecfdfeabe61b')).toBe(
      'entities/role-party--buyer.json',
    );
    expect(paths.get('e4a0b7ea-fa3d-5340-a4f8-70167c8f9337')).toBe(
      'entities/participant-thing--product.json',
    );
    expect(paths.get('relation.request-references-contract')).toBe(
      'relationships/relation--request-references-contract.json',
    );
    expect(paths.get('rule.payment-completed')).toBe(
      'rules/rule--payment-completed.json',
    );
  });

  it('rejects two retained IDs assigned the same file destination', () => {
    const { rules } = createProcurementModel();
    const path = 'rules/shared.json';
    expect(() =>
      modelSourcePaths(rules, new Map(rules.map(({ id }) => [id, path]))),
    ).toThrow(`duplicate source destination '${path}'`);
  });

  it('disambiguates colliding slugs deterministically', () => {
    const base = createProcurementModel();
    const template = base.entities.find(
      (entity) => entity.id === 'e4a0b7ea-fa3d-5340-a4f8-70167c8f9337',
    )!;
    const paths = modelSourcePaths([
      {
        ...template,
        id: '736618e5-a218-5a22-ad61-4dda16a34fa0',
        key: 'thing.a-b',
      },
      {
        ...template,
        id: '084f6dc2-2a01-5bfb-ae3c-082fc906aa41',
        key: 'thing.a.b',
      },
    ]);

    expect(paths.get('736618e5-a218-5a22-ad61-4dda16a34fa0')).toBe(
      'entities/participant-thing--a-b.json',
    );
    expect(paths.get('084f6dc2-2a01-5bfb-ae3c-082fc906aa41')).toBe(
      'entities/participant-thing--a-b-2.json',
    );
    expect(
      modelSourcePaths([
        {
          ...template,
          id: '084f6dc2-2a01-5bfb-ae3c-082fc906aa41',
          key: 'thing.a.b',
        },
        {
          ...template,
          id: '736618e5-a218-5a22-ad61-4dda16a34fa0',
          key: 'thing.a-b',
        },
      ]).get('736618e5-a218-5a22-ad61-4dda16a34fa0'),
    ).toBe('entities/participant-thing--a-b.json');
  });
});

describe('stringifyModelJson', () => {
  it('writes two-space JSON with a trailing newline', () => {
    expect(stringifyModelJson({ b: 1, a: 2 })).toBe(
      '{\n  "b": 1,\n  "a": 2\n}\n',
    );
  });

  it('sorts keys only when asked', () => {
    expect(
      stringifyModelJson({ b: 1, a: { d: 1, c: 2 } }, { sortKeys: true }),
    ).toBe('{\n  "a": {\n    "c": 2,\n    "d": 1\n  },\n  "b": 1\n}\n');
  });
});

describe('serializeDomainModel', () => {
  it('writes the versioned manifest first, then model sources', () => {
    const model = createProcurementModel();
    const files = serializeDomainModel(model);
    const relationshipsStart = 1 + model.entities.length;
    const rulesStart = relationshipsStart + model.relationships.length;
    const paths = files.map((file) => file.path);

    expect(paths[0]).toBe('model.json');
    expect(JSON.parse(files[0]!.content).storyFormat).toBe(2);
    expect(
      paths
        .slice(1, relationshipsStart)
        .every((path) => path.startsWith('entities/')),
    ).toBe(true);
    expect(paths.slice(1, relationshipsStart)).toEqual(
      [...paths.slice(1, relationshipsStart)].sort(),
    );
    expect(
      paths
        .slice(relationshipsStart, rulesStart)
        .every((path) => path.startsWith('relationships/')),
    ).toBe(true);
    expect(paths.slice(rulesStart)).toEqual([
      'rules/rule--contract-total.json',
      'rules/rule--payment-completed.json',
    ]);
  });

  it('is deterministic and newline terminated', () => {
    const model = createProcurementModel();
    const first = serializeDomainModel(model);
    const second = serializeDomainModel(structuredClone(model));

    expect(first).toEqual(second);
    expect(first.every((file) => file.content.endsWith('\n'))).toBe(true);
  });
});

describe('parseModelSourceFiles', () => {
  it.each([false, true])(
    'rejects retired sources with validate=%s',
    (validate) => {
      const retired = [
        { path: 'business-stories/nested/old.json', content: 'not even JSON' },
        { path: 'read-stories/read.json', content: '{}' },
        { path: 'journeys/journey.json', content: '{}' },
        {
          path: 'fulfillment-stories/misnamed.json',
          content: '{"type":"story","id":"payment"}',
        },
        {
          path: 'rules/old-read.json',
          content: '{"type":"read_story","id":"read"}',
        },
      ];
      const files = [
        ...serializeDomainModel(createProcurementModel()),
        ...retired,
      ];
      expect(parseModelSourceFiles(files, { validate }).issues).toEqual(
        retired.map(({ path }) => ({
          path,
          code: 'story.source.retired',
          message: expect.stringMatching(/Retired story/),
        })),
      );
    },
  );

  it('never treats the historical stories folder as a versioned source', () => {
    const [manifest] = serializeDomainModel(createProcurementModel());
    const old = JSON.parse(manifest!.content);
    delete old.storyFormat;
    const { document, issues } = parseModelSourceFiles([
      { path: 'model.json', content: JSON.stringify(old) },
      {
        path: 'stories/old.json',
        content: JSON.stringify(createPaymentStory()),
      },
    ]);
    expect(issues).toContainEqual(
      expect.objectContaining({ path: 'model.json', code: 'story.format' }),
    );
    expect(document.stories).toEqual([]);
  });

  it('round-trips calls and operations without persisting the execution IR', () => {
    const model = createProcurementModel();
    const catalog = createCatalogModel();
    model.entities.push(...catalog.entities);
    model.relationships.push(...catalog.relationships);
    const sources: StorySet = {
      businessStories: [
        {
          type: 'business_story',
          id: 'checkout',
          title: '支付旅程',
          provenance: 'simulation',
          inputs: {},
          scenes: [
            {
              kind: 'fulfillment',
              id: 'checkout',
              sectionId: 'checkout',
              title: '付款',
              storyRef: 'payment',
              bindings: {},
            },
          ],
        },
      ],
      domainStories: [
        {
          type: 'domain_story',
          id: 'publish',
          title: '出版',
          contextRef: '12345678-1234-4234-8234-123456789001',
          rootEntityRef: '12345678-1234-4234-8234-123456789002',
          inputs: {},
          steps: [
            {
              id: 'new',
              actorRef: '12345678-1234-4234-8234-123456789003',
              activity: '创建草稿',
              operation: 'create',
              entityRef: '12345678-1234-4234-8234-123456789002',
            },
          ],
        },
      ],
      fulfillmentStories: [
        {
          type: 'fulfillment_story',
          id: 'payment',
          title: '付款',
          contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
          inputs: {},
          steps: [
            {
              id: 'pay',
              actorRef: '60db6e9d-fb72-5844-a565-ecfdfeabe61b',
              activity: '申请',
              operation: 'issue',
              evidenceRef: '186b3e07-8be8-5cea-ad93-f899c416d066',
              asOf: '2026-03-31T10:00:00Z',
              values: { requested_minor_units: 100 },
              expect: { '$.requested_minor_units': 100 },
            },
          ],
        },
      ],
    };
    applyStorySources(model, sources);
    const files = serializeDomainModel(model);
    expect(files.slice(-3).map(({ path }) => path)).toEqual([
      'stories/story--checkout.json',
      'stories/story--payment.json',
      'stories/story--publish.json',
    ]);
    const parsed = parseModelSourceFiles(files);
    expect(parsed.issues).toEqual([]);
    expect(storySources(parsed.document)).toEqual(sources);
    expect(storyExecutionIndex(parsed.document).issueStories[0]).toMatchObject({
      type: 'story',
      id: 'payment',
      steps: [
        expect.objectContaining({ expect: { '$.requested_minor_units': 100 } }),
      ],
    });

    const business = files.at(-3)!;
    business.path = 'stories/custom/checkout.json';
    business.content = business.content.replace(
      '"storyRef": "payment"',
      '"storyRef": "absent"',
    );
    expect(parseModelSourceFiles(files).issues).toEqual([
      {
        path: business.path,
        code: 'story.shape',
        message: 'checkout#checkout: Unknown story: absent',
      },
    ]);
  });

  it('rejects duplicate normalized source paths even when IDs differ', () => {
    const path = 'stories/nested/narrative.json';
    const alias = 'stories/nested\\narrative.json';
    const source = {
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
    const { issues } = parseModelSourceFiles([
      ...serializeDomainModel(createProcurementModel()),
      { path, content: JSON.stringify({ ...source, id: 'first' }) },
      { path: alias, content: JSON.stringify({ ...source, id: 'second' }) },
    ]);
    expect(issues).toEqual([
      {
        path: alias,
        code: 'source.path.duplicate',
        message: `Source path also supplied as '${path}'.`,
      },
    ]);
  });

  it('locates an unresolved operation target at a custom source path even before validation', () => {
    const model = createProcurementModel();
    model.stories.push(createPaymentSource());
    const files = serializeDomainModel(model);
    const file = files.at(-1)!;
    file.path = 'stories/nested/custom-payment.json';
    const source = model.stories[0]!;
    const { actorRef } = issueScene(source).steps[0]!;
    source.scenes[0]!.steps.push({
      kind: 'operation',
      id: 'inspect',
      actorRef,
      activity: 'Inspect unrelated evidence',
      operation: { action: 'read', cardinality: 'many' },
      scope: 'own',
      objectRef: '00000000-0000-4000-8000-000000000001',
    });
    file.content = JSON.stringify(source);
    for (const validate of [false, true])
      expect(parseModelSourceFiles(files, { validate }).issues).toContainEqual({
        path: file.path,
        code: 'story.shape',
        message: expect.stringMatching(/payment#inspect: unknown target/),
      });
  });

  it('does not load a story from the wrong source directory', () => {
    const path = 'rules/misfiled.json';
    const { issues } = parseModelSourceFiles([
      ...serializeDomainModel(createProcurementModel()),
      { path, content: '{"type":"story","id":"misfiled"}' },
    ]);
    expect(issues).toEqual([
      {
        path,
        code: 'story.source.type',
        message: "Story document type 'story' belongs in 'stories/'.",
      },
    ]);
  });

  it('strictly rejects a legacy domain step in the surviving directory', () => {
    const path = 'stories/custom.json';
    const { issues } = parseModelSourceFiles(
      [
        ...serializeDomainModel(createProcurementModel()),
        {
          path,
          content: JSON.stringify({
            type: 'domain_story',
            id: 'publish',
            title: '出版',
            contextRef: 'catalog',
            rootEntityRef: 'column',
            inputs: {},
            steps: [
              {
                id: 'draft',
                activity: '建草稿',
                operation: 'create',
                entityRef: 'column',
                actorRef: 'publisher',
                actingRoleRef: 'publisher',
              },
            ],
          }),
        },
      ],
      { validate: false },
    );
    expect(issues).toEqual([
      {
        path,
        code: 'story.source.retired',
        message: expect.stringContaining('domain_story'),
      },
    ]);
  });

  it('diagnoses unrecognized manifest fields', () => {
    const model = createProcurementModel();
    const files = serializeDomainModel(model);
    files[0]!.content = JSON.stringify({ ...model.manifest, version: '1.0.0' });
    expect(parseModelSourceFiles(files).issues).toEqual([
      { path: 'model.json', message: 'Unrecognized key: "version"' },
    ]);
  });

  it('round-trips a serialized model', () => {
    const model = createProcurementModel();
    const parsed = parseModelSourceFiles(serializeDomainModel(model));

    expect(parsed.issues).toEqual([]);
    expect(canonical(parsed.document)).toEqual(canonical(model));
  });

  it('reports malformed JSON without throwing', () => {
    const parsed = parseModelSourceFiles([
      ...serializeDomainModel(createProcurementModel()),
      { path: 'entities/broken.json', content: '{ nope' },
    ]);

    expect(parsed.issues.map((issue) => issue.path)).toContain(
      'entities/broken.json',
    );
    expect(parsed.document.entities.length).toBeGreaterThan(0);
  });

  it('reports a missing manifest', () => {
    const parsed = parseModelSourceFiles([]);

    expect(parsed.issues.map((issue) => issue.message)).toEqual([
      'model.json is required at the model root.',
    ]);
  });

  it('reports duplicate ids and unsupported document types', () => {
    const model = createProcurementModel();
    const files = serializeDomainModel(model);

    const parsed = parseModelSourceFiles([
      ...files,
      { path: 'entities/duplicate.json', content: files[1]!.content },
      {
        path: 'rules/other.json',
        content: '{"type":"scenario","id":"scenario.x"}',
      },
    ]);

    expect(parsed.issues.map((issue) => issue.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          `duplicate id '${JSON.parse(files[1]!.content).id}'`,
        ),
        expect.stringContaining('unsupported document type "scenario"'),
      ]),
    );
  });

  it('checks entity identity even without full document validation', () => {
    const files = serializeDomainModel(createProcurementModel());
    const entity = JSON.parse(files[1]!.content);
    const { issues } = parseModelSourceFiles([
      ...files,
      {
        path: 'entities/duplicate-key.json',
        content: JSON.stringify({
          ...entity,
          id: '01234567-0000-5000-8000-000000000000',
        }),
      },
      {
        path: 'entities/invalid-id.json',
        content: JSON.stringify({
          ...entity,
          id: 'legacy.entity',
          key: 'example.other',
        }),
      },
      {
        path: 'entities/missing-key.json',
        content: JSON.stringify({
          ...entity,
          id: '01234567-0000-5000-8000-000000000001',
          key: undefined,
        }),
      },
    ]);
    expect(issues.map(({ path, code }) => [path, code])).toEqual([
      ['entities/duplicate-key.json', 'key.duplicate'],
      ['entities/invalid-id.json', 'id.invalid'],
      ['entities/missing-key.json', 'entity.shape'],
    ]);
  });

  it('ignores non-source trees and non-JSON files', () => {
    const model = createProcurementModel();
    const files = serializeDomainModel(model);
    const parsed = parseModelSourceFiles([
      ...files,
      {
        path: 'generated/scenario--x.json',
        content: '{"type":"scenario","id":"scenario.x"}',
      },
      { path: 'entities/notes.md', content: '# notes' },
      { path: '.hidden/secret.json', content: '{}' },
    ]);

    expect(parsed.issues).toEqual([]);
    expect(canonical(parsed.document)).toEqual(canonical(model));
    expect(MODEL_NON_SOURCE_TREES).not.toContain('validation');
  });

  it('can run the static FM checks inline', () => {
    const model = createProcurementModel();

    model.entities = model.entities.filter(
      (entity) => entity.id !== '186b3e07-8be8-5cea-ad93-f899c416d066',
    );

    const parsed = parseModelSourceFiles(serializeDomainModel(model), {
      validate: true,
    });

    expect(parsed.issues.map((issue) => issue.code)).toContain(
      'relationship.endpoint.unresolved',
    );
  });
});
