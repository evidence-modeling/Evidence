import { describe, expect, it } from 'vitest';
import { fieldFor } from '@evidence/fulfillment';
import { createDomainGraph } from '@evidence/model-core';
import {
  createEmptyDomainModel,
  type DomainModelDocument,
} from '@evidence/schema';
import { createModelSession } from '../session/createModelSession.js';
import { resolveEntityInDraft } from './resolveRef.js';
import {
  FulfillmentChainSchema,
  GrowContractInputSchema,
  GrowDomainInputSchema,
  GrowFulfillmentInputSchema,
} from '@evidence/model-core/host-inputs';

const contract = {
  key: 'context.software',
  label: '订阅合同',
  roles: [
    { key: 'role.client', label: '采购方' },
    { key: 'role.vendor', label: '供应方' },
  ],
  contractEvidence: {
    key: 'evidence.agreement',
    label: '订阅合同',
    attributes: [
      {
        name: 'price',
        label: '年费',
        meaning: '由双方签约确认的年费。',
        valueType: 'money' as const,
        required: true,
        keyData: true,
      },
    ],
  },
  signedFromProposalRef: 'evidence.quote',
};
const preContract = {
  key: 'context.quote',
  label: '报价渠道',
  roles: [{ key: 'role.sales', label: '销售方' }],
  evidences: [
    {
      key: 'evidence.quote',
      label: '报价单',
      kind: 'proposal' as const,
      responsibleRoleRef: 'role.sales',
    },
  ],
};

function sign(includesSubject = false) {
  return createModelSession({ document: createEmptyDomainModel() }).dispatch({
    operator: 'grow_contract',
    input: {
      domainParticipants: [
        { key: 'party.vendor', label: '软件商', kind: 'party' },
      ],
      preContract,
      contracts: [
        includesSubject
          ? {
              ...contract,
              subjectMatter: {
                mode: 'create',
                key: 'thing.software',
                label: '标准软件',
              },
            }
          : contract,
      ],
    },
  }).document;
}

function expectServiceIds(document: DomainModelDocument, ...refs: string[]) {
  const graph = createDomainGraph(document);
  for (const ref of refs) {
    const { id, attributes } = resolveEntityInDraft(document, ref);
    expect(
      attributes?.filter(({ name }) => name === 'id'),
      ref,
    ).toHaveLength(1);
    const field = attributes![0]!;
    expect(field, ref).toMatchObject({
      name: 'id',
      valueType: 'id',
      required: true,
    });
    expect(field.source, ref).toBeUndefined();
    expect(field.keyData, ref).toBeUndefined();
    expect(fieldFor(field, graph, id).reason, ref).toBe('service-id');
  }
}

