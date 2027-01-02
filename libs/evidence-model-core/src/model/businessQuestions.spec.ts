import { describe, expect, it } from 'vitest';
import {
  isEvidenceEntity,
  isFulfillmentRequest,
  type RelationshipAST,
  type RuleAST,
} from '@evidence/schema';
import { DomainModelDocumentSchema } from '../validation/strictValidate.js';
import { inspectModelHealth } from './modelHealth.js';
import {
  createPaymentSource,
  evidenceScene,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
  fixtureRuleOfKind,
  createProcurementModel,
} from '../testing/modelFixture.js';
import { deriveBusinessQuestions } from './businessQuestions.js';
import { createDomainGraph } from './graph.js';

const relationship = (
  id: string,
  sourceRef: string,
  targetRef: string,
  extra?: Partial<RelationshipAST>,
): RelationshipAST => ({
  type: 'relationship',
  kind: 'references',
  label: id,
  id,
  sourceRef,
  targetRef,
  ...extra,
});

describe('business questions', () => {
  it('keeps missing proof and possible counterparty obligations in model checks, not discussions', () => {
    const model = createRehearsablePaymentModel();
    const story = model.stories[0]!;
    const { steps } = evidenceScene(story);
    const request = steps[1]!.objectRef;
    const confirmation = steps[2]!.objectRef;
    const checks = () => inspectModelHealth(createDomainGraph(model)).issues;
    expect(checks()).toContainEqual(
      expect.objectContaining({
        id: `counterparty_obligation:${request}`,
        targetNodeId: confirmation,
        severity: 'notice',
        relatedNodeIds: expect.arrayContaining([request]),
      }),
    );
    model.relationships = model.relationships.filter(
      ({ sourceRef }) => sourceRef !== confirmation,
    );
    expect(checks()).toContainEqual(
      expect.objectContaining({
        id: `missing_fulfillment_confirmation:${request}`,
        targetNodeId: request,
        severity: 'review',
        relatedNodeIds: [
          model.entities.find(({ key }) => key === 'evidence.bank-slip')!.id,
        ],
      }),
    );
    expect(
      deriveBusinessQuestions(createDomainGraph(model)).map(({ code }) => code),
    ).toEqual(['dead_end_request']);
    model.relationships.push(
      relationship('relation.confirm', confirmation, request),
    );
    expect(
      checks().some(({ code }) => code === 'missing_fulfillment_confirmation'),
    ).toBe(false);
  });

  it('EX01/02/04 retires an expired deadline without hiding a separate insufficient payment', () => {
    const model = createProcurementModel();
    const story = createPaymentSource();
    model.stories = [story];
    const request = evidenceScene(story).steps[1]!.objectRef;
    const proof = model.entities.find(
      ({ key }) => key === 'evidence.bank-slip',
    )!;
    const id = `dead_end_request:${request}`;
    const question = deriveBusinessQuestions(createDomainGraph(model)).find(
      (item) => item.id === id,
    );
    expect(question?.question).toBe(
      '「付款请求」超过约定期限仍未履行时，双方如何处理？',
    );
    expect(question?.answers).toContainEqual({
      id: 'expire',
      label: '到期自动结束',
    });

    model.relationships.push(
      relationship('relation.expiry', proof.id, request, {
        flowKind: 'automatic_expiry',
        terminalRemedyKind: 'auto_expire',
      }),
    );
    expect(question?.steps).toMatchObject([{ stepRef: 'payment#request' }]);
    expect(question?.answers).toContainEqual(
      expect.objectContaining({ id: 'no-further-remedy' }),
    );
    const remaining = deriveBusinessQuestions(createDomainGraph(model));
    expect(remaining).toMatchObject([
      {
        question: expect.stringContaining('金额不足'),
        entityId: request,
        steps: [{ stepRef: 'payment#request' }, { stepRef: 'payment#confirm' }],
      },
    ]);
    expect(remaining[0]?.id).not.toBe(id);
  });

  it('EX03 permits installments until the outstanding balance is due', () => {
    const { model, requestRef } = createFinanceReplayFixture('installments');
    const items = deriveBusinessQuestions(createDomainGraph(model)).filter(
      ({ entityId }) => entityId === requestRef,
    );
    expect(items).toMatchObject([
      {
        id: `dead_end_request:${requestRef}`,
        question: expect.stringContaining('期限'),
      },
    ]);
    expect(items[0]?.question).not.toContain('违约');
  });

  it('keeps the original obligation open when the deadline explicitly does not trigger breach', () => {
    const model = createRehearsablePaymentModel();
    const request = model.entities.find(isFulfillmentRequest)!;
    model.rules.push({
      type: 'rule',
      kind: 'breach',
      id: 'rule.continue',
      label: '到期继续履行',
      description: '到期本身不触发违约，仍需继续付款。',
      contextRef: request.contextRef!,
      resultType: 'bool',
      trigger: { event: 'on_deadline', subjectRef: request.id },
      bindings: {},
      expression: 'false',
    });
    const saved = DomainModelDocumentSchema.parse(
      JSON.parse(JSON.stringify(model)),
    );
    expect(deriveBusinessQuestions(createDomainGraph(saved))).toMatchObject([
      { question: expect.stringContaining('金额不足') },
    ]);
  });

  it('EX05–07 follows the refund request and stops at its own arbitration handoff', () => {
    const model = createRehearsablePaymentModel();
    const request = model.entities.find(isFulfillmentRequest)!;
    request.label = '交付请求';
    const refund = {
      ...request,
      id: 'f6f6d35b-fcfc-5b17-be46-fdf530d200f0',
      key: 'request.refund',
      label: '退款请求',
    };
    model.entities.push(refund);
    model.relationships.push(
      relationship(
        'relation.refund-contract',
        refund.id,
        evidenceScene(model.stories[0]!).steps[0]!.objectRef,
      ),
    );
    const delivery = fixtureRuleOfKind(model.rules[0], 'completion');
    delivery.expression =
      'confirmations.exists(c, c.confirmed_at <= request.expired_at)';
    const late: RuleAST = {
      type: 'rule',
      kind: 'breach',
      id: 'rule.delivery-late',
      label: '到期未交付',
      description: '逾期仍未完成交付时退款',
      contextRef: request.contextRef!,
      resultType: 'bool',
      trigger: { event: 'on_deadline', subjectRef: request.id },
      bindings: { now: { type: 'timestamp' }, request: { ref: request.id } },
      expression: 'now > request.expired_at',
    };
    const refundLate: RuleAST = {
      ...late,
      id: 'rule.refund-late',
      label: '退款超过约定期限',
      description: '退款期限届满仍未完成退款。',
      trigger: { event: 'on_deadline', subjectRef: refund.id },
      bindings: { now: { type: 'timestamp' }, request: { ref: refund.id } },
    };
    model.rules.push(late, refundLate);
    model.relationships.push(
      relationship('relation.refund', refund.id, request.id, {
        flowKind: 'breach_compensation',
        breachRuleRef: late.id,
      }),
    );
    const next = deriveBusinessQuestions(
      createDomainGraph(DomainModelDocumentSchema.parse(model)),
    );
    expect(next).toMatchObject([
      {
        id: `unhedged_breach_chain:${refund.id}`,
        question: expect.stringContaining('退款超过约定期限'),
      },
    ]);
    const handoff = model.entities.find(
      ({ key }) => key === 'evidence.bank-slip',
    )!;
    model.relationships.push(
      relationship('relation.handoff', handoff.id, refund.id, {
        flowKind: 'escalation',
        terminalRemedyKind: 'arbitration',
        notes: '退款未按期完成，由买方提交仲裁申请。',
        breachRuleRef: refundLate.id,
      }),
    );
    expect(
      deriveBusinessQuestions(
        createDomainGraph(DomainModelDocumentSchema.parse(model)),
      ),
    ).toEqual([]);
  });

  it('EX08 persists an explicit no-further-remedy decision and leaves other decisions open', () => {
    const model = createRehearsablePaymentModel();
    const request = model.entities.find(isFulfillmentRequest)!;
    const completion = fixtureRuleOfKind(model.rules[0], 'completion');
    const breach: RuleAST = {
      ...completion,
      kind: 'breach',
      id: 'rule.insufficient',
      label: '不足额付款',
      expression:
        'confirmations.exists(c, c.paid_minor_units < request.requested_minor_units)',
    };
    model.rules.push(breach);
    const slip = model.entities.find(
      ({ key }) => key === 'evidence.bank-slip',
    )!;
    model.relationships = model.relationships.filter(
      ({ sourceRef }) => sourceRef !== slip.id,
    );
    model.relationships.push(
      relationship('relation.waiver', slip.id, request.id, {
        flowKind: 'escalation',
        terminalRemedyKind: 'no_further_remedy',
        breachRuleRef: breach.id,
        label: '对本次不足额付款不再另行追偿',
        notes: '买方出具差额确认凭证后，双方不再承担额外处置义务。',
      }),
    );
    const saved = DomainModelDocumentSchema.parse(
      JSON.parse(JSON.stringify(model)),
    );
    const graph = createDomainGraph(saved);
    expect(graph.breachOutcomesOf(request.id)).toMatchObject([
      { remedyKind: 'no_further_remedy', edge: { breachRuleRef: breach.id } },
    ]);
    expect(deriveBusinessQuestions(graph)).toMatchObject([
      { id: `dead_end_request:${request.id}` },
    ]);
    const savedBreach = fixtureRuleOfKind(
      saved.rules.find(({ id }) => id === breach.id),
      'breach',
    );
    savedBreach.expression =
      'confirmations.exists(c, c.paid_minor_units > request.requested_minor_units)';
    savedBreach.label = '超额付款';
    expect(deriveBusinessQuestions(createDomainGraph(saved))).toContainEqual(
      expect.objectContaining({
        question: expect.stringContaining('金额不足'),
      }),
    );
    savedBreach.expression = breach.expression;
    savedBreach.label = breach.label;
    saved.relationships = saved.relationships.filter(
      ({ id }) => id !== 'relation.waiver',
    );
    expect(deriveBusinessQuestions(createDomainGraph(saved))).toContainEqual(
      expect.objectContaining({
        question: expect.stringContaining('不足额付款'),
      }),
    );
  });

  it('does not conflate amount, quantity, acceptance and independent breach predicates', () => {
    const model = createRehearsablePaymentModel();
    const definition = createDomainGraph(model).fulfillmentDefinitions()[0]!;
    const result = definition.confirmations[0]!;
    const quantity = {
      name: 'qty',
      label: '数量',
      meaning: '本次件数',
      valueType: 'int' as const,
      keyData: true,
      required: true,
    };
    definition.request.attributes!.push(quantity);
    result.attributes!.push(quantity, {
      ...quantity,
      name: 'accepted',
      label: '验收合格',
      valueType: 'bool',
    });
    const completion = fixtureRuleOfKind(
      definition.completionRules[0],
      'completion',
    );
    completion.expression =
      'confirmations.exists(c, c.accepted && c.qty >= request.qty && c.paid_minor_units == request.requested_minor_units)';
    const overdue: RuleAST = {
      ...completion,
      kind: 'breach',
      id: 'rule.overdue',
      label: '逾期未付',
      trigger: { event: 'on_deadline', subjectRef: definition.request.id },
      expression: 'size(confirmations) == 0',
    };
    const rejected: RuleAST = {
      ...completion,
      kind: 'breach',
      id: 'rule.rejected',
      label: '验收不合格',
      expression: 'confirmations.exists(c, !c.accepted)',
    };
    model.rules.push(overdue, rejected);
    const slip = model.entities.find(
      ({ key }) => key === 'evidence.bank-slip',
    )!;
    model.relationships.push(
      relationship('relation.timeout', slip.id, definition.request.id, {
        flowKind: 'automatic_expiry',
        terminalRemedyKind: 'auto_expire',
        breachRuleRef: overdue.id,
      }),
    );
    const questions = deriveBusinessQuestions(createDomainGraph(model));
    expect(questions.map(({ question }) => question).sort()).toEqual(
      expect.arrayContaining([
        expect.stringContaining('金额不足'),
        expect.stringContaining('数量不足'),
        expect.stringContaining('验收不合格'),
      ]),
    );
    expect(questions).toHaveLength(3);
    expect(new Set(questions.map(({ id }) => id)).size).toBe(3);
    model.relationships.push(
      relationship('relation.rejection', slip.id, definition.request.id, {
        flowKind: 'escalation',
        terminalRemedyKind: 'arbitration',
        breachRuleRef: rejected.id,
      }),
    );
    expect(
      deriveBusinessQuestions(createDomainGraph(model)).map(
        ({ question }) => question,
      ),
    ).toEqual([
      expect.stringContaining('金额不足'),
      expect.stringContaining('数量不足'),
    ]);
  });

  it('EX11 ignores repeated occurrences and reopens only the condition whose facts changed', () => {
    const model = createRehearsablePaymentModel();
    const story = model.stories[0]!;
    const questions = () => deriveBusinessQuestions(createDomainGraph(model));
    const fingerprints = () =>
      questions().map(({ id, fingerprint }) => ({ id, fingerprint }));
    const original = fingerprints();
    model.stories.push({
      ...structuredClone(story),
      id: 'copy',
      title: '另一笔付款',
    });
    expect(fingerprints()).toEqual(original);
    evidenceScene(model.stories[1]!).steps[1]!.values.requested_minor_units =
      300;
    const changed = questions();
    for (const { id, fingerprint } of original) {
      const next = changed.find((item) => item.id === id)!;
      if (next.question.includes('金额不足'))
        expect(next.fingerprint).not.toBe(fingerprint);
      else expect(next.fingerprint).toBe(fingerprint);
    }
  });

  it('shares a decision across stories, scopes pending reviews to the right issue and reopens on relevant change', () => {
    const model = createRehearsablePaymentModel();
    const story = model.stories[0]!;
    const step = evidenceScene(story).steps[1]!;
    const request = step.objectRef;
    const id = `dead_end_request:${request}`;
    model.stories.push({ ...story, id: 'second' });
    const questions = () => deriveBusinessQuestions(createDomainGraph(model));
    const first = questions().find((item) => item.id === id)!;
    expect(first.steps.map(({ stepRef }) => stepRef)).toEqual([
      'payment#request',
      'second#request',
    ]);
    model.assumptions = [
      {
        type: 'assumption',
        id: 'assumption.deadline',
        category: 'deadline_and_breach',
        impact: 'medium',
        status: 'ai_assumed',
        summary: '确认到期后果',
        rationale: '待核对合同',
        currentChoice: '到期失效',
        alternatives: [
          { id: 'continue', label: '继续', businessEffect: '继续履约' },
        ],
        targetRefs: [{ storyId: story.id, stepId: step.id }],
      },
    ];
    expect(questions()).toMatchObject([
      { question: expect.stringContaining('金额不足') },
    ]);
    const targetStepRef = { storyId: story.id, stepId: 'confirm' };
    model.disputes = [
      {
        type: 'dispute_playback',
        id: 'dispute.amount',
        title: '付款不足',
        claim: '支付金额与要求不符',
        challengerRole: '卖方',
        status: 'pending_review',
        fieldTarget: { targetStepRef, fieldName: 'paid_minor_units' },
        evidenceChain: [
          {
            stepRef: targetStepRef,
            evidenceLabel: '付款',
            proofField: 'paid_minor_units',
            explanation: '实付金额',
          },
        ],
        verdict: '待核实',
      },
    ];
    expect(questions()).toEqual([]);
    model.assumptions[0]!.category = 'rights_direction';
    expect(questions()).toMatchObject([{ id, fingerprint: first.fingerprint }]);
    model.disputes[0]!.status = 'accepted';
    expect(questions()).toHaveLength(2);
    model.rules[0]!.expression = 'true';
    expect(questions()).toMatchObject([
      { id, fingerprint: expect.not.stringMatching(first.fingerprint) },
    ]);
    const entity = model.entities.find(isFulfillmentRequest)!;
    entity.attributes = entity.attributes?.filter(
      ({ timeRole }) => timeRole !== 'deadline',
    );
    expect(questions()).toMatchObject([
      { question: expect.stringContaining('无法履行') },
    ]);
  });

  it.each([
    ['automatic_expiry', 'auto_expire'],
    ['escalation', 'auto_expire'],
    ['escalation', 'lawsuit'],
  ] as const)(
    'stops asking about compensation once it has a %s/%s outcome',
    (flowKind, terminalRemedyKind) => {
      const model = createProcurementModel();
      const request = model.entities.find(
        ({ key }) => key === 'request.payment',
      )!;
      const handoff = model.entities.find(
        ({ key }) => key === 'evidence.bank-slip',
      )!;
      const compensation = {
        ...request,
        id: 'f6f6d35b-fcfc-5b17-be46-fdf530d200f0',
        key: 'request.compensation',
        label: '补偿请求',
      };
      model.entities.push(compensation);
      model.relationships.push(
        relationship('relation.compensation', compensation.id, request.id, {
          flowKind: 'breach_compensation',
        }),
      );
      const issues = () =>
        deriveBusinessQuestions(createDomainGraph(model))
          .filter(({ entityId }) => entityId === compensation.id)
          .map(({ code }) => code);
      expect(issues()).toContain('unhedged_breach_chain');
      model.relationships.push(
        relationship('relation.terminal', handoff.id, compensation.id, {
          flowKind,
          terminalRemedyKind,
        }),
      );
      expect(issues()).not.toContain('unhedged_breach_chain');
      expect(issues()).not.toContain('missing_breach_rule');
      expect(issues()).not.toContain('missing_fulfillment_confirmation');
    },
  );

  it('links cross-boundary receipts and follows the terminal offer until a signing link exists', () => {
    const model = createProcurementModel();
    const receipt = model.entities
      .filter(isEvidenceEntity)
      .find(({ key }) => key === 'evidence.bank-slip')!;
    const confirmation = model.entities.find(
      ({ key }) => key === 'confirmation.payment',
    )!;
    const contract = model.entities.find(
      ({ key }) => key === 'contract.procurement',
    )!;
    const channelRef = 'a9378e91-ef6a-5ca2-aeb2-803186217c93';
    const offerRef = '16270956-0b55-5d7a-a370-d9ecc7909901';
    model.entities = model.entities.filter(({ id }) => id !== receipt.id);
    model.entities.push(
      { ...receipt, contextRef: channelRef, responsibleRoleRef: undefined },
      {
        type: 'entity',
        category: 'context',
        kind: 'pre_contract',
        id: channelRef,
        key: 'context.sales',
        label: '销售渠道',
        name: 'Sales Channel',
        rootRefs: [offerRef],
      },
      {
        type: 'entity',
        category: 'evidence',
        kind: 'proposal',
        id: offerRef,
        key: 'proposal.sales',
        label: '销售报价',
        name: 'Sales Offer',
        contextRef: channelRef,
      },
    );
    model.relationships.push(
      relationship('relation.external-receipt', confirmation.id, receipt.id),
    );
    const before = inspectModelHealth(createDomainGraph(model)).issues;
    expect(before).toContainEqual(
      expect.objectContaining({
        code: 'foreign_evidence_provider',
        targetNodeId: confirmation.id,
        relatedNodeIds: [receipt.id],
      }),
    );
    expect(before).toContainEqual(
      expect.objectContaining({
        code: 'unsigned_channel_offer',
        targetNodeId: offerRef,
        severity: 'notice',
      }),
    );
    model.relationships.push(
      relationship('relation.signs', offerRef, contract.id, { kind: 'signs' }),
    );
    expect(
      inspectModelHealth(createDomainGraph(model)).issues.some(
        ({ code }) => code === 'unsigned_channel_offer',
      ),
    ).toBe(false);
  });
});
