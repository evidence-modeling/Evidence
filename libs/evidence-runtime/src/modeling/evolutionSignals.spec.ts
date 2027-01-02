import {
  evidenceScene,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import {
  isFulfillmentConfirmation,
  type RoleEntityAST,
  type RuleAST,
} from '@evidence/schema';
import { expect, it } from 'vitest';
import { resolveEvolutionContext } from './evolution.js';

const alternativeId = '697da441-16ed-5b13-87ce-6882f77c9426';
const externalContextId = 'd837a50f-1db2-5029-ae18-9a8b239bd698';
const domainId = 'f7f17a3e-01ef-5ae5-8ffc-165a796fa8dc';
const thirdPartyId = '0b24921a-8cb5-5a4d-b614-5bbf0d11563b';
const evidenceRoleId = '59e938f7-df23-5b99-a473-e835d7f34997';
const contextRoleId = '6f44da65-1ea8-553c-9858-fa558d76594f';
const unusedRoleId = '69d31bd9-bb55-5e8e-81d1-e28c77cf47a3';
const comparisonTarget = {
  kind: 'comparison',
  comparisonFlowId: 'second',
} as const;

it('grounds all five role kinds in selected work without turning a simulated receipt into an obligation', () => {
  const model = createRehearsablePaymentModel();
  const [base] = model.stories;
  const [signed, request, confirm] = evidenceScene(base!).steps;
  const contextRef = base!.contextRef!;
  const receipt = model.entities.find(({ id }) => id === confirm!.objectRef);
  if (!isFulfillmentConfirmation(receipt))
    throw Error('Expected the payment receipt');
  const role = (
    id: string,
    kind: RoleEntityAST['kind'],
    owner = contextRef,
  ): RoleEntityAST => ({
    type: 'entity',
    id,
    kind,
    category: 'role',
    contextRef: owner,
    key: `role.comparison-${id.slice(0, 8)}`,
    name: 'Settlement',
    label: '结算',
  });
  const field = {
    name: 'fee',
    label: '手续费',
    meaning: '结算手续费',
    valueType: 'int',
    required: true,
  } as const;
  model.entities.push(
    {
      type: 'entity',
      category: 'context',
      kind: 'contract',
      id: externalContextId,
      key: 'context.external',
      name: 'External',
      label: '另一合同',
    },
    {
      ...role(domainId, 'domain'),
      capabilities: [
        {
          name: 'calculate',
          label: '计价',
          description: '按规则计价',
          inputs: [],
          outputs: [field],
          errors: [],
        },
      ],
    },
    role(thirdPartyId, 'third_party'),
    role(evidenceRoleId, 'evidence', externalContextId),
    role(contextRoleId, 'context', externalContextId),
    role(unusedRoleId, 'third_party'),
    {
      ...receipt,
      id: alternativeId,
      key: 'confirmation.second',
      callbackRoleRefs: [thirdPartyId],
      attributes: [
        ...receipt.attributes!,
        {
          ...field,
          source: {
            kind: 'capability-output',
            roleRef: domainId,
            operation: 'calculate',
            output: 'fee',
          },
        },
      ],
    },
  );
  model.relationships.push(
    {
      type: 'relationship',
      kind: 'references',
      id: 'relation.second-request',
      label: '确认请求',
      sourceRef: alternativeId,
      targetRef: request!.objectRef,
    },
    {
      type: 'relationship',
      kind: 'references',
      id: 'relation.second-pricing',
      label: '计价',
      sourceRef: alternativeId,
      targetRef: domainId,
    },
    {
      type: 'relationship',
      kind: 'plays_role',
      id: 'relation.provides-receipt',
      label: '提供凭证',
      sourceRef: alternativeId,
      targetRef: evidenceRoleId,
    },
    {
      type: 'relationship',
      kind: 'plays_role',
      id: 'relation.provides-context',
      label: '提供合同',
      sourceRef: contextRef,
      targetRef: contextRoleId,
    },
  );
  const completion = {
    type: 'rule',
    kind: 'completion',
    id: 'rule.second-completed',
    contextRef,
    label: '完成结算',
    description: '通过回执确认',
    expression: 'true',
    resultType: 'bool',
    bindings: {},
    trigger: {
      event: 'on_write',
      requestRef: request!.objectRef,
      subjectRef: alternativeId,
    },
  } satisfies RuleAST;
  model.rules.push(
    completion,
    {
      ...completion,
      kind: 'precondition',
      id: 'rule.second-eligible',
      trigger: { event: 'before_write', subjectRef: alternativeId },
    },
    {
      ...completion,
      kind: 'precondition',
      id: 'rule.off-route',
      trigger: {
        event: 'before_write',
        subjectRef: model.entities.find(
          ({ key }) => key === 'evidence.bank-slip',
        )!.id,
      },
      bindings: { request: { ref: request!.objectRef } },
    },
  );
  for (let i = 0; i < 12; i++) {
    const id = `b03f2566-66f7-531a-9e98-${String(i).padStart(12, '0')}`;
    model.entities.push({
      ...role(id, 'third_party'),
      key: `role.unchanged-${i}`,
    });
    model.relationships.push({
      type: 'relationship',
      kind: 'references',
      id: `relation.unchanged-${i}`,
      label: '常用结算',
      sourceRef: signed!.objectRef,
      targetRef: id,
    });
  }
  model.stories.push({
    ...base!,
    id: 'second',
    title: '另一笔付款',
    provenance: 'simulation',
    scenes: [
      {
        ...evidenceScene(base!),
        steps: [
          signed!,
          {
            ...request!,
            actorRef: request!.targetActorRef!,
            targetActorRef: request!.actorRef,
            asOf: '2026-01-01T00:01:00Z',
            values: { ...request!.values, requested_minor_units: 400 },
          },
          { ...confirm!, objectRef: alternativeId },
        ],
      },
    ],
  });

  const review = resolveEvolutionContext(model, base!.id, comparisonTarget);
  const signals = review.dimensions.comparison!;
  const roles = signals.implementationRole;
  const occurrence = {
    stepRef: 'second#confirm',
    entityId: alternativeId,
    provenance: 'simulation',
  };
  expect(roles).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'party',
        usage: 'responsible',
        ref: expect.objectContaining(occurrence),
        fulfillment: {
          request: expect.objectContaining({
            stepRef: 'second#request',
            entityId: request!.objectRef,
          }),
          completionRuleId: completion.id,
        },
      }),
      expect.objectContaining({
        id: domainId,
        kind: 'domain',
        usage: 'output',
        ref: expect.objectContaining({
          ...occurrence,
          operation: 'calculate',
          output: 'fee',
        }),
      }),
      expect.objectContaining({
        id: thirdPartyId,
        kind: 'third_party',
        usage: 'callback',
        ref: expect.objectContaining(occurrence),
      }),
      expect.objectContaining({
        id: evidenceRoleId,
        kind: 'evidence',
        usage: 'provider',
        ref: expect.objectContaining({
          ...occurrence,
          relationshipId: 'relation.provides-receipt',
        }),
      }),
      expect.objectContaining({
        id: contextRoleId,
        kind: 'context',
        usage: 'provider',
        ref: expect.objectContaining({
          stepRef: 'second#sign',
          relationshipId: 'relation.provides-context',
          providerEntityId: contextRef,
        }),
      }),
    ]),
  );
  expect(roles.map(({ id }) => id)).not.toContain(unusedRoleId);
  expect(roles.length).toBeLessThanOrEqual(8);
  expect(signals.contractContexts.map(({ id }) => id)).toEqual([contextRef]);
  expect(signals.thirdPartyContract).toEqual([]);
  expect(signals.conditionOrBranch.rules.map(({ id }) => id)).not.toContain(
    'rule.off-route',
  );
  expect(review.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        signal: 'party_actor_role_changed',
        basis: 'simulated',
      }),
      expect.objectContaining({
        signal: 'modeled_guard_differs',
        basis: 'explicit',
      }),
      expect.objectContaining({
        signal: 'modeled_completion_decisions_differ',
        basis: 'explicit',
      }),
      expect.objectContaining({
        signal: 'sample_value_changed',
        basis: 'simulated',
      }),
      expect.objectContaining({
        signal: 'sample_clock_changed',
        basis: 'simulated',
      }),
    ]),
  );
  expect(
    review.findings?.some(
      ({ recommendation }) =>
        recommendation === 'potential_abstraction' ||
        recommendation === 'separate_contract',
    ),
  ).toBe(false);
});

