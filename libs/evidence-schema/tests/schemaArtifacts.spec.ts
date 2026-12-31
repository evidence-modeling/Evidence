import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  DomainJourneyASTSchema,
  DomainStoryASTSchema,
  EntityASTSchema,
  RelationshipASTSchema,
  RuleASTSchema,
} from '../src/index.js';
import { generateSchemaArtifacts } from '../src/schemaArtifacts.js';
import { loadFixtureModel } from './support/fixtures.js';
import { xiqiao } from './story-design/xiqiao.js';

const readSchema = (file: string) =>
  readFileSync(new URL(`../schemas/${file}`, import.meta.url), 'utf8');
const schemaId = (name: string) =>
  `https://jayclock.dev/fm/${name}.schema.json`;
const artifacts = generateSchemaArtifacts();
const ajv = new Ajv2020({ strict: false, validateFormats: false });
for (const file of Object.keys(artifacts))
  ajv.addSchema(JSON.parse(readSchema(file)));

const document = loadFixtureModel();
const { manifest: model, ...collections } = document;
const [entity] = document.entities;
if (!entity) throw new Error('expected a fixture entity');
const validatorFor = (name: string) => ajv.compile({ $ref: schemaId(name) });
const validateCompiled = validatorFor('compiled-model');
const validateCompiledStory = (candidate: unknown) =>
  validateCompiled({ model, ...collections, stories: [candidate] });
const validateCompiledJourney = (candidate: {
  rootStoryId: string;
  prerequisiteBindings: readonly unknown[];
}) =>
  validateCompiled({
    model,
    ...collections,
    businessStories: [
      {
        type: 'business_story',
        id: 'checkout',
        title: 'Checkout',
        inputs: {},
        provenance: 'simulation',
        scenes: [
          {
            id: 'root',
            sectionId: 'root',
            title: 'Checkout',
            kind: 'fulfillment',
            storyRef: candidate.rootStoryId,
            bindings: {},
          },
        ],
        assembly: {
          rootStoryRef: candidate.rootStoryId,
          prerequisiteBindings: candidate.prerequisiteBindings,
        },
      },
    ],
  });
const step = {
  id: 'step',
  sequence: 1,
  actorRef: entity.id,
  workObjectRef: entity.id,
  activity: '签署',
  asOf: '2026-01-15T09:30:00+08:00',
  values: { date: '2026-01-15', items: [1, { name: 'example' }] },
};
const story = {
  type: 'story',
  id: 'story.example',
  title: 'Example',
  kind: 'primary',
  primaryContextRef: entity.id,
  steps: [step],
};

