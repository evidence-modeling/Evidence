import { describe, expect, it } from 'vitest';
import { isEvidenceEntity, type RelationshipAST } from '@evidence/schema';
import {
  createPaymentStory,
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
  it('links an unresolved request to its source and removes it when a confirmation is modeled', () => {
    const model = createProcurementModel();
    const story = createPaymentStory();
    const request = story.steps[1]!;
    const confirmation = story.steps[2]!;
    model.stories = [story];
    model.relationships = model.relationships.filter(
      ({ sourceRef }) => sourceRef !== confirmation.workObjectRef,
    );
    const id = `missing_fulfillment_confirmation:${request.workObjectRef}`;
    const before = deriveBusinessQuestions(createDomainGraph(model));
    expect(before).toContainEqual(
      expect.objectContaining({
        id,
        entityId: request.workObjectRef,
        contextRef: story.primaryContextRef,
        steps: [
          expect.objectContaining({ stepRef: 'payment#request', sequence: 2 }),
        ],
      }),
    );
    const question = before.find((item) => item.id === id)!;
    expect(question.answers).toContainEqual({
      id: 'existing-proof',
      label: '先用「银行回单」核对是否完成',
      recommended: true,
    });
    const fingerprint = question.fingerprint;
    model.stories = [
      {
        ...story,
        title: '另一名称',
        steps: story.steps.map((step) =>
          step === request
            ? {
                ...step,
                values: { ...step.values, requested_minor_units: 400 },
              }
            : step,
        ),
      },
    ];
    expect(
      deriveBusinessQuestions(createDomainGraph(model)).find(
        (item) => item.id === id,
      )?.fingerprint,
    ).not.toBe(fingerprint);

    model.relationships.push(
      relationship(
        'relation.confirm',
        confirmation.workObjectRef,
        request.workObjectRef,
      ),
    );
    const after = deriveBusinessQuestions(createDomainGraph(model));
    expect(after.some((item) => item.id === id)).toBe(false);
    expect(after).toContainEqual(
      expect.objectContaining({
        code: 'counterparty_obligation',
        entityId: confirmation.workObjectRef,
        relatedEntityIds: expect.arrayContaining([request.workObjectRef]),
        answers: expect.arrayContaining([
          { id: 'deliver', label: '另一方还应按约交付' },
          { id: 'no-obligation', label: '合同没有约定后续义务' },
        ]),
      }),
    );
  });

  it('asks about expiry without supplying a deadline and retires the choice once expiry is modeled', () => {
    const model = createProcurementModel();
    const story = createPaymentStory();
    model.stories = [story];
    const request = story.steps[1]!.workObjectRef;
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
    expect(
      deriveBusinessQuestions(createDomainGraph(model)),
    ).not.toContainEqual(expect.objectContaining({ id }));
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
    const before = deriveBusinessQuestions(createDomainGraph(model));
    expect(before).toContainEqual(
      expect.objectContaining({
        code: 'foreign_evidence_provider',
        entityId: confirmation.id,
        relatedEntityIds: [receipt.id],
      }),
    );
    expect(before).toContainEqual(
      expect.objectContaining({
        code: 'unsigned_channel_offer',
        entityId: offerRef,
        contextRef: channelRef,
      }),
    );
    model.relationships.push(
      relationship('relation.signs', offerRef, contract.id, { kind: 'signs' }),
    );
    expect(
      deriveBusinessQuestions(createDomainGraph(model)).some(
        ({ code }) => code === 'unsigned_channel_offer',
      ),
    ).toBe(false);
  });
});
