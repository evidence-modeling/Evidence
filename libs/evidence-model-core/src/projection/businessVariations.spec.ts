import {
  type DomainModelDocument,
  type EntityAST,
  type RoleEntityAST,
  type RuleAST,
  type Story,
  type StoryStepAST,
} from '@evidence/schema';
import { expect, it } from 'vitest';
import {
  modelFixture,
  stepFixture,
} from '../../tests/support/storyProjectionFixtures.js';
import { classifyBusinessVariations, createStoryIndex } from '../index.js';
import { issueScene } from '../testing/modelFixture.js';

const {
  entityId: requestId,
  actorRef: actor,
  contextRef: context,
} = stepFixture();
const baselineReceipt = 'b692420c-dc83-5da9-9eb9-15b02297a42f';
const comparisonReceipt = 'd72929ef-c87f-5a25-87cc-a9f778052249';

function entry(overrides: Partial<StoryStepAST> = {}): StoryStepAST {
  return {
    id: 'request',
    sequence: 1,
    workObjectRef: requestId,
    actorRef: actor,
    activity: '提交',
    basedOn: [],
    values: {},
    ...overrides,
  };
}

function example(
  id: string,
  steps: StoryStepAST[],
  prerequisites?: Story['prerequisites'],
): Story {
  return {
    type: 'story',
    id,
    title: '采购结算',
    inputs: {},
    kind: 'primary',
    scenes: [
      {
        id: 'main',
        title: '采购结算',
        steps: steps.map(({ workObjectRef, ...step }) => ({
          ...step,
          kind: 'operation',
          operation: { action: 'create' },
          objectRef: workObjectRef,
        })),
      },
    ],
    prerequisites,
  };
}

function examples(
  model: DomainModelDocument,
  baseline: StoryStepAST[],
  comparison: StoryStepAST[],
  overrides: Partial<Story> = {},
  providers: Story[] = [],
) {
  model.stories = [
    example('baseline', baseline),
    { ...example('comparison', comparison), ...overrides },
    ...providers,
  ];
  const index = createStoryIndex(model);
  return classifyBusinessVariations({
    baseline: index.flows.find(({ flowId }) => flowId === 'baseline')!,
    comparison: index.flows.find(({ flowId }) => flowId === 'comparison')!,
    index,
  });
}

function receipt(
  id: string,
  contextRef = context!,
  responsibleRoleRef = actor,
): EntityAST {
  return {
    type: 'entity',
    category: 'evidence',
    kind: 'fulfillment_confirmation',
    id,
    contextRef,
    responsibleRoleRef,
    key: `confirmation.${id.slice(0, 8)}`,
    name: 'Receipt',
    label: '付款回执',
  };
}

function role(
  id: string,
  kind: RoleEntityAST['kind'],
  contextRef = context!,
): RoleEntityAST {
  return {
    type: 'entity',
    category: 'role',
    id,
    kind,
    contextRef,
    key: `role.${id.slice(0, 8)}`,
    name: 'Role',
    label: '协作角色',
  };
}