describe('model growth', () => {
  it.each(['embedded', 'referenced'] as const)(
    'applies the settlement clock separately from the chain (%s fulfillment pair)',
    (kind) => {
      const request = {
        key: 'request.bill',
        label: '核销申请',
        deadlineMeaning: '到期时间',
      };
      const confirmation = {
        key: 'receipt.credit',
        label: '合并核销',
        responsibleRoleRef: 'role.vendor',
      };
      const pair =
        kind === 'embedded'
          ? {
              request,
              result: { ...confirmation, kind: 'confirmation' as const },
            }
          : { requestRef: request.key, confirmationRef: confirmation.key };
      const completionRule = {
        id: 'rule.close',
        label: '到账',
        description: '收到结清凭据',
        expression:
          'confirmations.exists(c, c.confirmed_at >= request.started_at)',
      };
      const chain = {
        contractContextRef: contract.key,
        evidences: [],
        fulfillmentPairs: [{ ...pair, completionRule }],
        breachOutcomes: [],
      };
      expect(FulfillmentChainSchema.safeParse(chain).success).toBe(true);
      expect(
        FulfillmentChainSchema.safeParse({
          ...chain,
          fulfillmentPairs: [
            { ...pair, completionRule, settlementClock: 'confirmed_at' },
          ],
        }).success,
      ).toBe(false);

      const grow = (settlementClock: string, complete = true) =>
        createModelSession({ document: sign() }).dispatch({
          operator: 'grow_fulfillment',
          input: {
            contractContextRef: contract.key,
            evidences:
              kind === 'referenced'
                ? [
                    {
                      ...request,
                      kind: 'fulfillment_request',
                      responsibleRoleRef: 'role.client',
                    },
                    { ...confirmation, kind: 'fulfillment_confirmation' },
                  ]
                : [],
            fulfillmentPairs: [
              { ...pair, settlementClock, ...(complete && { completionRule }) },
            ],
          },
        });
      expect(() => grow('absent')).toThrow(/实收时间/);
      expect(() => grow('confirmed_at', false)).toThrow(/核销完成规则/);
      const { document } = grow('confirmed_at');
      expect(document.rules.map((r) => r.kind)).toEqual([
        'completion',
        'precondition',
        'derivation',
      ]);
      expect(document.rules.at(-1)?.target?.attribute).toBe('overdue_days');
    },
  );
  it('does not accept counterexamples during domain or fulfillment growth', () => {
    const guard = {
      type: 'rule',
      kind: 'precondition',
      id: 'rule.paid',
      label: '付款前置条件',
      description: '先付款再开通。',
      bindings: {},
      expression: 'true',
      resultType: 'bool',
    };
    const counterexamples = [
      {
        id: 'unpaid',
        title: '未付款',
        storyId: 'activation',
        atStepId: 'activate',
      },
    ];
    const fulfillment = {
      contractContextRef: 'context.software',
      rules: [
        {
          ...guard,
          trigger: { event: 'before_write', subjectRef: 'request.activation' },
        },
      ],
    };
    const domain = {
      context: { key: 'context.catalog', label: '目录' },
      participants: [{ key: 'thing.product', kind: 'thing', label: '产品' }],
      rules: [
        {
          ...guard,
          trigger: { event: 'before_write', subjectRef: 'thing.product' },
        },
      ],
    };
    for (const [schema, input] of [
      [GrowFulfillmentInputSchema, fulfillment],
      [GrowDomainInputSchema, domain],
    ] as const) {
      expect(schema.safeParse(input).success).toBe(true);
      expect(
        schema.safeParse({
          ...input,
          rules: [{ ...input.rules[0], counterexamples }],
        }).error?.issues,
      ).toMatchObject([
        {
          code: 'unrecognized_keys',
          keys: ['counterexamples'],
          path: ['rules', 0],
        },
      ]);
    }
  });

  it('describes embedded fulfillment drafts in result-first order', () => {
    const [, confirmation, proofRole] =
      GrowFulfillmentInputSchema.shape.fulfillmentPairs.removeDefault().element
        .options;
    for (const pair of [confirmation, proofRole])
      expect(Object.keys(pair.shape).slice(0, 2)).toEqual([
        'result',
        'request',
      ]);
    expect(
      confirmation.shape.request.shape.responsibleRoleRef.isOptional(),
    ).toBe(true);
    expect(proofRole.shape.request.shape.responsibleRoleRef.isOptional()).toBe(
      false,
    );
    const remedy =
      GrowFulfillmentInputSchema.shape.breachOutcomes.removeDefault().element
        .shape.outcome.options[0];
    expect(Object.keys(remedy.shape).slice(0, 3)).toEqual([
      'kind',
      'remedyConfirmation',
      'remedyRequest',
    ]);
  });
  it('rejects a remedy pair without a confirmation draft', () => {
    const result = GrowFulfillmentInputSchema.safeParse({
      contractContextRef: 'context.software',
      breachOutcomes: [
        {
          requestRef: 'request.activation',
          condition: '未按期开通',
          outcome: {
            kind: 'remedy_pair',
            remedyRequest: { label: '退款请求', deadlineMeaning: '次日退款' },
          },
        },
      ],
    });
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['breachOutcomes', 0, 'outcome', 'remedyConfirmation'],
      }),
    ]);
  });

  it('keeps a newly drafted pair one-to-one with a custom completion rule', () => {
    const { document } = createModelSession({ document: sign() }).dispatch({
      operator: 'grow_fulfillment',
      input: {
        contractContextRef: 'context.software',
        fulfillmentPairs: [
          {
            result: {
              kind: 'confirmation',
              key: 'confirmation.activation',
              label: '开通确认',
              responsibleRoleRef: 'role.vendor',
            },
            request: {
              key: 'request.activation',
              label: '开通请求',
              deadlineMeaning: '按合同期限',
            },
            completionRule: {
              id: 'rule.activation-completed',
              label: '开通完成',
              description: '在约定期限内出具开通确认。',
              expression:
                'confirmations.exists(c, c.confirmed_at <= request.expired_at)',
            },
          },
        ],
      },
    });
    const graph = createDomainGraph(document);
    const request = resolveEntityInDraft(document, 'request.activation');
    const confirmation = resolveEntityInDraft(
      document,
      'confirmation.activation',
    );
    expect(graph.fulfillmentConfirmations()).toContainEqual({
      entity: confirmation,
      incomingRequests: [request],
      topologyKind: 'exclusive_singleton',
    });
    expect(graph.fulfillmentDefinition(request.id)?.completionRules).toEqual([
      expect.objectContaining({ id: 'rule.activation-completed' }),
    ]);
  });

  it('builds a batched confirmation chain and decides completion at the final inspection', () => {
    const one = { min: 1, max: 1 } as const;
    const many = { min: 1, max: 'many' } as const;
    const { document } = createModelSession({ document: sign() }).dispatch({
      operator: 'grow_fulfillment',
      input: {
        contractContextRef: 'context.software',
        evidences: [
          {
            key: 'request.delivery',
            label: '交付请求',
            kind: 'fulfillment_request',
            responsibleRoleRef: 'role.client',
          },
          {
            key: 'confirmation.arrival',
            label: '分批到货签收单',
            kind: 'fulfillment_confirmation',
            responsibleRoleRef: 'role.vendor',
            tracesTo: [
              {
                targetRef: 'request.delivery',
                sourceCardinality: many,
                cardinality: one,
              },
            ],
          },
          {
            key: 'confirmation.final-pass',
            label: '终检合格单',
            kind: 'fulfillment_confirmation',
            responsibleRoleRef: 'role.vendor',
            tracesTo: [
              {
                targetRef: 'confirmation.arrival',
                sourceCardinality: { min: 0, max: 1 },
                cardinality: one,
              },
            ],
          },
          {
            key: 'confirmation.final-rejection',
            label: '终检不合格单',
            kind: 'fulfillment_confirmation',
            responsibleRoleRef: 'role.vendor',
            tracesTo: [
              {
                targetRef: 'confirmation.arrival',
                sourceCardinality: { min: 0, max: 1 },
                cardinality: one,
              },
            ],
          },
          {
            key: 'evidence.payment-log',
            label: '付款记录',
            kind: 'other_evidence',
            responsibleRoleRef: 'role.client',
            tracesTo: [{ targetRef: 'confirmation.paid' }],
          },
        ],
        fulfillmentPairs: [
          {
            result: {
              kind: 'confirmation',
              key: 'confirmation.paid',
              label: '收款确认',
              responsibleRoleRef: 'role.vendor',
            },
            request: {
              key: 'request.payment',
              label: '付款请求',
              deadlineMeaning: '按合同期限',
            },
          },
          {
            requestRef: 'request.delivery',
            confirmationRef: 'confirmation.final-pass',
            completionRule: {
              id: 'rule.delivery-completed',
              label: '终检通过后交付完成',
              description: '终检合格单在约定的交付期限内出具。',
              expression:
                'confirmations.exists(c, c.confirmed_at >= request.started_at && c.confirmed_at <= request.expired_at)',
            },
          },
        ],
        breachOutcomes: [
          {
            requestRef: 'request.delivery',
            breachRule: {
              id: 'rule.batch-rejected',
              label: '批次终检不合格',
              description: '以本批终检不合格单为依据请求补发。',
              trigger: {
                event: 'on_write',
                subjectRef: 'confirmation.final-rejection',
                requestRef: 'request.delivery',
              },
              bindings: { rejection: { ref: 'confirmation.final-rejection' } },
              expression: 'has(rejection.confirmed_at)',
            },
            outcome: {
              kind: 'remedy_pair',
              remedyRequest: {
                key: 'request.reissue',
                label: '补发请求',
                deadlineMeaning: '按约定期限补发',
                tracesTo: [{ targetRef: 'confirmation.final-rejection' }],
              },
              remedyConfirmation: {
                key: 'confirmation.reissue',
                label: '补发确认',
              },
            },
          },
        ],
      },
    });
    const graph = createDomainGraph(document);
    const request = resolveEntityInDraft(document, 'request.delivery');
    const arrival = resolveEntityInDraft(document, 'confirmation.arrival');
    const finalPass = resolveEntityInDraft(document, 'confirmation.final-pass');
    const rejected = resolveEntityInDraft(
      document,
      'confirmation.final-rejection',
    );
    expect(graph.breachOutcomesOf(request.id)).toMatchObject([
      {
        kind: 'compensation_pair',
        edge: { breachRuleRef: 'rule.batch-rejected' },
        compensation: {
          request: { key: 'request.reissue' },
          confirmations: [{ key: 'confirmation.reissue' }],
        },
      },
    ]);
    expect(graph.fulfillmentConfirmations()).toContainEqual({
      entity: arrival,
      incomingRequests: [request],
      topologyKind: 'exclusive_collection',
    });
    expect(graph.outgoing(arrival.id)).toContainEqual(
      expect.objectContaining({
        targetRef: request.id,
        sourceCardinality: many,
        targetCardinality: one,
      }),
    );
    expect(graph.outgoing(finalPass.id)).toContainEqual(
      expect.objectContaining({ kind: 'references', targetRef: arrival.id }),
    );
    expect(graph.outgoing(finalPass.id)).not.toContainEqual(
      expect.objectContaining({ kind: 'references', targetRef: request.id }),
    );
    const paymentLog = resolveEntityInDraft(document, 'evidence.payment-log');
    const paid = resolveEntityInDraft(document, 'confirmation.paid');
    expect(graph.outgoing(paymentLog.id)).toContainEqual(
      expect.objectContaining({ kind: 'references', targetRef: paid.id }),
    );
    expect(graph.fulfillmentDefinition(request.id)).toMatchObject({
      confirmations: expect.arrayContaining([arrival, finalPass, rejected]),
      breachRules: [
        {
          id: 'rule.batch-rejected',
          trigger: {
            event: 'on_write',
            subjectRef: rejected.id,
            requestRef: request.id,
          },
        },
      ],
      completionRules: [
        expect.objectContaining({
          id: 'rule.delivery-completed',
          trigger: {
            event: 'on_write',
            subjectRef: finalPass.id,
            requestRef: request.id,
          },
        }),
      ],
    });
  });

  function growWithRejection(targetRef: string) {
    const requestRef = 'request.delivery';
    const subjectRef = 'confirmation.rejection';
    return createModelSession({ document: sign() }).dispatch({
      operator: 'grow_fulfillment',
      input: {
        contractContextRef: contract.key,
        evidences: [
          {
            key: subjectRef,
            label: '拒收单',
            kind: 'fulfillment_confirmation',
            responsibleRoleRef: 'role.client',
            tracesTo: [{ targetRef }],
          },
          {
            key: 'evidence.refund-log',
            label: '退款记录',
            kind: 'other_evidence',
            responsibleRoleRef: 'role.vendor',
            tracesTo: [{ targetRef: 'confirmation.refund' }],
          },
        ],
        fulfillmentPairs: [
          {
            request: {
              key: requestRef,
              label: '交付申请',
              deadlineMeaning: '按合同约定的交付期限',
            },
            result: {
              kind: 'confirmation',
              key: 'confirmation.delivery',
              label: '签收单',
              responsibleRoleRef: 'role.client',
            },
          },
        ],
        breachOutcomes: [
          {
            requestRef,
            breachRule: {
              id: 'rule.rejected',
              label: '交付遭拒',
              description: '客户拒收后发起退款。',
              trigger: { event: 'on_write', subjectRef, requestRef },
              bindings: { rejection: { ref: subjectRef } },
              expression: 'has(rejection.confirmed_at)',
            },
            outcome: {
              kind: 'remedy_pair',
              remedyRequest: {
                key: 'request.refund',
                label: '退款申请',
                deadlineMeaning: '按合同约定的退款期限',
              },
              remedyConfirmation: {
                key: 'confirmation.refund',
                label: '退款回执',
              },
            },
          },
        ],
      },
    });
  }

  it('links a rejection to the embedded request before checking its breach trigger', () => {
    const { document } = growWithRejection('request.delivery');
    const graph = createDomainGraph(document);
    const request = resolveEntityInDraft(document, 'request.delivery');
    const rejection = resolveEntityInDraft(document, 'confirmation.rejection');
    expect(graph.fulfillmentDefinition(request.id)?.breachRules).toMatchObject([
      {
        id: 'rule.rejected',
        trigger: { subjectRef: rejection.id, requestRef: request.id },
      },
    ]);
    const log = resolveEntityInDraft(document, 'evidence.refund-log');
    const refund = resolveEntityInDraft(document, 'confirmation.refund');
    expect(graph.outgoing(log.id)).toContainEqual(
      expect.objectContaining({ kind: 'references', targetRef: refund.id }),
    );
  });

  it('rejects a breach when its confirmation only references the contract', () => {
    expect(() => growWithRejection('evidence.agreement')).toThrow(
      expect.objectContaining({ code: 'rule.context' }),
    );
  });

  it('uses a local proof role instead of creating a local confirmation', () => {
    const before = createModelSession({ document: sign() }).dispatch({
      operator: 'trace_evidence',
      input: {
        anchorEvidenceRef: 'evidence.agreement',
        boundaryRoles: [
          {
            key: 'role.payment-proof',
            kind: 'evidence',
            label: '外部支付凭证',
          },
        ],
      },
    }).document;
    const { document } = createModelSession({ document: before }).dispatch({
      operator: 'grow_fulfillment',
      input: {
        contractContextRef: 'context.software',
        fulfillmentPairs: [
          {
            result: { kind: 'proof_role', roleRef: 'role.payment-proof' },
            request: {
              key: 'request.payment',
              label: '付款请求',
              deadlineMeaning: '按合同期限',
              responsibleRoleRef: 'role.vendor',
            },
          },
        ],
      },
    });
    const request = resolveEntityInDraft(document, 'request.payment');
    const definition = createDomainGraph(document).fulfillmentDefinition(
      request.id,
    );
    expect(definition?.confirmationRoles.map(({ key }) => key)).toEqual([
      'role.payment-proof',
    ]);
    expect(definition?.confirmations).toEqual([]);
  });

  it('grows a domain with local roles and a named aggregate root', () => {
    const { document } = createModelSession({
      document: createEmptyDomainModel(),
    }).dispatch({
      operator: 'grow_domain',
      input: {
        context: {
          key: 'context.catalog',
          label: '商品目录',
          rootRefs: ['thing.catalog', 'party.editor'],
        },
        roles: [
          { key: 'role.editor', label: '编目员', playedBy: 'party.editor' },
        ],
        participants: [
          { key: 'thing.catalog', label: '目录', kind: 'thing' },
          {
            key: 'thing.product',
            label: '商品',
            kind: 'thing',
            tracesTo: [
              { targetRef: 'thing.catalog', cardinality: { min: 1, max: 1 } },
            ],
          },
          { key: 'party.editor', label: '经办方', kind: 'party' },
        ],
      },
    });
    expectServiceIds(
      document,
      'thing.catalog',
      'thing.product',
      'party.editor',
    );
    expect(
      resolveEntityInDraft(document, 'role.editor').attributes,
    ).toBeUndefined();
    expect(resolveEntityInDraft(document, 'context.catalog')).toHaveProperty(
      'rootRefs',
      [
        resolveEntityInDraft(document, 'thing.catalog').id,
        resolveEntityInDraft(document, 'party.editor').id,
      ],
    );
    expect(resolveEntityInDraft(document, 'role.editor')).toHaveProperty(
      'contextRef',
      resolveEntityInDraft(document, 'context.catalog').id,
    );
    expect(document.relationships).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'plays_role',
          sourceRef: resolveEntityInDraft(document, 'party.editor').id,
          targetRef: resolveEntityInDraft(document, 'role.editor').id,
        }),
        expect.objectContaining({
          kind: 'references',
          sourceRef: resolveEntityInDraft(document, 'thing.product').id,
          targetRef: resolveEntityInDraft(document, 'thing.catalog').id,
          targetCardinality: { min: 1, max: 1 },
        }),
      ]),
    );
  });
  it('routes service entries at the top level and anchors a single domain subject', () => {
    const service = sign();
    expect(resolveEntityInDraft(service, 'evidence.quote')).toMatchObject({
      subjectMatter: 'service',
      entryPlacement: 'top_level',
    });
    const products = sign(true);
    expectServiceIds(
      products,
      'party.vendor',
      'thing.software',
      'evidence.quote',
      'evidence.agreement',
    );
    const quote = resolveEntityInDraft(products, 'evidence.quote');
    expect(quote).not.toHaveProperty('entryPlacement');
    expect(products.relationships).toContainEqual(
      expect.objectContaining({
        sourceRef: quote.id,
        targetRef: resolveEntityInDraft(products, 'thing.software').id,
        targetCardinality: { min: 1, max: 1 },
      }),
    );
    expect(
      resolveEntityInDraft(service, 'evidence.agreement').attributes,
    ).toContainEqual(
      expect.objectContaining({ name: 'price', source: { kind: 'fact' } }),
    );
  });
  it('preserves explicit id definitions on grown evidence and participants', () => {
    const customId = {
      name: 'id',
      label: '业务编号',
      meaning: '业务明确声明的编号。',
      valueType: 'id' as const,
      required: false,
      keyData: true,
    };
    const participantId = { ...customId, source: { kind: 'fact' as const } };
    const { document } = createModelSession({
      document: createEmptyDomainModel(),
    }).dispatch({
      operator: 'grow_contract',
      input: {
        preContract,
        domainParticipants: [
          {
            key: 'party.vendor',
            label: '软件商',
            kind: 'party',
            attributes: [participantId],
          },
        ],
        contracts: [
          {
            ...contract,
            contractEvidence: {
              ...contract.contractEvidence,
              attributes: [customId],
            },
          },
        ],
      },
    });
    for (const [ref, field] of [
      ['party.vendor', participantId],
      ['evidence.agreement', customId],
    ] as const) {
      expect(
        resolveEntityInDraft(document, ref).attributes?.filter(
          ({ name }) => name === 'id',
        ),
      ).toEqual([field]);
    }
  });

  it('infers canonical time roles for custom fields on newly grown evidence', () => {
    const timestamp = (name: string, label: string) => ({
      name,
      label,
      meaning: label,
      valueType: 'timestamp' as const,
      required: true,
      keyData: true,
    });
    const { document } = createModelSession({
      document: createEmptyDomainModel(),
    }).dispatch({
      operator: 'grow_contract',
      input: {
        preContract: {
          ...preContract,
          evidences: [
            {
              ...preContract.evidences[0]!,
              attributes: [
                timestamp('started_at', '报价时间'),
                timestamp('expired_at', '报价截止时间'),
              ],
            },
          ],
        },
        contracts: [
          {
            ...contract,
            contractEvidence: {
              ...contract.contractEvidence,
              attributes: [timestamp('signed_at', '约定签署时间')],
            },
          },
        ],
      },
    });
    expect(
      resolveEntityInDraft(document, 'evidence.quote').attributes,
    ).toMatchObject([
      { name: 'id' },
      { name: 'started_at', label: '报价时间', timeRole: 'start' },
      { name: 'expired_at', label: '报价截止时间', timeRole: 'deadline' },
    ]);
    expect(
      resolveEntityInDraft(document, 'evidence.agreement').attributes,
    ).toMatchObject([
      { name: 'id' },
      { name: 'signed_at', label: '约定签署时间', timeRole: 'occurrence' },
    ]);
  });
  it('uses the downstream negotiation draft to link a proposal to a later-listed RFP', () => {
    const { document } = createModelSession({
      document: createEmptyDomainModel(),
    }).dispatch({
      operator: 'grow_contract',
      input: {
        preContract: {
          ...preContract,
          evidences: [
            {
              ...preContract.evidences[0]!,
              tracesTo: [{ targetRef: 'evidence.rfp' }],
            },
            {
              key: 'evidence.rfp',
              kind: 'rfp',
              label: '询价单',
              responsibleRoleRef: 'role.sales',
            },
          ],
        },
        contracts: [contract],
      },
    });
    const rfp = resolveEntityInDraft(document, 'evidence.rfp');
    const proposal = resolveEntityInDraft(document, 'evidence.quote');
    expect(rfp).toHaveProperty('entryPlacement', 'top_level');
    expect(proposal).not.toHaveProperty('entryPlacement');
    expect(document.relationships).toContainEqual(
      expect.objectContaining({
        kind: 'references',
        sourceRef: proposal.id,
        targetRef: rfp.id,
      }),
    );
  });

  it('rejects the removed relationship and role inputs even when they are empty', () => {
    const domain = {
      context: { key: 'context.domain', label: '领域' },
      participants: [{ kind: 'thing', key: 'thing.root', label: '根' }],
    };
    expect(
      GrowDomainInputSchema.safeParse({ ...domain, relationships: [] }).success,
    ).toBe(false);
    expect(
      GrowDomainInputSchema.safeParse({
        ...domain,
        roles: [
          {
            key: 'role.local',
            label: '本地角色',
            participantRef: 'party.local',
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      GrowContractInputSchema.safeParse({
        contracts: [{ ...contract, contextRoleRef: 'role.external' }],
      }).success,
    ).toBe(false);
    expect(
      GrowContractInputSchema.safeParse({
        contracts: [contract],
        preContract: {
          ...preContract,
          evidences: [
            { ...preContract.evidences[0], respondsToRef: 'evidence.rfp' },
          ],
        },
      }).success,
    ).toBe(false);
    expect(
      GrowFulfillmentInputSchema.safeParse({
        contractContextRef: 'context.software',
        assignRequestRefs: ['evidence.request'],
        boundaryRoles: [],
      }).success,
    ).toBe(false);
  });

  it('writes a fulfillment pair with an inline guard and a derivation', () => {
    const { document, result } = createModelSession({
      document: sign(),
    }).dispatch({
      operator: 'grow_fulfillment',
      input: {
        contractContextRef: 'context.software',
        fulfillmentPairs: [
          {
            request: {
              key: 'request.payment',
              label: '付款请求',
              responsibleRoleRef: 'role.client',
              deadlineMeaning: '付款请求发出后一周内付款。',
            },
            result: {
              kind: 'confirmation',
              key: 'confirmation.receipt',
              label: '收款确认',
              responsibleRoleRef: 'role.vendor',
              keyData: [
                {
                  name: 'amount_yuan',
                  label: '实收金额（元）',
                  meaning: '财务核实的到账金额。',
                  valueType: 'int',
                  required: true,
                },
                {
                  name: 'amount_cents',
                  label: '实收金额（分）',
                  meaning: '实收金额按分计。',
                  valueType: 'int',
                  required: true,
                },
              ],
            },
          },
        ],
        rules: [
          {
            type: 'rule',
            id: 'rule.receipt-after-request',
            kind: 'precondition',
            label: '付款后方可确认',
            description: '收款确认时间不得早于付款请求。',
            bindings: {
              request: { ref: 'request.payment' },
              receipt: { ref: 'confirmation.receipt' },
            },
            expression: 'receipt.confirmed_at >= request.started_at',
            resultType: 'bool',
            trigger: {
              event: 'before_write',
              subjectRef: 'confirmation.receipt',
            },
          },
          {
            type: 'rule',
            id: 'rule.amount-cents',
            kind: 'derivation',
            label: '换算为分',
            description: '实收金额乘以一百。',
            contextRef: 'context.software',
            bindings: { receipt: { ref: 'confirmation.receipt' } },
            expression: 'receipt.amount_yuan * 100',
            resultType: 'int',
            target: {
              entityRef: 'confirmation.receipt',
              attribute: 'amount_cents',
            },
          },
        ],
      },
    });
    const context = resolveEntityInDraft(document, 'context.software');
    const request = resolveEntityInDraft(document, 'request.payment');
    const receipt = resolveEntityInDraft(document, 'confirmation.receipt');
    expect(result.createdIds).toEqual(
      expect.arrayContaining([
        'rule.receipt-after-request',
        'rule.amount-cents',
      ]),
    );
    expect(document.rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'completion' }),
        expect.objectContaining({
          id: 'rule.receipt-after-request',
          kind: 'precondition',
          contextRef: context.id,
          bindings: {
            request: { ref: request.id },
            receipt: { ref: receipt.id },
          },
          trigger: { event: 'before_write', subjectRef: receipt.id },
        }),
        expect.objectContaining({
          id: 'rule.amount-cents',
          contextRef: context.id,
          target: { entityRef: receipt.id, attribute: 'amount_cents' },
        }),
      ]),
    );
    const amount = receipt.attributes!.find(
      ({ name }) => name === 'amount_cents',
    );
    expect(amount?.derivedByRuleRef).toBe('rule.amount-cents');
    expect(amount?.source).toBeUndefined();
  });

  it.each(['completion', 'breach'])(
    'rejects %s in the standalone fulfillment rules array',
    (kind) => {
      const parsed = GrowFulfillmentInputSchema.safeParse({
        contractContextRef: 'context.software',
        rules: [
          {
            type: 'rule',
            id: 'rule.decision',
            kind,
            label: '履约判定',
            description: '履约判定。',
            bindings: {},
            expression: 'true',
            resultType: 'bool',
          },
        ],
      });
      expect(parsed.error?.issues).toEqual([
        expect.objectContaining({ path: ['rules', 0, 'kind'] }),
      ]);
    },
  );

  it('accepts a rules-only write but rejects a rule assigned to another context', () => {
    const baseline = sign();
    const rule = {
      type: 'rule',
      id: 'rule.signing-time',
      kind: 'invariant',
      label: '签约时间必须存在',
      description: '签约凭证须记录生效时间。',
      bindings: { agreement: { ref: 'evidence.agreement' } },
      expression: 'has(agreement.signed_at)',
      resultType: 'bool',
      trigger: { event: 'on_write', subjectRef: 'evidence.agreement' },
    } as const;
    const contractContextRef = 'context.software';
    const { result } = createModelSession({ document: baseline }).dispatch({
      operator: 'grow_fulfillment',
      input: { contractContextRef, rules: [rule] },
    });
    expect(result.createdIds).toEqual(['rule.signing-time']);
    expect(() =>
      createModelSession({ document: baseline }).dispatch({
        operator: 'grow_fulfillment',
        input: {
          contractContextRef,
          rules: [{ ...rule, contextRef: 'context.quote' }],
        },
      }),
    ).toThrow(expect.objectContaining({ code: 'rule.context' }));
  });

  it('writes the fulfillment pair and breach with inline upstream references', () => {
    const { document: withBank } = createModelSession({
      document: sign(),
    }).dispatch({
      operator: 'trace_evidence',
      input: {
        anchorEvidenceRef: 'evidence.agreement',
        boundaryRoles: [
          { key: 'role.bank', label: '收款行', kind: 'third_party' },
        ],
        domainParticipants: [
          { key: 'party.bank', label: '银行', kind: 'party' },
        ],
        supportingEvidences: [
          {
            key: 'evidence.bank-receipt',
            label: '银行回执',
            responsibleRoleRef: 'role.vendor',
          },
        ],
      },
    });
    expectServiceIds(withBank, 'party.bank', 'evidence.bank-receipt');
    const { document } = createModelSession({ document: withBank }).dispatch({
      operator: 'grow_fulfillment',
      input: {
        contractContextRef: 'context.software',
        evidences: [
          {
            key: 'evidence.payment',
            label: '首款支付请求',
            kind: 'fulfillment_request',
            responsibleRoleRef: 'role.client',
          },
          {
            key: 'evidence.receipt',
            label: '收款确认',
            kind: 'fulfillment_confirmation',
            responsibleRoleRef: 'role.vendor',
            callbackRoleRefs: ['role.bank'],
            tracesTo: [{ targetRef: 'evidence.screenshot' }],
          },
          {
            key: 'evidence.screenshot',
            label: '转账截图',
            kind: 'other_evidence',
            responsibleRoleRef: 'role.client',
          },
        ],
        fulfillmentPairs: [
          {
            requestRef: 'evidence.payment',
            confirmationRef: 'evidence.receipt',
          },
        ],
        breachOutcomes: [
          {
            requestRef: 'evidence.payment',
            condition: '未按期支付',
            outcome: {
              kind: 'remedy_pair',
              remedyConfirmation: {
                key: 'evidence.refunded',
                label: '退款确认',
                responsibleRoleRef: 'role.client',
              },
              remedyRequest: {
                key: 'evidence.refund',
                label: '退款',
                deadlineMeaning: '逾期后次日退款',
                attributes: [
                  {
                    name: 'receipt_time',
                    label: '回执时间',
                    meaning: '原转账截图留存时间。',
                    valueType: 'timestamp',
                    required: true,
                    keyData: true,
                  },
                ],
                tracesTo: [{ targetRef: 'evidence.screenshot' }],
                keyDataSources: {
                  receipt_time: {
                    kind: 'direct',
                    source: {
                      kind: 'reference',
                      entityRef: 'evidence.screenshot',
                      attribute: 'created_at',
                    },
                  },
                },
              },
            },
          },
          {
            requestRef: 'evidence.payment',
            condition: '对到账结果有争议',
            outcome: {
              kind: 'terminal',
              terminalRemedyKind: 'arbitration',
              handoff: {
                key: 'evidence.dispute',
                name: 'Arbitration Referral',
                label: '移交仲裁',
              },
            },
          },
        ],
      },
    });
    expectServiceIds(
      document,
      'evidence.payment',
      'evidence.receipt',
      'evidence.screenshot',
      'evidence.refund',
      'evidence.refunded',
      'evidence.dispute',
    );
    expect(document.rules).toContainEqual(
      expect.objectContaining({ kind: 'completion' }),
    );
    expect(document.relationships).toContainEqual(
      expect.objectContaining({
        flowKind: 'breach_compensation',
        sourceRef: resolveEntityInDraft(document, 'evidence.refund').id,
      }),
    );
    expect(resolveEntityInDraft(document, 'evidence.refund')).toHaveProperty(
      'responsibleRoleRef',
      resolveEntityInDraft(document, 'role.vendor').id,
    );
    expect(resolveEntityInDraft(document, 'evidence.receipt')).toHaveProperty(
      'callbackRoleRefs',
      [resolveEntityInDraft(document, 'role.bank').id],
    );
    const screenshot = resolveEntityInDraft(document, 'evidence.screenshot');
    for (const ref of ['evidence.receipt', 'evidence.refund']) {
      expect(document.relationships).toContainEqual(
        expect.objectContaining({
          kind: 'references',
          sourceRef: resolveEntityInDraft(document, ref).id,
          targetRef: screenshot.id,
        }),
      );
    }
    expect(
      resolveEntityInDraft(document, 'evidence.refund').attributes,
    ).toContainEqual(
      expect.objectContaining({
        name: 'receipt_time',
        source: {
          kind: 'reference',
          entityRef: screenshot.id,
          attribute: 'created_at',
        },
      }),
    );
  });
});

