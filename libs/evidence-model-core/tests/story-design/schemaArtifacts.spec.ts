import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  DomainModelDocumentSyntaxSchema,
  createEmptyDomainModel,
  isDomainModelDocumentShape,
} from '@evidence/schema';
import { xiqiao } from '../../../evidence-schema/tests/story-design/xiqiao.js';
import { loadFixtureModel } from '../support/fixtures.js';
import {
  createPaymentSource,
  createPaymentStory,
  issueScene,
} from '../../src/testing/modelFixture.js';
import { generateSchemaArtifacts } from '../../src/model/schemaArtifacts.js';

const readSchema = (file: string) =>
  readFileSync(
    new URL(`../../../evidence-schema/schemas/${file}`, import.meta.url),
    'utf8',
  );
const schemaId = (name: string) =>
  `https://jayclock.dev/fm/${name}.schema.json`;
const artifacts = generateSchemaArtifacts();
const ajv = new Ajv2020({ strict: false, validateFormats: false });
for (const file of Object.keys(artifacts))
  ajv.addSchema(JSON.parse(readSchema(file)));

const document = loadFixtureModel();
const { manifest: model, ...collections } = document;
const validatorFor = (name: string) => ajv.compile({ $ref: schemaId(name) });
const validateCompiled = validatorFor('compiled-model');
const validateCompiledStory = (candidate: unknown) =>
  validateCompiled({ model, ...collections, stories: [candidate] });
const story = createPaymentSource();
const oldIssue = createPaymentStory();
const step = issueScene(story).steps[0]!;
const withStep = (override: object) => ({
  ...story,
  scenes: [{ ...story.scenes[0], steps: [{ ...step, ...override }] }],
});

describe('published compiled FM JSON Schemas', () => {
  it.each(Object.entries(artifacts))(
    'keeps %s in sync with the published FM bundle',
    (file, generated) => {
      expect(readSchema(file)).toBe(generated);
    },
  );

  it('requires a versioned manifest and authored stories rather than compiler indexes', () => {
    expect(validateCompiled({ model, ...collections, stories: xiqiao })).toBe(
      true,
    );
    const unversioned = { ...model, storyFormat: undefined };
    expect(validateCompiled({ model: unversioned, ...collections })).toBe(
      false,
    );
    expect(validateCompiledStory(oldIssue)).toBe(false);
  });

  it('requires authored stories even on empty documents and rejects mixed snapshots', () => {
    const empty = createEmptyDomainModel();
    expect(DomainModelDocumentSyntaxSchema.parse(empty).stories).toEqual([]);
    expect(isDomainModelDocumentShape(empty)).toBe(true);
    expect(validateCompiled({ model, ...collections })).toBe(true);
    for (const extra of [
      { stories: undefined },
      { stories: [oldIssue] },
      { stories: [{ ...story, type: 'business_story' }] },
      { stories: [{ ...story, type: 'domain_story' }] },
      { stories: [{ ...story, type: 'fulfillment_story' }] },
      { stories: [{ ...story, type: 'journey' }] },
      { stories: [{ ...story, steps: [] }] },
      { readStories: [] },
      { domainStories: [] },
      { businessStories: [] },
      { fulfillmentStories: [] },
      { journeys: [] },
      { storyCatalog: { sources: [], generated: [] } },
    ]) {
      const candidate = { ...empty, ...extra };
      expect(isDomainModelDocumentShape(candidate)).toBe(false);
      expect(DomainModelDocumentSyntaxSchema.safeParse(candidate).success).toBe(
        false,
      );
      expect(validateCompiled({ model, ...collections, ...extra })).toBe(false);
    }
  });

  it('validates a compiled snapshot using the released component schema IDs', () => {
    const validate = validateCompiled;
    expect(
      validate({
        model,
        ...collections,
        stories: [
          { ...story, cast: [{ roleRef: step.actorRef, name: '小林' }] },
        ],
      }),
    ).toBe(true);
    expect(
      validate({
        model,
        ...collections,
        rules: [
          {
            ...collections.rules[0],
            bindings: { 'invalid alias': { type: 'int' } },
          },
        ],
      }),
    ).toBe(false);
  });

  it('preserves compiled step assertions as JSON objects and rejects obsolete step fields', () => {
    const validate = validateCompiledStory;
    expect(validate(withStep({ expect: { '$.items[0]': 1 } }))).toBe(true);
    expect(validate(withStep({ expect: { items: 1 } }))).toBe(true);
    expect(validate(withStep({ expect: [] }))).toBe(false);
    expect(validate(withStep({ values: [] }))).toBe(false);
    expect(validate(withStep({ inputs: {} }))).toBe(false);
    expect(validate(withStep({ observations: [] }))).toBe(false);
    expect(validate(withStep({ inputs: {}, expectedStatus: 422 }))).toBe(false);
    expect(validate(withStep({ asOf: '2026-01-15T09:30Z' }))).toBe(false);
    expect(validate({ ...story, kind: 'breach_branch' })).toBe(false);
  });

  it('preserves lineage node and edge alternatives', () => {
    const validate = validatorFor('traceability');
    const path = `${step.objectRef}#total`;
    const node = {
      path,
      entityRef: step.objectRef,
      attribute: 'total',
      keyData: true,
      origin: 'derived',
    };
    const edge = { source: path, target: path, ruleRef: 'rule.total' };
    const report = {
      modelId: document.manifest.id,
      nodes: [{ ...node, derivedByRuleRef: 'rule.total' }],
      edges: [edge],
      constraints: [],
    };
    expect(validate(report)).toBe(true);
    expect(validate({ ...report, nodes: [node] })).toBe(false);
    expect(
      validate({
        ...report,
        edges: [{ ...edge, sourceKind: 'reference' }],
      }),
    ).toBe(false);
    expect(
      validate({
        ...report,
        edges: [{ source: path, target: path, sourceKind: 'reference' }],
      }),
    ).toBe(true);
    expect(
      validate({
        ...report,
        edges: [
          { source: path, target: path, sourceKind: 'preceding-evidence' },
        ],
      }),
    ).toBe(false);
  });
});