it('keeps sample amount, clock, and party cast changes local while preserving simulation provenance', () => {
  const model = modelFixture();
  const baseline = [
    entry({ values: { amount: 300 }, asOf: '2026-09-01T10:00:00Z' }),
  ];
  const comparison = [
    entry({
      values: { amount: 500 },
      asOf: '2026-10-01T10:00:00Z',
      provenance: 'simulation',
    }),
  ];
  const findings = examples(model, baseline, comparison);

  expect(findings).toEqual([
    expect.objectContaining({
      kind: 'data',
      signal: 'sample_clock_changed',
      basis: 'simulated',
      recommendation: 'retain',
      comparison: expect.objectContaining({ attribute: 'asOf' }),
    }),
    expect.objectContaining({
      kind: 'data',
      signal: 'sample_value_changed',
      basis: 'simulated',
      recommendation: 'retain',
      baseline: expect.objectContaining({
        storyId: 'baseline',
        stepRef: 'baseline#request',
        entityId: requestId,
        attribute: 'amount',
      }),
      comparison: expect.objectContaining({
        storyId: 'comparison',
        stepRef: 'comparison#request',
        entityId: requestId,
        attribute: 'amount',
      }),
    }),
  ]);
  expect(examples(model, baseline, comparison)).toEqual(findings);

  // Actor names and sample values do not create a different obligation. The
  // existing formal role is the reuse target even when the story titles match.
  model.stories[0]!.cast = [{ name: '东部供应商', roleRef: actor }];
  model.stories[1]!.cast = [{ name: '西部供应商', roleRef: actor }];
  const index = createStoryIndex(model);
  const a = index.flows.find(({ flowId }) => flowId === 'baseline')!;
  const b = index.flows.find(({ flowId }) => flowId === 'comparison')!;
  const classify = () =>
    classifyBusinessVariations({ baseline: a, comparison: b, index });
  expect(classify()[0]).toMatchObject({
    kind: 'role',
    roleKind: 'party',
    basis: 'simulated',
    recommendation: 'retain',
  });
  delete issueScene(model.stories[1]!).steps[0]!.provenance;
  const unmarked = createStoryIndex(model);
  expect(
    classifyBusinessVariations({
      baseline: unmarked.flows.find(({ flowId }) => flowId === 'baseline')!,
      comparison: unmarked.flows.find(({ flowId }) => flowId === 'comparison')!,
      index: unmarked,
    })[0],
  ).toMatchObject({
    kind: 'role',
    roleKind: 'party',
    basis: 'observed',
    recommendation: 'reuse',
    comparison: { roleId: actor },
  });
});

it('does not treat assumed options or disputed evidence as business alternatives', () => {
  const model = modelFixture();
  const target = { storyId: 'comparison', stepId: 'request' };
  model.assumptions = [
    {
      type: 'assumption',
      id: 'assumption.payment-timing',
      category: 'variation_point',
      status: 'ai_assumed',
      impact: 'high',
      summary: 'Use monthly settlement',
      rationale: 'Current copy has no stated term',
      currentChoice: 'monthly',
      alternatives: [
        {
          id: 'on-receipt',
          label: 'on receipt',
          businessEffect: 'Payment due on receipt',
        },
      ],
      targetRefs: [target],
    },
  ];
  model.disputes = [
    {
      type: 'dispute_playback',
      id: 'dispute.amount',
      title: 'Disputed amount',
      challengerRole: 'Buyer',
      claim: 'The recorded amount is not supported',
      fieldTarget: { targetStepRef: target, fieldName: 'amount' },
      evidenceChain: [
        {
          stepRef: target,
          evidenceLabel: 'Request',
          proofField: 'amount',
          proofValue: 500,
          explanation: 'Shows the requested amount',
        },
      ],
      verdict: 'Not yet decided',
      status: 'pending_review',
    },
  ];
  expect(
    examples(
      model,
      [entry({ values: { amount: 300 } })],
      [entry({ values: { amount: 500 } })],
      { assumptionRefs: ['assumption.payment-timing'] },
    ),
  ).toEqual([
    expect.objectContaining({
      kind: 'data',
      basis: 'observed',
      recommendation: 'retain',
      comparison: expect.objectContaining({ attribute: 'amount' }),
    }),
  ]);
});

it('does not match ambiguous repeated occurrences or equivalently titled unrelated receipts', () => {
  const model = modelFixture();
  model.entities.push(receipt(comparisonReceipt));
  expect(
    examples(
      model,
      [
        entry({ values: { amount: 100 } }),
        entry({ id: 'repeat', sequence: 2 }),
      ],
      [
        entry({ values: { amount: 500 } }),
        entry({
          id: 'unrelated',
          sequence: 2,
          workObjectRef: comparisonReceipt,
        }),
      ],
    ),
  ).toEqual([]);
});