it('publishes a variation and its composition together without overwriting an existing story', () => {
  const model = sign();
  const ref = (key: string) => resolveEntityInDraft(model, key).id;
  const step = {
    id: 'sign',
    sequence: 1,
    asOf: '2026-01-01T00:00:00Z',
    basedOn: [],
    values: { price: { currency: 'CNY', minorUnits: 1200 } },
    activity: '签署',
    actorRef: ref('role.client'),
    targetActorRef: ref('role.vendor'),
    kind: 'operation' as const,
    operation: { action: 'create' as const },
    objectRef: ref('evidence.agreement'),
  };
  const source = {
    type: 'story' as const,
    kind: 'primary' as const,
    id: 'sale',
    title: '订阅',
    contextRef: ref('context.software'),
    inputs: {},
    scenes: [{ id: 'main', title: '订阅', steps: [step] }],
  };
  const session = createModelSession({
    document: { ...model, stories: [source] },
  });
  const before = session.getDocument();
  const command = {
    operator: 'spawn_variation_story',
    input: {
      sourceStoryId: source.id,
      variationKind: 'pre_contract',
      title: '先报价',
      description: '从渠道报价开始',
      story: {
        type: 'story',
        id: 'offer',
        title: '先报价',
        kind: 'primary',
        inputs: {},
        contextRef: ref('context.quote'),
        scenes: [
          {
            id: 'main',
            title: '先报价',
            steps: [
              {
                id: 'offer',
                kind: 'operation',
                operation: { action: 'create' },
                sequence: 1,
                asOf: step.asOf,
                basedOn: [],
                values: { expired_at: '2026-01-02T00:00:00Z' },
                activity: '报价',
                actorRef: ref('role.sales'),
                objectRef: ref('evidence.quote'),
              },
            ],
          },
        ],
      },
      composition: {
        type: 'story',
        id: 'offer-route',
        title: '报价流程',
        inputs: {},
        composition: { rootStoryRef: 'offer' },
        scenes: [
          {
            id: 'root',
            title: '先报价',
            steps: [
              {
                kind: 'reference',
                id: 'root',
                storyRef: 'offer',
                bindings: {},
              },
            ],
          },
        ],
      },
    },
  } satisfies import('../index.js').OperatorCommand<'spawn_variation_story'>;
  const { result, document } = session.dispatch(command);
  expect(result.createdIds).toEqual(['offer']);
  expect(document.stories[1]).toMatchObject({
    title: '先报价',
    tags: ['variation:sale'],
  });
  expect(document.stories).toContainEqual(
    expect.objectContaining({
      id: 'offer-route',
      tags: ['variation:sale'],
      composition: expect.objectContaining({ rootStoryRef: 'offer' }),
    }),
  );
  expect(() => session.dispatch(command)).toThrow(
    expect.objectContaining({ code: 'id.duplicate' }),
  );
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  expect(session.canUndo()).toBe(false);
});