it('keeps the selected occurrence difference beyond the general cap without borrowing conflicting findings', () => {
  const model = createRehearsablePaymentModel();
  const [base] = model.stories;
  const [signed, request, confirm] = evidenceScene(base!).steps;
  const receipt = model.entities.find(({ id }) => id === confirm!.objectRef)!;
  const fields = Array.from({ length: 20 }, (_, i) => `noise_${i}`);
  receipt.attributes!.push(
    ...fields.map((name) => ({
      name,
      valueType: 'int' as const,
      label: name,
      meaning: name,
      required: false,
    })),
  );
  model.stories.push({
    ...base!,
    id: 'second',
    title: '更多货品',
    scenes: [
      {
        ...evidenceScene(base!),
        steps: [
          { ...signed!, values: { ...signed!.values, quantity: 3 } },
          request!,
          {
            ...confirm!,
            values: {
              ...confirm!.values,
              ...Object.fromEntries(fields.map((name) => [name, 1])),
            },
          },
        ],
      },
    ],
  });
  const focused = resolveEvolutionContext(
    model,
    base!.id,
    comparisonTarget,
    undefined,
    {
      baselineStepRef: 'payment#sign',
      comparisonStepRef: 'second#sign',
    },
  );
  expect(focused.findings).toHaveLength(16);
  expect(
    focused.findings?.some(
      ({ baseline }) => baseline?.stepRef === 'payment#sign',
    ),
  ).toBe(false);
  expect(focused.selectedFindings).toContainEqual(
    expect.objectContaining({
      signal: 'sample_value_changed',
      baseline: expect.objectContaining({
        stepRef: 'payment#sign',
        attribute: 'quantity',
      }),
      comparison: expect.objectContaining({
        stepRef: 'second#sign',
        attribute: 'quantity',
      }),
    }),
  );
  const conflicting = resolveEvolutionContext(
    model,
    base!.id,
    comparisonTarget,
    undefined,
    {
      baselineStepRef: 'payment#sign',
      comparisonStepRef: 'second#confirm',
    },
  );
  expect(conflicting.selectedFindings).toEqual([]);
  expect(conflicting.selectedSteps).toEqual({
    baselineStepRef: 'payment#sign',
    comparisonStepRef: 'second#confirm',
  });
});

