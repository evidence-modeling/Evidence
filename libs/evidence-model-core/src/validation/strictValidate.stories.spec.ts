import { describe, expect, it } from 'vitest';
import {
  deriveStoryStepInputs,
  validateStoryStepValues,
  strictValidateDomainModel,
  storyLineageFixtures,
  storyLineageSteps,
} from '../index.js';
import {
  StoryStepASTSchema,
  type StoryStepAST,
  type IssuanceProgram,
  type Story,
} from '@evidence/schema';
import { fixtureIssuance, issueScene } from '../testing/modelFixture.js';
import { dedupeIssues } from './errors.js';
import { mapZodIssues } from './mapZodIssues.js';
import { DomainModelDocumentSchema } from './strictValidate.js';
import {
  loadFixtureModel,
  requireParticipant,
} from '../../tests/support/fixtures.js';
import { standardTimes } from '../../tests/support/strictValidation.js';

const step: StoryStepAST = {
  id: 'pay',
  sequence: 1,
  actorRef: '22667a55-c54f-56d5-a518-5e0c4b24d730',
  activity: '发起',
  workObjectRef: '05d382d1-d743-5da3-8985-3f8277790a2c',
  targetActorRef: '9e7cfa2e-e7ed-5fc0-8b6a-750c12ec6634',
  asOf: '2026-03-31T10:00:00Z',
  basedOn: [],
  values: {
    expired_at: '2026-03-31T11:00:00Z',
    requested_minor_units: 100,
    request_number: 'R-1',
  },
};
const parent: IssuanceProgram = {
  id: 'payment',
  title: '付款',
  kind: 'primary',
  primaryContextRef: 'b42f9151-623d-5450-b4a0-8d9713d923bf',
  steps: [step, { ...step, id: 'finish', sequence: 2, basedOn: ['pay'] }],
};
const child: IssuanceProgram = {
  ...parent,
  id: 'late',
  kind: 'breach_branch',
  forkedFrom: { storyId: 'payment', stepId: 'pay' },
  steps: [
    {
      ...step,
      basedOn: ['payment#pay'],
    },
  ],
};
function paymentFixture(stories: IssuanceProgram[]) {
  const model = loadFixtureModel();
  model.stories = stories.map(fixtureIssuance);
  return model;
}
const validate = (...stories: IssuanceProgram[]) =>
  strictValidateDomainModel(paymentFixture(stories));

