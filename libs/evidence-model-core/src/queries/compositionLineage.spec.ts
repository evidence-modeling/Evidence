import { describe, expect, it } from 'vitest';
import { loadFixtureModel } from '../../tests/support/fixtures.js';
import {
  upsertStoryComposition,
  type CompositionPlan,
} from '../story/storyComposition.js';
import { selectStoryPlans } from '../story/selectStoryPlans.js';
import { evidenceScene } from '../testing/modelFixture.js';
import {
  resolveComposition,
  resolveCompositionLineage,
  resolveStory,
  storyRehearsalValues,
  strictValidateDomainModel,
} from '../index.js';
import type {
  DomainModelDocument,
  OperationStep,
  Story,
  StoryContent,
  StoryInstanceOverrides,
} from '@evidence/schema';

const fixture = loadFixtureModel();
function entity(key: string) {
  const item = fixture.entities.find((candidate) => candidate.key === key);
  if (!item || !('contextRef' in item))
    throw new Error(`unknown contextual entity '${key}'`);
  return item;
}
const pay = entity('request.payment');
const role = entity('role.payment-proof');
const receipt = entity('confirmation.wechat-payment');
const quote = entity('proposal.product-quotation');
const actorRef = entity('role.buyer').id;
const responsibleById = new Map(
  [pay, receipt, quote].map((fact) => {
    if (fact.category !== 'evidence' || !fact.responsibleRoleRef)
      throw new Error(`Expected a responsible party of '${fact.key}'`);
    return [fact.id, fact.responsibleRoleRef];
  }),
);
const now = '2026-03-31T10:00:00Z';
const step = (
  id: string,
  sequence: number,
  objectRef: string,
  basedOn: string[] = [],
): Extract<OperationStep, { operation: { action: 'create' } }> => ({
  kind: 'operation',
  operation: { action: 'create' },
  id,
  sequence,
  objectRef,
  basedOn,
  actorRef: responsibleById.get(objectRef) ?? actorRef,
  asOf: now,
  activity: '出具',
  values:
    objectRef === quote.id
      ? { expired_at: '2026-04-01T10:00:00Z', unit_price_minor_units: 50 }
      : {},
});
function scenes(...steps: StoryContent[]) {
  return [{ id: 'main', title: '出具', steps }];
}
const channel: Story = {
  type: 'story',
  kind: 'primary',
  id: 'channel',
  title: '询价',
  contextRef: quote.contextRef!,
  inputs: {},
  scenes: scenes(step('quote', 1, quote.id)),
};
const customer: Story = {
  type: 'story',
  kind: 'primary',
  id: 'customer',
  title: '采购',
  contextRef: pay.contextRef!,
  inputs: {},
  prerequisites: [{ storyId: channel.id }],
  scenes: scenes(
    step('pay', 1, pay.id, ['channel#quote']),
    step('first', 2, role.id, ['pay']),
    step('second', 3, role.id, ['first']),
    {
      ...step('settle', 4, pay.id, ['second']),
      pathParameters: { proof: { stepRef: 'first', jsonpath: '$.id' } },
    },
  ),
};
const provider: Story = {
  type: 'story',
  kind: 'primary',
  id: 'provider',
  title: '代付',
  contextRef: receipt.contextRef!,
  inputs: { request: pay.id },
  scenes: scenes(step('receipt', 1, receipt.id, ['input.request'])),
};
const assembly: CompositionPlan = {
  id: 'checkout',
  title: '采购并结清',
  rootStoryId: customer.id,
  prerequisiteBindings: [
    { targetRef: 'channel', providerStoryId: 'another-channel' },
  ],
  roleBindings: ['first', 'second'].map((slotStepRef) => ({
    slotStepRef,
    providerStoryId: provider.id,
    returnStepId: 'receipt',
    inputBindings: { request: 'pay' },
  })),
};
function model(composition = assembly) {
  const document = structuredClone(fixture);
  document.stories = structuredClone([
    channel,
    { ...channel, id: 'another-channel' },
    customer,
    provider,
  ]);
  upsertStoryComposition(document, structuredClone(composition));
  return document;
}

function checkoutOf(document: DomainModelDocument) {
  return document.stories.find(({ id }) => id === assembly.id)!;
}

