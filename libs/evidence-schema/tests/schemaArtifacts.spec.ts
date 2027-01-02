import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  StorySchema,
  EntityASTSchema,
  RelationshipASTSchema,
  RuleASTSchema,
} from '../src/index.js';
import { generateFmSchemaArtifacts } from '../src/schemaArtifacts.js';
import { loadFixtureModel } from './support/fixtures.js';
import { xiqiao } from './story-design/xiqiao.js';

const readSchema = (file: string) =>
  readFileSync(new URL(`../schemas/${file}`, import.meta.url), 'utf8');
const schemaId = (name: string) =>
  `https://jayclock.dev/fm/${name}.schema.json`;
const artifacts = generateFmSchemaArtifacts();
const ajv = new Ajv2020({ strict: false, validateFormats: false });
for (const file of Object.keys(artifacts))
  ajv.addSchema(JSON.parse(readSchema(file)));

const document = loadFixtureModel();
const { manifest: model } = document;
const [entity] = document.entities;
if (!entity) throw new Error('expected a fixture entity');
const validatorFor = (name: string) => ajv.compile({ $ref: schemaId(name) });
const validateStory = validatorFor('story');
const step = {
  id: 'step',
  sequence: 1,
  actorRef: entity.id,
  kind: 'operation',
  objectRef: entity.id,
  operation: { action: 'create' },
  activity: '签署',
  asOf: '2026-01-15T09:30:00+08:00',
  values: { date: '2026-01-15', items: [1, { name: 'example' }] },
};
const story = {
  type: 'story',
  id: 'story.example',
  title: 'Example',
  kind: 'primary',
  contextRef: entity.id,
  inputs: {},
  scenes: [{ id: 'main', title: 'Example', steps: [step] }],
};

const withStep = (override: object) => ({
  ...story,
  scenes: [{ ...story.scenes[0], steps: [{ ...step, ...override }] }],
});
const compiledStory = {
  type: 'story',
  id: story.id,
  title: story.title,
  kind: story.kind,
  primaryContextRef: entity.id,
  steps: [
    {
      id: step.id,
      sequence: 1,
      actorRef: entity.id,
      objectRef: entity.id,
      activity: step.activity,
      values: {},
      basedOn: [],
    },
  ],
};

describe('published FM JSON Schemas', () => {
  it.each([
    ['2024-02-29t12:30:00.123z', true],
    ['2026-01-15t12:30:00-08:00', true],
    ['2026-02-29T12:30:00Z', false],
    ['2026-01-15T12:30Z', false],
    ['2026-01-15T12:30:00', false],
    ['2026-01-15T12:30:00+24:00', false],
  ] as const)(
    'checks story clocks in both schema formats: %s',
    (asOf, valid) => {
      const source = withStep({ asOf });
      expect(StorySchema.safeParse(source).success).toBe(valid);
      expect(validateStory(source)).toBe(valid);
    },
  );

  it.each(Object.entries(artifacts))(
    'keeps %s in sync with Zod',
    (file, generated) => {
      expect(readSchema(file)).toBe(generated);
    },
  );

  it('publishes activity details only on narrative steps and notes on every step kind', () => {
    const activity = {
      actor: '小林',
      activity: '阅读',
      workObject: '协议',
      objectRef: entity.id,
    };
    const note = { group: '签约', annotation: '确认条款' };
    const narrative = {
      ...note,
      kind: 'narrative',
      id: 'read',
      text: '小林逐项核对了条款。',
      activity,
    };
    const call = {
      ...note,
      kind: 'reference',
      id: 'call',
      storyRef: 'order',
      bindings: {},
    };
    const steps = [narrative, { ...step, ...note }, call];
    const current = { ...story, scenes: [{ ...story.scenes[0], steps }] };
    expect(validateStory(current)).toBe(true);
    expect(StorySchema.parse(current)).toEqual(current);
    for (const invalid of [
      { ...story, storytelling: { activities: [{ ...activity, id: 'read' }] } },
      withStep({ activity }),
      withStep({ group: ' ' }),
      ...[
        { ...narrative, text: '' },
        { ...narrative, activity: { ...activity, afterStepId: 'step' } },
        { ...call, activity },
      ].map((item) => ({
        ...story,
        scenes: [{ ...story.scenes[0], steps: [item] }],
      })),
    ]) {
      expect(validateStory(invalid)).toBe(false);
      expect(StorySchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('requires query cardinality in authored operations and never accepts a compiled evidence index', () => {
    const validate = validateStory;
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
    expect(validate(compiledStory)).toBe(false);
    query.operation.cardinality = 'several';
    expect(validate(source)).toBe(false);
  });
  it('publishes authored stories separately from compiler indexes', () => {
    const validateCatalog = validatorFor('story-catalog');
    expect(validateCatalog(xiqiao)).toBe(true);
    expect(validateCatalog([compiledStory])).toBe(false);
    const manifest = validatorFor('model');
    expect(manifest(model)).toBe(true);
  });

  it('retains explicit simulation labels without allowing a historical verification claim', () => {
    const validate = validateStory;
    const marked = {
      ...withStep({ basedOn: [], provenance: 'simulation' }),
      provenance: 'simulation',
    };
    expect(validate(marked)).toBe(true);
    expect(StorySchema.parse(marked)).toEqual(marked);
    for (const candidate of [
      { ...marked, provenance: 'verified' },
      withStep({ provenance: 'verified' }),
    ]) {
      expect(validate(candidate)).toBe(false);
      expect(StorySchema.safeParse(candidate).success).toBe(false);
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

  it('requires a request for confirmation decisions but not deadline breaches', () => {
    const validate = validatorFor('rule');
    const decision = document.rules.find(({ kind }) => kind === 'completion')!;
    const subjectRef = decision.trigger!.subjectRef;
    const requestRef = decision.trigger!.requestRef;
    for (const [kind, event, request, valid] of [
      ['completion', 'on_write', true, true],
      ['completion', 'on_write', false, false],
      ['breach', 'on_write', true, true],
      ['breach', 'on_write', false, false],
      ['breach', 'on_deadline', false, true],
      ['breach', 'on_deadline', true, false],
      ['invariant', 'on_write', true, false],
      ['invariant', 'on_write', false, true],
    ] as const) {
      const rule = {
        ...decision,
        kind,
        trigger: {
          event,
          subjectRef: event === 'on_deadline' ? requestRef : subjectRef,
          ...(request && { requestRef }),
        },
      };
      expect(validate(rule)).toBe(valid);
      expect(RuleASTSchema.safeParse(rule).success).toBe(valid);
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

  it('permits rehearsal options on composition bindings but not prerequisites in both schema formats', () => {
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
      expect(StorySchema.safeParse(source).success).toBe(valid);
    }
    for (const [binding, valid] of [
      [{ targetRef: 'bill' }, false],
      [{ targetRef: 'bill', stepId: 'step' }, true],
      [{ targetRef: 'nested#bill', instanceOverrides }, true],
      [{ targetRef: 'nested#bill', providerStoryId: 'alternate' }, true],
      [{ targetRef: 'nested#bill#step', instanceOverrides }, false],
    ] as const) {
      const source = {
        ...story,
        id: 'checkout',
        composition: {
          rootStoryRef: story.id,
          prerequisiteBindings: [binding],
        },
      };
      expect(validateStory(source)).toBe(valid);
      expect(StorySchema.safeParse(source).success).toBe(valid);
    }
  });
});