describe('read operation source references', () => {
  const first = {
    kind: 'operation' as const,
    id: 'first',
    sequence: 1,
    actorRef: step.actorRef,
    operation: { action: 'read', cardinality: 'one' } as const,
    activity: '查阅',
    scope: 'authorized' as const,
    readKind: 'canonical_detail' as const,
    objectRef: step.workObjectRef,
  };
  const second = { ...first, id: 'second', sequence: 2, targetRef: first.id };
  const orderedReads = { steps: [first, second] };
  function check({
    steps,
    prerequisites,
  }: {
    steps: Story['scenes'][number]['steps'];
    prerequisites?: Story['prerequisites'];
  }) {
    const model = paymentFixture([
      {
        ...parent,
        fixtures: [
          {
            id: 'seed',
            workObjectRef: step.workObjectRef,
            values: step.values,
          },
        ],
      },
    ]);
    model.stories.push({
      type: 'story',
      id: 'read.payment',
      title: '查阅付款',
      origin: 'authored',
      contextRef: parent.primaryContextRef,
      prerequisites,
      inputs: {},
      scenes: [{ id: 'main', title: '查阅付款', steps }],
    });
    return strictValidateDomainModel(model).issues.filter(
      ({ code }) => code === 'story.query',
    );
  }

  it('resolves local references in scene order and reports the forward reference at its authored index', () => {
    expect(check(orderedReads)).toEqual([]);
    expect(check({ steps: [second, first] })).toEqual([
      expect.objectContaining({
        path: 'stories[1].scenes[0].steps[0]',
        message: 'Unknown earlier source first.',
      }),
    ]);
  });

  it('exposes fixture and step references through a single aliased prerequisite up to its cutoff', () => {
    const prerequisite = { storyId: parent.id, alias: 'setup', stepId: 'pay' };
    const prerequisites = [prerequisite];
    const steps = ['setup#seed', 'seed', 'setup#pay', 'pay'].map(
      (targetRef, index) => ({
        ...first,
        id: `read-${index}`,
        sequence: index + 1,
        targetRef,
      }),
    );
    expect(check({ ...orderedReads, prerequisites, steps })).toEqual([]);
    expect(
      check({
        ...orderedReads,
        prerequisites,
        steps: [
          { ...first, targetRef: 'setup#finish' },
          { ...second, targetRef: 'payment#pay' },
        ],
      }),
    ).toEqual([
      expect.objectContaining({
        path: 'stories[1].scenes[0].steps[0]',
        message: 'Unknown earlier source setup#finish.',
      }),
      expect.objectContaining({
        path: 'stories[1].scenes[0].steps[1]',
        message: 'Unknown earlier source payment#pay.',
      }),
    ]);
    expect(
      check({
        ...orderedReads,
        prerequisites: [{ ...prerequisite, stepId: 'missing' }],
        steps: [{ ...first, targetRef: 'setup#seed' }],
      }),
    ).toEqual([
      expect.objectContaining({ path: 'stories[1].prerequisites[0]' }),
      expect.objectContaining({ path: 'stories[1].scenes[0].steps[0]' }),
    ]);
    expect(
      check({
        ...orderedReads,
        prerequisites: [prerequisite, { ...prerequisite, alias: 'other' }],
        steps: [{ ...first, targetRef: 'pay' }],
      }),
    ).toEqual([
      expect.objectContaining({
        path: 'stories[1].scenes[0].steps[0]',
        message: 'Unknown earlier source pay.',
      }),
    ]);
  });
});