function decision(
  id: string,
  subjectRef: string,
  requestRef = requestId,
): RuleAST {
  return {
    type: 'rule',
    kind: 'completion',
    id,
    contextRef: context!,
    label: '结算',
    description: '确认结算',
    bindings: {},
    resultType: 'bool',
    expression: 'true',
    trigger: { event: 'on_emit', subjectRef, requestRef },
  };
}

it('separates explicit modeled guards and completion decisions without promoting simulated receipts', () => {
  const model = modelFixture();
  model.entities.push(receipt(baselineReceipt), receipt(comparisonReceipt));
  model.relationships = [baselineReceipt, comparisonReceipt].map(
    (sourceRef, i) => ({
      type: 'relationship',
      kind: 'references',
      id: `reference.receipt-${i}`,
      label: '确认',
      sourceRef,
      targetRef: requestId,
    }),
  );
  const eligibility: RuleAST = {
    type: 'rule',
    kind: 'eligibility',
    id: 'rule.comparison-eligibility',
    contextRef: context!,
    label: '结算资格',
    description: '仅适用符合资格的结算',
    bindings: {},
    resultType: 'bool',
    expression: 'true',
    trigger: { event: 'before_emit', subjectRef: comparisonReceipt },
  };
  const currencyGuards = [baselineReceipt, comparisonReceipt].map(
    (subjectRef, index): RuleAST => ({
      type: 'rule',
      kind: 'invariant',
      id: `rule.currency-${index}`,
      contextRef: context!,
      label: '币种',
      description: '按人民币结算',
      bindings: { receipt: { ref: subjectRef } },
      resultType: 'bool',
      expression: 'receipt.currency == "CNY"',
      trigger: { event: 'on_emit', subjectRef },
    }),
  );
  model.rules = [
    decision('rule.baseline-completion', baselineReceipt),
    decision('rule.comparison-completion', comparisonReceipt),
    ...currencyGuards,
    eligibility,
  ];
  const steps = (workObjectRef: string) => [
    entry(),
    entry({ id: 'confirm', sequence: 2, workObjectRef, basedOn: ['request'] }),
  ];
  const known = [
    expect.objectContaining({
      kind: 'condition',
      basis: 'explicit',
      recommendation: 'retain',
      comparison: expect.objectContaining({
        ruleId: 'rule.comparison-eligibility',
      }),
    }),
    expect.objectContaining({
      kind: 'obligation',
      basis: 'explicit',
      recommendation: 'retain',
      baseline: expect.objectContaining({
        ruleId: 'rule.baseline-completion',
        requestId,
      }),
      comparison: expect.objectContaining({
        ruleId: 'rule.comparison-completion',
      }),
    }),
  ];
  expect(
    examples(model, steps(baselineReceipt), steps(comparisonReceipt), {
      provenance: 'simulation',
    }),
  ).toEqual(known);
  expect(
    examples(model, steps(baselineReceipt), steps(comparisonReceipt)),
  ).toEqual([
    ...known,
    expect.objectContaining({
      kind: 'role',
      roleKind: 'evidence',
      recommendation: 'potential_abstraction',
    }),
  ]);

  // Plain EML confirmations can still have distinct guards without completion
  // decisions. Equivalent currency invariants must stay out of the result.
  model.rules = [...currencyGuards, eligibility];
  expect(
    examples(model, steps(baselineReceipt), steps(comparisonReceipt)),
  ).toEqual([known[0]]);
});