describe('published FM JSON Schemas', () => {
  it.each(Object.entries(artifacts))(
    'keeps %s in sync with Zod',
    (file, generated) => {
      expect(readSchema(file)).toBe(generated);
    },
  );

  it('requires query cardinality in authored operations and never accepts a compiled issue index', () => {
    const validate = validatorFor('story');
    const query = {
      kind: 'operation',
      id: 'all',
      activity: '浏览',
      actorRef: 'reader',
      objectRef: 'article',
      scope: 'public',
      operation: { action: 'read', cardinality: 'many' },
    };
    const source = {
      type: 'story',
      id: 'browse',
      title: '阅读',
      inputs: {},
      scenes: [{ id: 'main', title: '浏览', steps: [query] }],
    };
    expect(validate(source)).toBe(true);
    expect(validate(story)).toBe(false);
    query.operation.cardinality = 'several';
    expect(validate(source)).toBe(false);
  });
  it('publishes the three source stories and their source set separately from the compiled IR', () => {
    expect(validatorFor('business-story')(xiqiao.businessStories[0])).toBe(
      true,
    );
    expect(validatorFor('domain-story')(xiqiao.domainStories[0])).toBe(true);
    expect(
      validatorFor('fulfillment-story')(xiqiao.fulfillmentStories[0]),
    ).toBe(true);
    const validateSet = validatorFor('story-set');
    expect(validateSet(xiqiao)).toBe(true);
    expect(validateSet({ ...xiqiao, fulfillmentStories: [story] })).toBe(false);
    expect(
      validateCompiled({
        model,
        ...collections,
        businessStories: xiqiao.businessStories,
      }),
    ).toBe(true);
    expect(validateCompiledStory(xiqiao.fulfillmentStories[0])).toBe(false);
  });

  it('retains explicit simulation labels without allowing a historical verification claim', () => {
    const validate = validateCompiledStory;
    const markedStep = { ...step, basedOn: [], provenance: 'simulation' };
    const marked = { ...story, provenance: 'simulation', steps: [markedStep] };
    expect(validate(marked)).toBe(true);
    expect(DomainStoryASTSchema.parse(marked)).toEqual(marked);
    for (const candidate of [
      { ...marked, provenance: 'verified' },
      { ...marked, steps: [{ ...markedStep, provenance: 'verified' }] },
    ]) {
      expect(validate(candidate)).toBe(false);
      expect(DomainStoryASTSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it('preserves and constrains representative references in both schema formats', () => {
    const validate = validatorFor('relationship');
    const assignment = {
      type: 'relationship',
      id: 'relationship.assignment',
      kind: 'plays_role',
      label: 'Assign',
      sourceRef: entity.id,
      targetRef: entity.id,
    };
    const delegation = { ...assignment, representativeRefs: [entity.id] };
    for (const [candidate, valid] of [
      [assignment, true],
      [{ ...assignment, representativeRefs: [] }, true],
      [delegation, true],
      [{ ...assignment, representativeRefs: [entity.id, entity.id] }, false],
      [{ ...delegation, kind: 'references' }, false],
      [{ ...delegation, kind: 'signs' }, false],
      [{ ...delegation, representativeRefs: ['not-an-entity-id'] }, false],
    ] as const) {
      expect(validate(candidate)).toBe(valid);
      expect(RelationshipASTSchema.safeParse(candidate).success).toBe(valid);
    }
    expect(RelationshipASTSchema.parse(delegation)).toEqual(delegation);
    expect(RelationshipASTSchema.parse(assignment)).not.toHaveProperty(
      'representativeRefs',
    );
  });

  it('accepts old derivations unchanged and limits declared values to rules without inputs', () => {
    const validate = validatorFor('rule');
    const old = {
      type: 'rule',
      id: 'rule.fixed-price',
      kind: 'derivation',
      label: '售价',
      description: '固定售价',
      contextRef: entity.id,
      bindings: {},
      expression: '{"currency":dyn("CNY"), "minorUnits":dyn(3900)}',
      resultType: 'money',
      target: { entityRef: entity.id, attribute: 'price' },
    };
    const declared = { ...old, declaredValue: true };
    for (const rule of [old, declared]) {
      expect(validate(rule)).toBe(true);
      expect(RuleASTSchema.parse(rule)).toEqual(rule);
    }
    const withInputs = {
      ...declared,
      bindings: { source: { ref: entity.id } },
    };
    expect(validate(withInputs)).toBe(false);
    expect(RuleASTSchema.safeParse(withInputs).success).toBe(false);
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

  it('accepts only the simplified attribute source kinds in both schema formats', () => {
    const validate = validatorFor('entity');
    const request = document.entities.find(
      ({ category, kind }) =>
        category === 'evidence' && kind === 'fulfillment_request',
    )!;
    const upstreamField = { entityRef: entity.id, attribute: 'amount' };
    for (const [source, valid] of [
      [{ kind: 'fact' }, true],
      [{ kind: 'reference', ...upstreamField }, true],
      [
        {
          kind: 'capability-output',
          roleRef: entity.id,
          operation: 'price',
          output: 'amount',
        },
        true,
      ],
      [{ kind: 'request-input' }, false],
      [{ kind: 'result-fact' }, false],
      [{ kind: 'contract-term', ...upstreamField }, false],
      [{ kind: 'domain-source', ...upstreamField }, false],
      [{ kind: 'preceding-evidence', ...upstreamField }, false],
      [{ kind: 'fact', ...upstreamField }, false],
      [{ kind: 'reference' }, false],
    ] as const) {
      const input = {
        ...request,
        attributes: [
          ...('attributes' in request ? (request.attributes ?? []) : []),
          {
            name: 'amount',
            label: 'Amount',
            meaning: 'Requested amount',
            valueType: 'money',
            required: false,
            source,
          },
        ],
      };
      expect(validate(input), source.kind).toBe(valid);
      expect(EntityASTSchema.safeParse(input).success, source.kind).toBe(valid);
    }
  });

  it('publishes business-only counterexamples on rejecting rules', () => {
    const validate = validatorFor('rule');
    const example = {
      id: 'missing',
      title: 'No evidence',
      storyId: story.id,
      atStepId: step.id,
    };
    const guard = document.rules.find(({ kind }) => kind === 'precondition');
    const completion = document.rules.find(({ kind }) => kind === 'completion');
    expect(validate({ ...guard, counterexamples: [example] })).toBe(true);
    expect(validate({ ...completion, counterexamples: [example] })).toBe(false);
    for (const extra of [
      { expectedStatus: 409 },
      { expect: { '$.status': 409 } },
      { expect: { '$.code': 'guard.rejected' } },
      { expect: { '$.failedRuleRef': guard!.id } },
      { expect: { '$["status"]': 409 } },
      { expect: { "$['code']": 'guard.rejected' } },
      { expect: { '$["failedRuleRef"]': guard!.id } },
      { expect: { code: 'guard.rejected' } },
    ])
      expect(
        validate({ ...guard, counterexamples: [{ ...example, ...extra }] }),
      ).toBe(false);
  });

  it('preserves compiled step assertions as JSON objects and rejects obsolete step fields', () => {
    const validate = validateCompiledStory;
    const withStep = (override: object) => ({
      ...story,
      steps: [{ ...step, ...override }],
    });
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

  it('keeps rehearsal options exclusive to journey bindings in both schema formats', () => {
    const validateJourney = validateCompiledJourney;
    const validateStory = validateCompiledStory;
    const journey = {
      type: 'journey',
      id: 'checkout',
      title: 'Checkout',
      rootStoryId: story.id,
    };
    const instanceOverrides = {
      label: 'Buyer',
      timeShift: '+P2D',
      steps: { step: { asOf: step.asOf } },
    };
    const prerequisite = { storyId: 'payment', alias: 'bill' };
    for (const valid of [true, false]) {
      const source = {
        ...story,
        prerequisites: [
          valid ? prerequisite : { ...prerequisite, instanceOverrides },
        ],
      };
      expect(validateStory(source)).toBe(valid);
      expect(DomainStoryASTSchema.safeParse(source).success).toBe(valid);
    }
    expect(DomainJourneyASTSchema.parse(journey).prerequisiteBindings).toEqual(
      [],
    );
    for (const [binding, valid] of [
      [{ targetRef: 'bill' }, false],
      [{ targetRef: 'bill', stepId: 'step' }, true],
      [{ targetRef: 'nested#bill', instanceOverrides }, true],
      [{ targetRef: 'nested#bill', providerStoryId: 'alternate' }, true],
      [{ targetRef: 'nested#bill#step', instanceOverrides }, false],
    ] as const) {
      const source = { ...journey, prerequisiteBindings: [binding] };
      expect(validateJourney(source)).toBe(valid);
      expect(DomainJourneyASTSchema.safeParse(source).success).toBe(valid);
    }
  });

  it('preserves lineage node and edge alternatives', () => {
    const validate = validatorFor('traceability');
    const path = `${step.workObjectRef}#total`;
    const node = {
      path,
      entityRef: step.workObjectRef,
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