describe('issuance validation', () => {
  it('reports the same graph errors as Zod and collects warnings only for valid syntax', () => {
    for (const invalidSyntax of [false, true])
      for (const invalidActor of [false, true])
        for (const missingClock of [false, true]) {
          const input = paymentFixture([
            {
              ...parent,
              title: invalidSyntax ? '' : parent.title,
              steps: [
                {
                  ...step,
                  asOf: missingClock ? undefined : step.asOf,
                  actorRef: invalidActor ? step.workObjectRef : step.actorRef,
                },
              ],
            },
          ]);
          const parsed = DomainModelDocumentSchema.safeParse(input);
          const checked = strictValidateDomainModel(input);
          expect(checked.valid).toBe(!invalidSyntax && !invalidActor);
          expect(checked.issues).toEqual(
            parsed.success
              ? []
              : dedupeIssues(mapZodIssues(parsed.error.issues, input)),
          );
          expect(
            checked.warnings?.some(
              ({ path }) => path === 'stories[0].scenes[0].steps[0].asOf',
            ) ?? false,
          ).toBe(!invalidSyntax && missingClock);
        }
  });

  it('scopes equal step IDs to their owner and permits inherited inputs', () => {
    expect(validate(parent, child).issues).toEqual([]);
  });
  it('warns about unresolved dependencies but refuses self references, missing anchors and time travel', () => {
    for (const ref of ['payment#finish', 'unknown', 'other#pay'])
      expect(
        validate(parent, { ...child, steps: [{ ...step, basedOn: [ref] }] }),
      ).toMatchObject({
        valid: true,
        warnings: expect.arrayContaining([
          expect.objectContaining({ code: 'story.dependency' }),
        ]),
      });
    expect(
      validate(parent, { ...child, steps: [{ ...step, basedOn: ['pay'] }] })
        .issues[0]?.code,
    ).toBe('story.dependency');
    expect(
      validate(
        { ...parent, steps: [{ ...step, asOf: '2027-01-01T00:00:00Z' }] },
        child,
      ).issues[0]?.code,
    ).toBe('story.dependency');
    expect(
      validate(parent, {
        ...child,
        forkedFrom: { storyId: 'payment', stepId: 'absent' },
      }).issues[0]?.code,
    ).toBe('story.fork');
    expect(
      validate(
        { ...parent, prerequisites: [{ storyId: 'late', stepId: 'pay' }] },
        child,
      ).issues[0]?.code,
    ).toBe('story.fork');
  });
  it('replays distinct aliases and their transitive dependencies, with independent cutoffs', () => {
    const base = { ...parent, id: 'base' };
    const upstream = {
      ...parent,
      prerequisites: [{ storyId: 'base' }],
      steps: [{ ...step, basedOn: ['base#pay'] }, parent.steps[1]!],
    };
    const consumer = {
      ...parent,
      id: 'join',
      prerequisites: [
        { storyId: 'payment', stepId: 'pay', alias: 'left' },
        { storyId: 'payment', alias: 'right' },
      ],
      steps: [{ ...step, basedOn: ['left#pay', 'right#finish'] }],
    };
    expect(validate(base, upstream, consumer).issues).toEqual([]);
    const byId = new Map(
      [base, upstream, consumer].map((story) => [story.id, story]),
    );
    const facts = storyLineageSteps(byId, 'join');
    expect(facts.map(({ ref }) => ref)).toEqual([
      'left/base#pay',
      'left/base#finish',
      'right/base#pay',
      'right/base#finish',
      'left#pay',
      'right#pay',
      'right#finish',
      'join#pay',
    ]);
    expect(
      facts.find(({ ref }) => ref === 'left#pay')?.resolveRef('base#pay'),
    ).toBe('left/base#pay');
    expect(
      validate(base, upstream, {
        ...consumer,
        steps: [{ ...step, basedOn: ['left#finish'] }],
      }).warnings,
    ).toContainEqual(expect.objectContaining({ code: 'story.dependency' }));
  });
  it('validates roles, evidence, values, trigger rules and capture sources', () => {
    for (const patch of [
      { actorRef: '05d382d1-d743-5da3-8985-3f8277790a2c' },
      { targetActorRef: '1ad0b0d9-1b17-56e7-aeae-d04695799000' },
      { workObjectRef: '9e7cfa2e-e7ed-5fc0-8b6a-750c12ec6634' },
    ])
      expect(
        validate({ ...parent, steps: [{ ...step, ...patch }] }).valid,
      ).toBe(false);
    expect(
      validate(parent, {
        ...child,
        forkedFrom: { ...child.forkedFrom!, triggerRuleRef: 'rule.ghost' },
      }).valid,
    ).toBe(false);
  });
  it('rejects retired UI declarations with migration advice while keeping HTTP assertions', () => {
    const current = { ...step, expect: { '$.requested_minor_units': 100 } };
    expect(StoryStepASTSchema.parse(current)).toEqual(current);
    const visible = {
      id: 'result',
      observerRef: step.actorRef,
      trigger: 'after-action',
      requirement: 'visible',
      field: 'requested_minor_units',
    };
    for (const observations of [[], [visible], null]) {
      const legacy = { ...current, observations };
      expect(validate({ ...parent, steps: [legacy] })).toMatchObject({
        valid: false,
        issues: [
          {
            code: 'story.shape',
            objectId: parent.id,
            path: 'stories[0].scenes[0].steps[0].observations',
            message: expect.stringMatching(
              /pay.*downstream tests.*remove observations.*expect.*read operations/,
            ),
          },
        ],
      });
    }
  });
  it('reserves other_evidence write steps for terminal escalation hand-offs', () => {
    const model = loadFixtureModel();
    const evidenceRef = '1bc5264d-d2f2-5ef5-ac18-304e9ee476fc';
    model.entities.push({
      type: 'entity',
      category: 'evidence',
      kind: 'other_evidence',
      id: evidenceRef,
      key: 'evidence.receipt-copy',
      name: 'Receipt Copy',
      label: '回执留存',
      contextRef: parent.primaryContextRef,
      responsibleRoleRef: step.actorRef,
      attributes: standardTimes('other_evidence'),
    });
    const handOff = {
      ...child,
      steps: [
        {
          ...step,
          id: 'handoff',
          workObjectRef: evidenceRef,
          asOf: '2026-03-31T11:01:00Z',
          basedOn: ['payment#pay'],
          values: {},
        },
      ],
    };
    const issue = expect.objectContaining({
      code: 'story.reference',
      objectId: handOff.id,
      path: 'stories[1].scenes[0].steps[0].objectRef',
      message: expect.stringContaining('fulfillment_confirmation'),
    });
    model.stories = [{ ...parent, steps: [step] }, handOff].map(
      fixtureIssuance,
    );
    expect(strictValidateDomainModel(model).issues).toContainEqual(issue);

    model.relationships.push({
      type: 'relationship',
      id: 'relation.handoff',
      kind: 'references',
      label: '移交法务',
      notes: '将未付款争议移交法务。',
      sourceRef: evidenceRef,
      targetRef: step.workObjectRef,
      flowKind: 'escalation',
    });
    // An escalation edge alone is not projected as a terminal hand-off.
    expect(strictValidateDomainModel(model).issues).toContainEqual(issue);
    model.relationships.at(-1)!.terminalRemedyKind = 'lawsuit';
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.fork',
        message: expect.stringContaining('has no breach rule'),
      }),
    );
    model.rules.push({
      type: 'rule',
      id: 'rule.late-payment',
      kind: 'breach',
      contextRef: parent.primaryContextRef,
      label: '付款逾期',
      description: '已超过付款截止时点。',
      resultType: 'bool',
      bindings: {},
      expression: 'true',
      trigger: { event: 'on_deadline', subjectRef: step.workObjectRef },
    });
    expect(strictValidateDomainModel(model).issues).toEqual([]);

    // Ordinary evidence is still allowed as an input and in read operations.
    model.relationships.pop();
    model.stories = [
      fixtureIssuance({
        ...parent,
        inputs: [{ id: 'receipt', entityRef: evidenceRef }],
        steps: [{ ...step, basedOn: ['receipt'] }],
      }),
      {
        type: 'story',
        id: 'read-receipt',
        origin: 'authored',
        title: '查阅回执',
        contextRef: parent.primaryContextRef,
        inputs: {},
        scenes: [
          {
            id: 'main',
            title: '查阅回执',
            steps: [
              {
                kind: 'operation',
                id: 'receipt',
                sequence: 1,
                actorRef: step.actorRef,
                activity: '查阅',
                scope: 'authorized',
                operation: { action: 'read', cardinality: 'many' },
                readKind: 'top_level_collection',
                objectRef: evidenceRef,
              },
            ],
          },
        ],
      },
    ];
    expect(strictValidateDomainModel(model).issues).toEqual([]);
  });

  it('requires unique story and step identities and sequence numbers', () => {
    expect(validate(parent, parent).valid).toBe(false);
    for (const extra of [
      { ...step, id: 'also-pay' },
      { ...step, sequence: 2 },
    ])
      expect(validate({ ...parent, steps: [step, extra] }).valid).toBe(false);
  });
  it('validates ordered Domain fixtures and their use by branch evidence', () => {
    const model = loadFixtureModel();
    const product = requireParticipant(
      model,
      'eb9e26ab-ae49-573c-881a-61725c6e7b07',
    );

    const fixture = {
      id: 'product',
      workObjectRef: product.id,
      values: { product_code: 'A' },
    };
    const capture = { stepRef: 'payment#product', jsonpath: '$.id' };
    const withFixture = { ...parent, fixtures: [fixture] };
    const branch = {
      ...child,
      fixtures: [
        {
          ...fixture,
          id: 'variant',
          dependsOn: [capture.stepRef],
          pathParameters: { productId: capture },
        },
      ],
      steps: [
        {
          ...step,
          basedOn: ['variant'],
          pathParameters: { productId: capture },
        },
      ],
    };
    const check = (first: IssuanceProgram, second: IssuanceProgram = branch) =>
      strictValidateDomainModel({
        ...model,
        stories: [first, second].map(fixtureIssuance),
      });
    expect(check(withFixture).issues).toEqual([]);
    expect(
      storyLineageFixtures(
        new Map([
          [parent.id, withFixture],
          [child.id, branch],
        ]),
        child.id,
      ).map(({ storyId, fixture }) => `${storyId}#${fixture.id}`),
    ).toEqual(['payment#product', 'late#variant']);
    expect(
      check({ ...withFixture, steps: [{ ...step, workObjectRef: product.id }] })
        .issues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'story.reference' }),
      ]),
    );
    for (const patch of [
      { workObjectRef: step.workObjectRef },
      { values: { product_code: 9 } },
      { dependsOn: ['pay'] },
      { actorRef: step.actorRef },
      { asOf: step.asOf },
      { id: 'pay' },
    ]) {
      expect(
        check({ ...withFixture, fixtures: [{ ...fixture, ...patch }] }).valid,
      ).toBe(false);
    }
    expect(
      check(withFixture, {
        ...branch,
        steps: [{ ...step, basedOn: ['product'] }],
      }).warnings,
    ).toContainEqual(expect.objectContaining({ code: 'story.dependency' }));
  });
  it('validates CEL integer ranges and duration text in Story steps and fixtures', () => {
    const model = loadFixtureModel();
    const request = model.entities.find(({ id }) => id === step.workObjectRef)!;
    const product = requireParticipant(
      model,
      'eb9e26ab-ae49-573c-881a-61725c6e7b07',
    );
    request.attributes!.push(
      {
        name: 'elapsed',
        label: 'Elapsed',
        meaning: 'Elapsed time',
        valueType: 'duration',
        required: true,
      },
      {
        name: 'count',
        label: 'Count',
        meaning: 'Event count',
        valueType: 'uint',
        required: true,
      },
    );
    product.attributes!.push({
      name: 'change',
      label: 'Change',
      meaning: 'Count change',
      valueType: 'int',
      required: true,
    });
    const sample = {
      ...step,
      values: { ...step.values, elapsed: '1ns', count: '18446744073709551615' },
    };
    const fixture = {
      id: 'product',
      workObjectRef: product.id,
      values: { product_code: 'A', change: '-9223372036854775808' },
    };
    model.stories = [{ ...parent, steps: [sample], fixtures: [fixture] }].map(
      fixtureIssuance,
    );
    expect(strictValidateDomainModel(model).issues).toEqual([]);

    const source = model.stories[0]!;
    const { values } = issueScene(source).steps[0]!;
    values.elapsed = '1 day';
    values.count = '18446744073709551616';
    source.fixtures![0]!.values.change = '-9223372036854775809';
    expect(strictValidateDomainModel(model).issues).toEqual([
      expect.objectContaining({
        code: 'story.value',
        path: 'stories[0].fixtures[0].values.change',
      }),
      expect.objectContaining({
        code: 'story.value',
        path: 'stories[0].scenes[0].steps[0].values.elapsed',
      }),
      expect.objectContaining({
        code: 'story.value',
        path: 'stories[0].scenes[0].steps[0].values.count',
      }),
    ]);
  });

  it('warns about missing inputs only for empty skeletons and fragments', () => {
    const draft = StoryStepASTSchema.parse({
      ...step,
      values: undefined,
      asOf: undefined,
    });
    expect(draft.values).toEqual({});
    expect(validate({ ...parent, steps: [draft] })).toMatchObject({
      valid: true,
      warnings: expect.arrayContaining([
        expect.objectContaining({ path: 'stories[0].scenes[0].steps[0].asOf' }),
        expect.objectContaining({
          path: 'stories[0].scenes[0].steps[0].values.expired_at',
        }),
      ]),
    });
    const partial = { ...step, values: {} };
    const deadlineIssue = expect.objectContaining({
      code: 'story.input.required',
      path: 'stories[0].scenes[0].steps[0].values.expired_at',
      message: "missing required input 'expired_at' (timestamp)",
    });
    const check = (sample: StoryStepAST) =>
      validate({ ...parent, steps: [sample] });
    expect(check(partial).issues).toContainEqual(deadlineIssue);
    expect(
      check({ ...partial, asOf: undefined, values: { request_number: 'R-1' } })
        .issues,
    ).toContainEqual(deadlineIssue);
    expect(
      validate({
        ...parent,
        inputs: [{ id: 'upstream', entityRef: step.workObjectRef }],
        steps: [partial],
      }),
    ).toMatchObject({
      valid: true,
      warnings: expect.arrayContaining([deadlineIssue]),
    });
  });

  it.each([
    ['unknown_field', true],
    ['requested_minor_units', '1e2'],
    ['expired_at', '2026-03-31T11:00:00'],
    ['started_at', '2026-03-31T10:00:00Z'],
  ])('rejects invalid step input %s at write time', (name, value) => {
    const values = { ...step.values, [name]: value };
    expect(
      validate({ ...parent, steps: [{ ...step, values }] }).issues,
    ).toContainEqual(
      expect.objectContaining({
        code: 'story.value',
        path: `stories[0].scenes[0].steps[0].values.${name}`,
      }),
    );
  });

  it('derives the caller contract and rejects reference and derivation overrides', () => {
    const model = loadFixtureModel();
    const entity = model.entities.find(({ id }) => id === step.workObjectRef)!;
    const facts = entity.attributes!;
    facts.find(
      ({ name }) => name === 'requested_minor_units',
    )!.derivedByRuleRef = 'rule.computed';
    facts.find(({ name }) => name === 'request_number')!.source = {
      kind: 'reference',
      entityRef: entity.id,
      attribute: 'request_number',
    };
    const inputs = deriveStoryStepInputs(entity, model.rules, [], new Map());
    expect(inputs.filter(({ required }) => required)).toEqual([
      {
        name: 'expired_at',
        valueType: 'timestamp',
        required: true,
        timeRole: 'deadline',
      },
    ]);
    expect(validateStoryStepValues(inputs, step.values)).toEqual([
      expect.objectContaining({
        kind: 'invalid',
        name: 'requested_minor_units',
      }),
      expect.objectContaining({ kind: 'invalid', name: 'request_number' }),
    ]);
  });
  it('checks clocks, JSON facts and negative HTTP overrides', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    for (const patch of [
      { inputs: {} },
      { asOf: 'yesterday' },
      { asOf: '2026-02-30T00:00:00Z' },
      { values: cycle },
      { values: { amount: Infinity } },
      { expect: { error: Infinity } },
      { basedOn: ['a', 'a'] },
      { expectedStatus: 201.5 },
    ])
      expect(StoryStepASTSchema.safeParse({ ...step, ...patch }).success).toBe(
        false,
      );
  });
  it('accepts optional narration and rejects the former step description', () => {
    const narration = '买方发出付款申请，待卖方核对到账情况。';
    expect(StoryStepASTSchema.parse({ ...step, narration }).narration).toBe(
      narration,
    );
    expect(StoryStepASTSchema.parse(step).narration).toBeUndefined();
    for (const patch of [{ narration: ' \n ' }, { description: narration }])
      expect(StoryStepASTSchema.safeParse({ ...step, ...patch }).success).toBe(
        false,
      );
  });
});