it('targets each decision of a downstream shared confirmation and rejects an ambiguous request instance', () => {
  const model = modelFixture();
  const arrival = '9180850e-96e1-50ac-86d3-565f65884f0c';
  const additionalRequest = '20c21867-5486-51dd-bafd-74d3b960a0f0';
  const request = model.entities.find(({ id }) => id === requestId)!;
  model.entities.push(
    { ...request, id: additionalRequest, key: 'request.verify-delivery' },
    receipt(arrival),
    receipt(baselineReceipt),
    receipt(comparisonReceipt),
  );
  model.relationships = (
    [
      [arrival, requestId],
      [arrival, additionalRequest],
      [baselineReceipt, arrival],
      [comparisonReceipt, arrival],
    ] as const
  ).map(([sourceRef, targetRef], i) => ({
    type: 'relationship',
    kind: 'references',
    id: `reference.downstream-${i}`,
    label: '结算依据',
    sourceRef,
    targetRef,
  }));
  model.rules = [
    decision('rule.baseline-payment', baselineReceipt),
    decision('rule.comparison-payment', comparisonReceipt),
    decision('rule.baseline-delivery', baselineReceipt, additionalRequest),
    decision('rule.comparison-delivery', comparisonReceipt, additionalRequest),
  ];
  const shared = example('shared', [
    entry(),
    entry({ id: 'delivery', sequence: 2, workObjectRef: additionalRequest }),
  ]);
  shared.title = '共同申请';
  const path = (final: string, repeat = false): StoryStepAST[] => [
    ...(repeat ? [entry({ id: 'second-payment', sequence: 3 })] : []),
    entry({
      id: 'arrival',
      sequence: 4,
      workObjectRef: arrival,
      basedOn: ['shared#request', 'shared#delivery'],
    }),
    entry({
      id: 'confirm',
      sequence: 5,
      workObjectRef: final,
      basedOn: repeat ? ['arrival', 'second-payment'] : ['arrival'],
    }),
  ];
  const prerequisites = [{ storyId: shared.id }];
  const baseline = example('baseline', path(baselineReceipt), prerequisites);
  baseline.title = '基准结算';
  const classify = (repeat: boolean) => {
    const comparison = example(
      'comparison',
      path(comparisonReceipt, repeat),
      prerequisites,
    );
    comparison.title = '另例结算';
    model.stories = [shared, baseline, comparison];
    const index = createStoryIndex(model);
    return classifyBusinessVariations({
      baseline: index.flows.find(({ flowId }) => flowId === 'baseline')!,
      comparison: index.flows.find(({ flowId }) => flowId === 'comparison')!,
      index,
    }).filter(({ kind }) => kind === 'obligation');
  };
  const delivery = expect.objectContaining({
    baseline: expect.objectContaining({
      requestId: additionalRequest,
      ruleId: 'rule.baseline-delivery',
    }),
    comparison: expect.objectContaining({
      requestId: additionalRequest,
      ruleId: 'rule.comparison-delivery',
    }),
  });
  expect(classify(false)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        baseline: expect.objectContaining({
          requestId,
          ruleId: 'rule.baseline-payment',
        }),
        comparison: expect.objectContaining({
          requestId,
          ruleId: 'rule.comparison-payment',
        }),
      }),
      delivery,
    ]),
  );
  expect(classify(true)).toEqual([delivery]);
});