function withInstanceOverrides(instanceOverrides: StoryInstanceOverrides) {
  return model({
    ...assembly,
    prerequisiteBindings: [
      { ...assembly.prerequisiteBindings[0]!, instanceOverrides },
    ],
  });
}

describe('composition lineage', () => {
  it('preserves custom prose, repeated calls and instance values across source edits', () => {
    const document = withInstanceOverrides({
      label: '定金报价',
      steps: { quote: { values: { unit_price_minor_units: 900 } } },
    });
    const checkout = checkoutOf(document);
    const terms = {
      kind: 'narrative' as const,
      id: 'terms',
      text: '定金和尾款分别支付。',
    };
    checkout.scenes.unshift({
      id: 'contract',
      title: '合同条款',
      steps: [terms],
    });
    const snapshot = structuredClone(checkout);
    const [plan] = selectStoryPlans(document, { rootId: checkout.id });
    expect(plan?.timeline[0]).toMatchObject({
      id: terms.id,
      text: terms.text,
      sectionId: 'contract',
      title: '合同条款',
    });
    const { steps } = resolveCompositionLineage(document, checkout.id);
    expect(steps[0]?.step.values.unit_price_minor_units).toBe(50);
    expect(
      storyRehearsalValues(steps[0]!, quote, document.rules),
    ).toMatchObject({
      unit_price_minor_units: 900,
    });
    expect(
      steps
        .filter((item) => item.storyId === provider.id)
        .map((item) => item.ref),
    ).toEqual([
      'customer/@first/provider#receipt',
      'customer/@second/provider#receipt',
    ]);
    expect(steps.at(-1)?.resolveRef('first')).toBe(steps[2]!.ref);
    expect(steps.at(-1)?.resolveRef('second')).toBe(steps[3]!.ref);
    expect(checkout).toEqual(snapshot);
  });
  it('resolves a nested binding under a replacement, preserving the caller prefix and cutoff', () => {
    const document = model({
      ...assembly,
      prerequisiteBindings: [
        { targetRef: 'channel', providerStoryId: 'another-channel' },
        {
          targetRef: 'another-channel#source',
          providerStoryId: 'alternative',
          stepId: 'offer',
          instanceOverrides: { label: '备选报价', timeShift: '-PT1H' },
        },
      ],
    });
    document.stories[1] = {
      ...document.stories[1]!,
      scenes: scenes(step('quote', 1, quote.id, ['source#quote'])),
      prerequisites: [
        { storyId: channel.id, alias: 'source', stepId: 'quote' },
      ],
    };
    document.stories.push({
      ...channel,
      id: 'alternative',
      scenes: scenes(step('offer', 1, quote.id), step('extra', 2, quote.id)),
    });
    expect(strictValidateDomainModel(document).issues).toEqual([]);
    const { steps } = resolveCompositionLineage(document, assembly.id);
    expect(steps[0]).toMatchObject({
      ref: 'channel/source#offer',
      storyId: 'alternative',
      instanceLabel: '备选报价',
      step: { asOf: '2026-03-31T09:00:00Z' },
    });
    expect(steps[1]!.ref).toBe('channel#quote');
    expect(steps[1]!.resolveRef('source#quote')).toBe('channel/source#offer');
  });

  it('applies bindings in every delegation namespace and refuses an unreachable owner', () => {
    const document = model({
      ...assembly,
      prerequisiteBindings: [
        { targetRef: 'provider#channel', providerStoryId: 'another-channel' },
      ],
    });
    document.stories[3] = {
      ...provider,
      prerequisites: [{ storyId: channel.id }],
    };
    const { steps } = resolveCompositionLineage(document, assembly.id);
    expect(
      steps
        .filter((fact) => fact.storyId === 'another-channel')
        .map((fact) => fact.ref),
    ).toEqual([
      'customer/@first/channel#quote',
      'customer/@second/channel#quote',
    ]);
    const composition = checkoutOf(document).composition!;
    composition.rootStoryRef = channel.id;
    composition.roleBindings = [];
    expect(() => resolveCompositionLineage(document, assembly.id)).toThrow(
      /unreachable prerequisite/u,
    );
  });

  it('rejects a cycle introduced by replacing a prerequisite', () => {
    const document = model({
      ...assembly,
      prerequisiteBindings: [
        { targetRef: 'channel', providerStoryId: customer.id },
      ],
    });
    expect(() => resolveCompositionLineage(document, assembly.id)).toThrow(
      /cyclic story lineage/u,
    );
  });

  it('reports invalid and duplicate binding targets at the offending composition field', () => {
    const binding = { targetRef: 'channel', stepId: 'quote' };
    for (const targetRef of [
      'customer#channel',
      'missing',
      'unknown#channel',
    ]) {
      const document = model({
        ...assembly,
        prerequisiteBindings: [binding, { ...binding, targetRef }],
      });
      expect(strictValidateDomainModel(document).issues).toContainEqual(
        expect.objectContaining({
          code: 'story.composition',
          path: 'stories[4].composition.prerequisiteBindings[1].targetRef',
        }),
      );
    }
  });

  it('applies instance parameters to the substituted prerequisite and keeps authored facts unchanged', () => {
    const document = withInstanceOverrides({
      label: '提前报价',
      timeShift: '-P1D',
      steps: {
        quote: {
          asOf: '2026-03-30T14:00:00Z',
          values: { unit_price_minor_units: 900 },
        },
      },
    });
    expect(strictValidateDomainModel(document).issues).toEqual([]);
    const {
      steps: [instance],
    } = resolveCompositionLineage(document, assembly.id);
    expect(instance).toMatchObject({
      ref: 'channel#quote',
      instanceLabel: '提前报价',
      step: { asOf: '2026-03-30T14:00:00Z' },
    });
    expect(storyRehearsalValues(instance!, quote, document.rules)).toEqual({
      expired_at: '2026-03-31T14:00:00Z',
      unit_price_minor_units: 900,
    });
    expect(evidenceScene(document.stories[1]!).steps[0]?.values).toEqual({
      expired_at: '2026-04-01T10:00:00Z',
      unit_price_minor_units: 50,
    });
  });

  it('rejects an instance clock later than its downstream fact', () => {
    const document = withInstanceOverrides({ timeShift: '+PT1H' });
    expect(() => resolveCompositionLineage(document, assembly.id)).toThrow(
      /channel#quote.+customer#pay/u,
    );
    const { composition: _composition, ...owner } = checkoutOf(document);
    document.stories.unshift({ ...owner, id: 'standalone' });
    expect(strictValidateDomainModel(document).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.composition',
        path: 'stories[5].composition.rootStoryRef',
        message: expect.stringContaining('after applying the rehearsal clock'),
      }),
    );
  });

  it('rejects an override of a CEL-derived field and a step outside the replay', () => {
    const document = withInstanceOverrides({
      steps: { quote: { values: { unit_price_minor_units: 100 } } },
    });
    const attribute = document.entities
      .find(({ id }) => id === quote.id)!
      .attributes!.find(({ name }) => name === 'unit_price_minor_units')!;
    attribute.derivedByRuleRef = document.rules[0]!.id;
    expect(
      strictValidateDomainModel(document).issues.map(({ message }) => message),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "unknown or non-input attribute 'unit_price_minor_units'",
        ),
      ]),
    );
    const unknown = withInstanceOverrides({
      steps: { missing: { asOf: now } },
    });
    expect(() => resolveCompositionLineage(unknown, assembly.id)).toThrow(
      /unknown story instance step 'channel#missing'/u,
    );
  });

  it('rejects a cast override for a role unused by the effective provider', () => {
    const document = withInstanceOverrides({
      cast: [{ roleRef: role.id, name: '提供方' }],
    });
    expect(strictValidateDomainModel(document).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.composition',
        path: 'stories[4].composition.prerequisiteBindings[0].instanceOverrides.cast[0].roleRef',
      }),
    );
  });

  it('retains the prerequisite alias, isolates repeated calls, and redirects dependencies and captures', () => {
    expect(strictValidateDomainModel(model()).issues).toEqual([]);
    const { steps } = resolveCompositionLineage(model(), assembly.id);
    expect(steps.map(({ ref, storyId }) => [ref, storyId])).toEqual([
      ['channel#quote', 'another-channel'],
      ['customer#pay', 'customer'],
      ['customer/@first/provider#receipt', 'provider'],
      ['customer/@second/provider#receipt', 'provider'],
      ['customer#settle', 'customer'],
    ]);
    expect(steps[2]).toMatchObject({
      origin: 'delegated',
      callStack: [
        {
          parentStoryId: 'customer',
          slotStepId: 'first',
          roleEntityRef: role.id,
        },
      ],
    });
    expect(steps[2]!.resolveRef('request')).toBe('customer#pay');
    expect(steps[4]!.resolveRef('second')).toBe(steps[3]!.ref);
    expect(steps[4]!.resolveRef('first')).toBe(steps[2]!.ref);
  });

  it.each<Partial<CompositionPlan['roleBindings'][number]>>([
    { slotStepRef: 'pay' },
    { returnStepId: 'absent' },
    { inputBindings: {} },
    { inputBindings: { request: 'settle' } },
    { inputBindings: { request: 'channel#quote' } },
  ])('rejects invalid bindings: %j', (patch) => {
    const result = strictValidateDomainModel(
      model({
        ...assembly,
        roleBindings: [
          { ...assembly.roleBindings[0]!, ...patch },
          assembly.roleBindings[1]!,
        ],
      }),
    );
    expect(result.issues).toContainEqual(
      expect.objectContaining({ code: 'story.composition' }),
    );
  });

  it('passes a caller input through a nested delegation', () => {
    const document = model();
    const nestedRole = {
      ...role,
      id: 'b4a2c1c8-820d-5fc6-9f21-75fd6a3cec82',
      contextRef: provider.contextRef!,
    };
    const returned = entity('confirmation.payment');
    document.entities.push(nestedRole);
    document.relationships.push({
      type: 'relationship',
      id: 'relation.nested-payment',
      label: '扮演到账依据',
      kind: 'plays_role',
      sourceRef: returned.id,
      targetRef: nestedRole.id,
    });
    document.stories[3] = {
      ...provider,
      scenes: scenes(
        step('nested', 1, nestedRole.id, ['input.request']),
        step('receipt', 2, receipt.id, ['nested']),
      ),
    };
    document.stories.push({
      ...customer,
      id: 'nested-provider',
      prerequisites: [],
      inputs: { request: pay.id },
      scenes: scenes(step('returned', 1, returned.id, ['input.request'])),
    });
    checkoutOf(document).composition!.roleBindings = [
      ...assembly.roleBindings,
      {
        slotStepRef: 'provider#nested',
        providerStoryId: 'nested-provider',
        returnStepId: 'returned',
        inputBindings: { request: 'request' },
      },
    ];
    const { steps } = resolveCompositionLineage(document, assembly.id);
    const nested = steps.find(({ storyId }) => storyId === 'nested-provider')!;
    expect(nested.callStack?.map(({ slotStepId }) => slotStepId)).toEqual([
      'first',
      'nested',
    ]);
    expect(nested.resolveRef('request')).toBe('customer#pay');
    expect(
      steps.find(({ storyId }) => storyId === 'provider')?.resolveRef('nested'),
    ).toBe(nested.ref);
  });

  it('keeps bound inputs distinct from local outputs in each replay despite an unrelated dangling call', () => {
    const document = model();
    document.stories[3] = {
      ...provider,
      scenes: scenes(
        step('request', 1, pay.id, ['input.request']),
        step('source-input.request', 2, pay.id, ['request']),
        step('receipt', 3, receipt.id, ['source-input.request']),
      ),
    };
    document.stories.push({
      type: 'story',
      id: 'draft',
      title: '草稿',
      inputs: {},
      scenes: scenes({
        kind: 'reference',
        id: 'later',
        storyRef: 'missing',
        bindings: {},
      }),
    });
    const { steps } = resolveComposition(document, assembly.id);
    for (const slot of ['first', 'second']) {
      const scope = `customer/@${slot}/provider`;
      expect(
        steps
          .filter(({ ref }) => ref.startsWith(`${scope}#`))
          .map(({ basedOn }) => basedOn),
      ).toEqual([
        ['customer#pay'],
        [`${scope}#request`],
        [`${scope}#source-input.request`],
      ]);
    }
  });

  it('does not publish rejected creations as a delegated return or a provider input', () => {
    for (const [story, id, message] of [
      [provider, 'receipt', /return must be available/],
      [customer, 'pay', /needs a preceding/],
    ] as const) {
      const document = model();
      const source = document.stories.find((item) => item.id === story.id)!;
      evidenceScene(source).steps.find((step) => step.id === id)!.expect = {
        '$.status': 403,
      };
      expect(() => resolveCompositionLineage(document, assembly.id)).toThrow(
        message,
      );
    }
  });
  it('rejects a return dated after its slot', () => {
    const document = model();
    document.stories[3] = {
      ...provider,
      scenes: scenes({
        ...evidenceScene(provider).steps[0]!,
        asOf: '2026-04-01T10:00:00Z',
      }),
    };
    expect(strictValidateDomainModel(document).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.composition',
        path: 'stories[4].composition.roleBindings[0].returnStepId',
      }),
    );
  });

  it('rejects a dependency cycle through a provider', () => {
    const document = model();
    document.stories[3] = {
      ...provider,
      prerequisites: [{ storyId: customer.id, stepId: 'pay' }],
    };
    expect(() => resolveCompositionLineage(document, assembly.id)).toThrow(
      /cyclic composition/,
    );
  });

  it.each(['primary', 'breach_branch'] as const)(
    'rejects foreign work objects in a %s story',
    (kind) => {
      const document = model();
      document.stories[4] = {
        ...customer,
        id: 'foreign',
        kind,
        ...(kind === 'breach_branch' && {
          forkedFrom: { storyId: customer.id, stepId: 'pay' },
        }),
        scenes: scenes(step('foreign', 1, receipt.id)),
      };
      expect(strictValidateDomainModel(document).issues).toContainEqual(
        expect.objectContaining({
          code: 'story.reference',
          path: 'stories[4].scenes[0].steps[0].objectRef',
        }),
      );
    },
  );
});