it('binds a focused receiving confirmation even before a comparison exists', () => {
  const model = createRehearsablePaymentModel();
  const [base] = model.stories;
  const receiving = resolveEvolutionContext(
    model,
    base!.id,
    { kind: 'variation' },
    undefined,
    {
      baselineStepRef: 'payment#confirm',
    },
  );
  const request = resolveEvolutionContext(
    model,
    base!.id,
    { kind: 'variation' },
    undefined,
    {
      baselineStepRef: 'payment#request',
    },
  );
  expect(receiving.selectedSteps).toEqual({
    baselineStepRef: 'payment#confirm',
  });
  expect(request.selectedSteps).toEqual({ baselineStepRef: 'payment#request' });
});

it('compares the exact focused receipt even when both traces repeat the same work object', () => {
  const model = createRehearsablePaymentModel();
  const [base] = model.stories;
  const [sign, request, confirmation] = evidenceScene(base!).steps;
  const requestEnd = { ...request!, id: 'request-end', sequence: 4 };
  const confirmationEnd = {
    ...confirmation!,
    id: 'confirm-end',
    sequence: 5,
    basedOn: [requestEnd.id],
  };
  evidenceScene(base!).steps = [
    sign!,
    request!,
    confirmation!,
    requestEnd,
    confirmationEnd,
  ];
  model.stories.push({
    ...base!,
    id: 'second',
    title: '首款和尾款的另一例',
    scenes: [
      {
        ...evidenceScene(base!),
        steps: [
          sign!,
          request!,
          { ...confirmation!, values: { paid_minor_units: 175 } },
          requestEnd,
          {
            ...confirmationEnd,
            asOf: '2026-01-01T00:45:00Z',
            values: { paid_minor_units: 225 },
          },
        ],
      },
    ],
  });
  const unfocused = resolveEvolutionContext(model, base!.id, comparisonTarget);
  expect(unfocused.findings).toEqual([]);
  const oneSided = resolveEvolutionContext(
    model,
    base!.id,
    comparisonTarget,
    undefined,
    { baselineStepRef: 'payment#confirm-end' },
  );
  expect(oneSided.selectedFindings).toEqual([]);
  const focused = resolveEvolutionContext(
    model,
    base!.id,
    comparisonTarget,
    undefined,
    {
      baselineStepRef: 'payment#confirm-end',
      comparisonStepRef: 'second#confirm-end',
    },
  );
  expect(focused.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        signal: 'sample_clock_changed',
        comparison: expect.objectContaining({ stepRef: 'second#confirm-end' }),
      }),
      expect.objectContaining({
        signal: 'sample_value_changed',
        comparison: expect.objectContaining({
          stepRef: 'second#confirm-end',
          attribute: 'paid_minor_units',
        }),
      }),
    ]),
  );
  expect(
    focused.findings?.some(
      ({ comparison }) => comparison?.stepRef !== 'second#confirm-end',
    ),
  ).toBe(false);
  expect(focused.selectedFindings).toEqual(focused.findings);
  expect(focused.selectedFulfillment?.comparison).toEqual([
    expect.objectContaining({
      request: expect.objectContaining({ stepRef: 'second#request-end' }),
      receipt: expect.objectContaining({ stepRef: 'second#confirm-end' }),
      completionRuleId: 'rule.payment-completed',
    }),
  ]);
});

it('shows the selected request’s actual receipt and does not list completion paths before a receipt exists', () => {
  const model = createRehearsablePaymentModel();
  const [base] = model.stories;
  const [sign, request, receipt] = evidenceScene(base!).steps;
  model.stories.push({
    ...base!,
    id: 'second',
    title: '付款尚未确认',
    scenes: [{ ...evidenceScene(base!), steps: [sign!, request!] }],
  });
  const review = resolveEvolutionContext(
    model,
    base!.id,
    comparisonTarget,
    undefined,
    {
      baselineStepRef: 'payment#request',
      comparisonStepRef: 'second#request',
    },
  );
  expect(review.selectedFulfillment).toEqual({
    baseline: [
      {
        request: expect.objectContaining({ stepRef: 'payment#request' }),
        receipt: expect.objectContaining({
          stepRef: 'payment#confirm',
          entityId: receipt!.objectRef,
        }),
        completionRuleId: 'rule.payment-completed',
      },
    ],
    comparison: [],
  });
});