it('reuses explicit capability, context, and evidence roles without treating simulated providers as verified alternatives', () => {
  const model = modelFixture();
  const firstContext = '96d74bd3-c6d9-598f-a0e5-d8f2535f000d';
  const secondContext = '4c69a67e-f438-5423-8e81-8dc2ac9317ea';
  const firstContract = '64eb56a0-2fb3-5c47-99d1-5be597a56658';
  const secondContract = 'e13f9591-d8ab-5827-a979-c77762414430';
  const socket = 'eae8e842-2e6e-5eef-a84c-53634974698c';
  const boundary = '10e19a92-2ab8-54e0-8c86-ca4f736ab86c';
  const domain = '9ea47148-82a1-5205-b259-4d7a5517e83e';
  const callback = 'b9b4d394-954a-5540-a517-8d2cb512820a';
  const identity = {
    type: 'entity',
    name: 'Settlement',
    label: '结算',
  } as const;
  const output = {
    name: 'amount',
    label: '金额',
    meaning: '结算金额',
    valueType: 'int',
    required: true,
  } as const;
  model.entities.push(
    {
      ...identity,
      id: firstContext,
      key: 'context.first',
      category: 'context',
      kind: 'contract',
      rootRefs: [firstContract],
    },
    {
      ...identity,
      id: secondContext,
      key: 'context.second',
      category: 'context',
      kind: 'contract',
      rootRefs: [secondContract],
    },
    {
      ...identity,
      id: firstContract,
      key: 'contract.first',
      category: 'evidence',
      kind: 'contract',
      contextRef: firstContext,
    },
    {
      ...identity,
      id: secondContract,
      key: 'contract.second',
      category: 'evidence',
      kind: 'contract',
      contextRef: secondContext,
    },
    role(socket, 'evidence'),
    role(boundary, 'context'),
    role(callback, 'third_party', firstContext),
    {
      ...role(domain, 'domain', firstContext),
      capabilities: [
        {
          name: 'calculate',
          label: '计价',
          description: '按标准计价',
          inputs: [],
          outputs: [output],
          errors: [],
        },
      ],
    },
    ...[baselineReceipt, comparisonReceipt].map(
      (id): EntityAST => ({
        ...identity,
        id,
        key: `confirmation.${id.slice(0, 8)}`,
        category: 'evidence',
        kind: 'fulfillment_confirmation',
        contextRef: firstContext,
        callbackRoleRefs: [callback],
        attributes: [
          {
            ...output,
            source: {
              kind: 'capability-output',
              roleRef: domain,
              operation: 'calculate',
              output: 'amount',
            },
          },
        ],
      }),
    ),
  );
  model.relationships = [
    [baselineReceipt, socket],
    [comparisonReceipt, socket],
    [firstContext, boundary],
    [secondContext, boundary],
  ].map(([sourceRef, targetRef], i) => ({
    type: 'relationship',
    kind: 'plays_role',
    id: `binding.role-${i}`,
    sourceRef: sourceRef!,
    targetRef: targetRef!,
    label: '角色绑定',
  }));
  const findings = examples(
    model,
    [
      entry({ id: 'agreement', workObjectRef: firstContract }),
      entry({ id: 'receipt', sequence: 2, workObjectRef: baselineReceipt }),
    ],
    [entry({ id: 'receipt', workObjectRef: comparisonReceipt })],
    { provenance: 'simulation', prerequisites: [{ storyId: 'agreement' }] },
    [
      example('agreement', [
        entry({ id: 'agreement', workObjectRef: secondContract }),
      ]),
    ],
  );
  expect(findings).toHaveLength(4);
  expect(findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'role',
        roleKind: 'context',
        basis: 'structural',
        recommendation: 'reuse',
        comparison: expect.objectContaining({
          roleId: boundary,
          providerEntityId: secondContext,
        }),
      }),
      expect.objectContaining({
        kind: 'role',
        roleKind: 'domain',
        basis: 'structural',
        recommendation: 'reuse',
        comparison: expect.objectContaining({
          roleId: domain,
          operation: 'calculate',
          output: 'amount',
        }),
      }),
      expect.objectContaining({
        kind: 'role',
        roleKind: 'third_party',
        basis: 'structural',
        recommendation: 'reuse',
        comparison: expect.objectContaining({ roleId: callback }),
      }),
      expect.objectContaining({
        kind: 'role',
        roleKind: 'evidence',
        basis: 'structural',
        recommendation: 'reuse',
        comparison: expect.objectContaining({
          roleId: socket,
          providerEntityId: comparisonReceipt,
        }),
      }),
    ]),
  );
});