describe('breach branch constraints', () => {
  it('requires a contract and rejects evidence slots and ordinary confirmations as anchors', () => {
    const { entities } = loadFixtureModel();
    const primaryContextRef = entities.find(
      (e) => e.kind === 'pre_contract',
    )!.id;
    expect(
      validate(
        { ...parent, primaryContextRef },
        { ...child, primaryContextRef },
      ).issues,
    ).toContainEqual(
      expect.objectContaining({
        code: 'story.fork',
        path: 'stories[1].contextRef',
      }),
    );
    for (const key of ['role.payment-proof', 'confirmation.payment']) {
      const workObjectRef = entities.find((e) => e.key === key)!.id;
      expect(
        validate({ ...parent, steps: [{ ...step, workObjectRef }] }, child)
          .issues,
      ).toContainEqual(
        expect.objectContaining({
          code: 'story.fork',
          path: 'stories[1].forkedFrom.stepId',
        }),
      );
    }
  });

  it.each(['escalation', 'breach_compensation'] as const)(
    'rejects marking a confirmation as a %s source',
    (flowKind) => {
      const model = loadFixtureModel();
      const confirmation = model.entities.find(
        (e) => e.key === 'confirmation.payment',
      )!;
      const edge = model.relationships.find(
        (e) =>
          e.sourceRef === confirmation.id && e.targetRef === step.workObjectRef,
      )!;
      edge.flowKind = flowKind;
      model.stories = [
        { ...parent, steps: [{ ...step, workObjectRef: confirmation.id }] },
        child,
      ].map(fixtureIssuance);
      expect(strictValidateDomainModel(model).issues).toContainEqual(
        expect.objectContaining({
          code: 'relationship.breachFlow.invalid',
          objectId: edge.id,
        }),
      );
    },
  );

  it('checks the inclusive fork clock against the first operation in scene order', () => {
    const check = (asOf: string) =>
      validate(parent, {
        ...child,
        forkedFrom: { ...child.forkedFrom!, asOf },
        steps: [
          step,
          { ...step, id: 'later', sequence: 3, asOf: '2026-03-31T12:00:00Z' },
        ],
      });
    expect(check(step.asOf!).issues).toEqual([]);
    for (const time of ['09:59:59', '10:00:01'])
      expect(check(`2026-03-31T${time}Z`).issues).toContainEqual(
        expect.objectContaining({
          code: 'story.fork',
          path: 'stories[1].forkedFrom.asOf',
        }),
      );
  });

  it('requires a reachable evidence reference for each cross-context breach prerequisite', () => {
    const evidence = loadFixtureModel().entities.find(
      (e) => e.key === 'confirmation.wechat-payment',
    )!;
    if (evidence.category !== 'evidence') throw new Error('expected evidence');
    const remedy = {
      ...parent,
      id: 'remedy',
      primaryContextRef: evidence.contextRef!,
      prerequisites: [{ storyId: child.id, alias: 'debt', stepId: 'pay' }],
    };
    const check = (patch: Partial<StoryStepAST>) =>
      validate(
        parent,
        { ...child, steps: [...child.steps, parent.steps[1]!] },
        {
          ...remedy,
          steps: [
            {
              ...step,
              actorRef: evidence.responsibleRoleRef!,
              workObjectRef: evidence.id,
              values: {
                payment_number: 'P-1',
                request_number: 'R-1',
                paid_minor_units: 100,
              },
              ...patch,
            },
          ],
        },
      );
    const issue = expect.objectContaining({
      code: 'story.dependency',
      path: 'stories[2].prerequisites[0]',
    });
    for (const basedOn of [[], ['late#pay'], ['debt#finish'], ['payment#pay']])
      expect(check({ basedOn }).issues).toContainEqual(issue);
    for (const patch of [
      { basedOn: ['debt#pay'] },
      { pathParameters: { debt: { stepRef: 'debt#pay', jsonpath: '$.id' } } },
    ]) {
      expect(check(patch).issues).toEqual([]);
    }
  });
});