describe('compositions that include a breach', () => {
  function breachModel() {
    const document = model({
      ...assembly,
      rootStoryId: 'late',
      prerequisiteBindings: [],
      roleBindings: [
        { ...assembly.roleBindings[0]!, slotStepRef: 'customer#first' },
      ],
    });
    document.stories[2] = {
      ...customer,
      scenes: scenes(
        step('pay', 1, pay.id),
        step('first', 2, role.id, ['pay']),
        step('anchor', 3, pay.id, ['first']),
        step('second', 4, role.id),
      ),
    };
    document.stories.push({
      ...customer,
      id: 'late',
      kind: 'breach_branch',
      prerequisites: [],
      forkedFrom: { storyId: customer.id, stepId: 'anchor', asOf: now },
      scenes: scenes(step('claim', 1, pay.id)),
    });
    return document;
  }

  it('requires all reachable slots and rejects a slot after the fork', () => {
    const document = breachModel();
    expect(strictValidateDomainModel(document).issues).toEqual([]);
    expect(resolveCompositionLineage(document, assembly.id).exception).toBe(
      true,
    );
    const composition = checkoutOf(document).composition!;
    composition.roleBindings!.push({
      ...assembly.roleBindings[1]!,
      slotStepRef: 'customer#second',
    });
    expect(() => resolveCompositionLineage(document, assembly.id)).toThrow(
      /unreachable slot 'customer#second'/u,
    );
    composition.roleBindings = [];
    expect(() => resolveCompositionLineage(document, assembly.id)).toThrow(
      /unbound evidence role slot 'customer#first'/u,
    );
  });

  it('never lets a prerequisite binding replace the fork parent', () => {
    const document = breachModel();
    checkoutOf(document).composition!.prerequisiteBindings = [
      { targetRef: customer.id, providerStoryId: channel.id },
    ];
    expect(strictValidateDomainModel(document).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.composition',
        path: 'stories[4].composition.prerequisiteBindings[0].targetRef',
      }),
    );
  });

  it('rechecks a branch clock after applying a composition shift even without basedOn', () => {
    const document = breachModel();
    document.stories.push({
      ...customer,
      id: 'remedy',
      prerequisites: [{ storyId: 'late', alias: 'debt' }],
      scenes: scenes(step('resolve', 1, pay.id)),
    });
    const composition = checkoutOf(document).composition!;
    composition.rootStoryRef = 'remedy';
    composition.prerequisiteBindings = [
      { targetRef: 'debt', instanceOverrides: { timeShift: '-PT1H' } },
    ];
    expect(() => resolveCompositionLineage(document, assembly.id)).toThrow(
      /forkedFrom.asOf/u,
    );
  });

  it('rejects a replacement that introduces an uncited cross-contract breach', () => {
    const document = breachModel();
    document.stories.push({
      ...provider,
      id: 'recovery',
      inputs: {},
      prerequisites: [{ storyId: channel.id }],
      scenes: scenes(step('recovery', 1, receipt.id)),
    });
    const composition = checkoutOf(document).composition!;
    composition.rootStoryRef = 'recovery';
    composition.prerequisiteBindings = [
      { targetRef: channel.id, providerStoryId: 'late' },
    ];
    expect(strictValidateDomainModel(document).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.composition',
        path: 'stories[4].composition.prerequisiteBindings[0]',
        message: expect.stringContaining('cross-context remedy'),
      }),
    );
  });

  it('requires evidence only from the chosen branch and within the executed remedy prefix', () => {
    const document = breachModel();
    const recovery: Story = {
      ...provider,
      id: 'recovery',
      inputs: {},
      prerequisites: [{ storyId: 'late' }],
      scenes: scenes(step('start', 1, receipt.id)),
    };
    document.stories.push(recovery);
    const composition = checkoutOf(document).composition!;
    composition.rootStoryRef = recovery.id;
    composition.roleBindings = [];
    expect(() => resolveComposition(document, assembly.id)).toThrow(
      /cross-context remedy/u,
    );
    composition.prerequisiteBindings = [
      { targetRef: 'late', providerStoryId: channel.id },
    ];
    expect(
      resolveComposition(document, assembly.id).steps.map(({ ref }) => ref),
    ).toEqual(['late#quote', 'recovery#start']);
    recovery.scenes[0]!.steps.push(step('cite', 2, receipt.id, ['late#claim']));
    document.stories.push({
      ...recovery,
      id: 'truncated',
      prerequisites: [{ storyId: recovery.id, stepId: 'start' }],
      scenes: scenes(step('finish', 1, receipt.id)),
    });
    expect(resolveStory(document, recovery.id).steps.at(-1)?.basedOn).toEqual([
      'late#claim',
    ]);
    expect(() => resolveStory(document, 'truncated')).toThrow(
      /cross-context remedy/u,
    );
  });

  it('requires slots on parallel prerequisites even when the fork path has no later slots', () => {
    const document = breachModel();
    document.stories.push({
      ...customer,
      id: 'parallel',
      scenes: scenes(...evidenceScene(customer).steps.slice(0, 2)),
    });
    document.stories.find(({ id }) => id === 'late')!.prerequisites = [
      { storyId: 'parallel' },
    ];
    expect(() => resolveCompositionLineage(document, assembly.id)).toThrow(
      /unbound evidence role slot 'parallel#first'/u,
    );
    checkoutOf(document).composition!.roleBindings!.push({
      ...assembly.roleBindings[0]!,
      slotStepRef: 'parallel#first',
    });
    expect(strictValidateDomainModel(document).issues).toEqual([]);
  });

  it('prevents a composition cutoff override from reintroducing normal completion', () => {
    const document = breachModel();
    document.stories.push({
      ...customer,
      id: 'remedy',
      prerequisites: [
        { storyId: 'late' },
        { storyId: customer.id, stepId: 'anchor' },
      ],
      scenes: scenes(step('resolve', 1, pay.id)),
    });
    const composition = checkoutOf(document).composition!;
    composition.rootStoryRef = 'remedy';
    expect(resolveCompositionLineage(document, assembly.id).exception).toBe(
      true,
    );
    composition.prerequisiteBindings = [
      { targetRef: customer.id, stepId: 'second' },
    ];
    expect(() => resolveCompositionLineage(document, assembly.id)).toThrow(
      /past its fork cutoff/u,
    );
  });
});