it.each([false, true])(
  'preserves a modeled external contract handoff with a consumer decision: %s',
  (consumerDecision) => {
    const model = modelFixture();
    const externalContext = 'e3b56fe4-d8bd-5edf-a3be-92c4fcdc21ab';
    const contractId = '6bffdc06-d962-5df5-860b-90a2b8ceafdb';
    const externalRequest = 'bab1c245-40e4-5d22-8c5f-f294a938aaba';
    const internalRequest = '99d8b3a7-0f61-5329-a866-402790250e60';
    const recipient = 'a1f37968-2a02-50df-8af8-d1680fb93550';
    const obligor = 'd35bc21a-b5cf-54d5-833e-f03208fa8733';
    const socket = 'aec03d67-dbd2-5bd5-871c-4e27d789088e';
    const identity = {
      type: 'entity',
      name: 'Transport',
      label: '运输',
    } as const;
    model.entities.push(
      {
        ...identity,
        id: externalContext,
        key: 'context.transport',
        category: 'context',
        kind: 'contract',
        rootRefs: [contractId],
      },
      {
        ...identity,
        id: contractId,
        key: 'contract.transport',
        category: 'evidence',
        kind: 'contract',
        contextRef: externalContext,
        roleRefs: [recipient, obligor],
      },
      {
        ...identity,
        id: externalRequest,
        key: 'request.transport',
        category: 'evidence',
        kind: 'fulfillment_request',
        contextRef: externalContext,
        responsibleRoleRef: recipient,
      },
      role(recipient, 'party', externalContext),
      role(obligor, 'party', externalContext),
      role(socket, 'evidence'),
      receipt(comparisonReceipt, externalContext, obligor),
    );
    const connection = { type: 'relationship', label: '运输交接' } as const;
    model.relationships = [
      {
        ...connection,
        kind: 'references',
        id: 'reference.transport-request',
        sourceRef: comparisonReceipt,
        targetRef: externalRequest,
      },
      {
        ...connection,
        kind: 'references',
        id: 'reference.transport-socket',
        sourceRef: requestId,
        targetRef: socket,
      },
      {
        ...connection,
        kind: 'plays_role',
        id: 'binding.transport-proof',
        sourceRef: comparisonReceipt,
        targetRef: socket,
      },
    ];
    if (consumerDecision) {
      model.entities.push({
        ...identity,
        id: internalRequest,
        key: 'request.wait-for-transport',
        category: 'evidence',
        kind: 'fulfillment_request',
        contextRef: context!,
        responsibleRoleRef: actor,
      });
      model.relationships.push({
        ...connection,
        id: 'reference.wait-for-transport',
        kind: 'references',
        sourceRef: internalRequest,
        targetRef: socket,
      });
      model.rules.push(
        decision(
          'rule.transport-qualifies-as-receipt',
          comparisonReceipt,
          internalRequest,
        ),
      );
    }
    const transport = example('transport', [
      entry({
        id: 'transport',
        actorRef: recipient,
        workObjectRef: externalRequest,
      }),
    ]);
    const waiting = example('waiting', [
      entry({ id: 'waiting', workObjectRef: internalRequest }),
    ]);
    const delivery = example(
      'delivery',
      [
        entry({
          id: 'delivered',
          actorRef: obligor,
          workObjectRef: comparisonReceipt,
          basedOn: consumerDecision
            ? ['transport#transport', 'waiting#waiting']
            : ['transport#transport'],
        }),
      ],
      consumerDecision
        ? [{ storyId: 'transport' }, { storyId: 'waiting' }]
        : [{ storyId: 'transport' }],
    );
    const providers = consumerDecision
      ? [transport, waiting, delivery]
      : [transport, delivery];
    const compare = (basedOn: string[]) =>
      examples(
        model,
        [entry()],
        [entry({ basedOn })],
        { prerequisites: [{ storyId: 'delivery' }] },
        providers,
      );
    const findings = compare(['delivery#delivered']);
    expect(findings).toContainEqual(
      expect.objectContaining({
        kind: 'contract',
        basis: 'structural',
        recommendation: 'separate_contract',
        comparison: expect.objectContaining({
          entityId: externalRequest,
          contractId,
          contextId: externalContext,
          roleId: socket,
          relationshipId: 'binding.transport-proof',
          providerEntityId: comparisonReceipt,
        }),
      }),
    );
    expect(findings).toContainEqual(
      expect.objectContaining({
        kind: 'obligation',
        recommendation: 'retain',
        comparison: expect.objectContaining({ requestId: externalRequest }),
      }),
    );

    // Being in a different contract context in the selected journey is not by
    // itself a modeled handoff to the shared work object.
    expect(compare([])).toEqual([]);
  },
);
