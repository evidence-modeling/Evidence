import type { AttributeAST, EvidenceEntityAST } from '@evidence/schema';
import {
  createPaymentSource,
  evidenceScene,
  createProcurementModel,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import { diffDomainModels } from '@evidence/model-core';

import { detectStoryDrift } from './storyDrift.js';

function setup() {
  const before = createProcurementModel();
  before.stories = [createPaymentSource()];
  const after = structuredClone(before);
  const story = after.stories[0];
  const sign = evidenceScene(story).steps[0];
  const contract = after.entities.find(
    (entity) => entity.id === sign.objectRef,
  )!;
  return { before, after, story, sign, contract };
}

const field = (name: string): AttributeAST => ({
  name,
  label: name,
  meaning: name,
  valueType: 'string',
  required: true,
});

describe('detectStoryDrift', () => {
  it('groups newly required caller inputs and leaves stamped, derived examples alone', () => {
    const { before, after, sign, contract } = setup();
    before.entities
      .find((entity) => entity.id === contract.id)!
      .attributes!.push({ ...field('currency'), required: false });
    contract.attributes!.push(
      field('currency'),
      field('memo'),
      { ...field('rate'), derivedByRuleRef: 'rule.rate' },
      { ...field('created_at'), timeRole: 'occurrence' },
    );
    const items = detectStoryDrift(
      before,
      after,
      diffDomainModels(before, after),
    );
    expect(items).toEqual([
      {
        storyId: 'payment',
        storyTitle: '正常付款',
        stepId: 'sign',
        reason: 'missing_required_field',
        summary: expect.stringContaining('currency'),
      },
    ]);
    expect(items[0].summary).toContain('memo');
    Object.assign(sign.values, { currency: 'CNY', memo: '' });
    expect(detectStoryDrift(before, after)).toEqual([]);
  });

  it('locates a removed work object and invalid values by stable step ID', () => {
    const { before, after, contract } = setup();
    contract.attributes!.find((field) => field.name === 'quantity')!.valueType =
      'string';
    after.entities = after.entities.filter(
      (entity) => entity.key !== 'confirmation.payment',
    );
    expect(detectStoryDrift(before, after)).toMatchObject([
      { stepId: 'confirm', reason: 'dangling_work_object' },
      {
        stepId: 'sign',
        reason: 'rule_or_schema_invalid',
        summary: expect.stringContaining('values.quantity'),
      },
    ]);
  });

  it('reports only new diagnostics even when historical issues move or share a reason', () => {
    const { before, after, story, sign } = setup();
    for (const doc of [before, after])
      evidenceScene(doc.stories[0]).steps[0].values.old = false;
    evidenceScene(story).steps.reverse();
    after.stories.unshift({ ...createPaymentSource(), id: 'another' });
    expect(detectStoryDrift(before, after)).toEqual([]);
    sign.values.new_field = 0;
    const items = detectStoryDrift(before, after);
    expect(items).toMatchObject([
      {
        storyId: story.id,
        stepId: sign.id,
        reason: 'rule_or_schema_invalid',
        summary: expect.stringContaining('new_field'),
      },
    ]);
    expect(items[0].summary).not.toContain('.old');
  });

  it('ignores labels, unrelated entities and snapshots with no stories', () => {
    const { before, after, contract } = setup();
    contract.label = '采购合同修订版';
    after.entities.push({
      type: 'entity',
      id: '9e7cfa2e-e7ed-5fc0-8b6a-750c12ec6634',
      key: 'party.new',
      contextRef: '2da449be-a588-5bae-a003-e992e75c00de',
      name: 'New Party',
      label: '新参与方',
      category: 'participant',
      kind: 'party',
    });
    expect(detectStoryDrift(before, after)).toEqual([]);
    after.stories = [];
    expect(detectStoryDrift(before, after)).toEqual([]);
  });

  it.each(['rfp', 'proposal'] as const)(
    'checks the actual %s entrance and accepts a matching inherited fixture',
    (kind) => {
      const { before, after, sign, story } = setup();
      const product = after.entities.find(
        (entity) => entity.key === 'thing.product',
      )!;
      const channelId = '3a011a2c-2d5c-429b-8337-ef07dba73b56';
      const entry: EvidenceEntityAST = {
        type: 'entity',
        id: '65086357-5e97-4fdc-a929-1c2a52d74b5b',
        category: 'evidence',
        kind,
        key: 'evidence.offer',
        name: 'Offer',
        label: '要约',
        contextRef: channelId,
      };
      for (const model of [before, after]) {
        model.entities.push(
          {
            type: 'entity',
            id: channelId,
            key: 'context.channel',
            name: 'Channel',
            label: '渠道',
            category: 'context',
            kind: 'pre_contract',
            rootRefs: [entry.id],
          },
          { ...entry },
        );
        if (model === after)
          model.relationships.push({
            type: 'relationship',
            kind: 'references',
            id: 'relation.offer-product',
            sourceRef: entry.id,
            targetRef: product.id,
            label: '标的物',
            targetCardinality: { min: 1, max: 1 },
          });
        model.stories[0].fixtures = [
          { id: 'register', objectRef: product.id, values: {} },
        ];
        model.stories.push({
          ...createPaymentSource(),
          contextRef: channelId,
          id: 'branch',
          kind: 'breach_branch',
          forkedFrom: { storyId: story.id, stepId: sign.id },
          scenes: [
            {
              ...evidenceScene(story),
              steps: [
                { ...sign, id: 'offer', objectRef: entry.id, values: {} },
              ],
            },
          ],
        });
      }
      const step = evidenceScene(after.stories[1]).steps[0];
      const check = () => detectStoryDrift(before, after);
      expect(check()).toMatchObject([
        {
          storyId: 'branch',
          stepId: 'offer',
          reason: 'missing_anchor_parameter',
          summary: expect.stringContaining('productId'),
        },
      ]);
      step.pathParameters = {
        productId: { stepRef: 'payment#sign', jsonpath: '$.id' },
      };
      expect(check()).toMatchObject([{ reason: 'missing_anchor_parameter' }]);
      step.pathParameters.productId.stepRef = 'payment#register';
      expect(check()).toEqual([]);
      after.stories[0].fixtures = [];
      expect(check()).toMatchObject([{ reason: 'missing_anchor_parameter' }]);
    },
  );

  it('checks story expectations against the changed derivation and ignores a consistent edit', () => {
    const { before, after, sign } = setup();
    evidenceScene(before.stories[0]).steps[0].expect = sign.expect = {
      '$.total_minor_units': 200,
    };
    after.rules.find((rule) => rule.kind === 'derivation')!.expression =
      'contract.quantity * 50';
    expect(detectStoryDrift(before, after)).toMatchObject([
      {
        stepId: 'sign',
        reason: 'rule_or_schema_invalid',
        summary: expect.stringContaining('total_minor_units'),
      },
    ]);
    sign.expect = { '$.total_minor_units': 100 };
    expect(detectStoryDrift(before, after)).toEqual([]);
  });

  it('reports a derivation change only for the call whose sample changed the outcome', () => {
    const before = createRehearsablePaymentModel();
    const payment = before.stories[0]!;
    const sign = evidenceScene(payment).steps[0]!;
    sign.expect = { '$.total_minor_units': 200 };
    payment.scenes[0]!.steps = [sign];
    before.rules.find((rule) => rule.kind === 'derivation')!.expression = '200';
    before.stories.push({
      type: 'story',
      id: 'split',
      title: '分期',
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: '采购',
          steps: [
            {
              kind: 'reference',
              id: 'deposit',
              storyRef: payment.id,
              bindings: {},
            },
            {
              kind: 'reference',
              id: 'balance',
              storyRef: payment.id,
              bindings: {},
              overrides: {
                steps: { sign: { values: { quantity: 5, id: 'contract-18' } } },
              },
            },
          ],
        },
      ],
    });
    const after = structuredClone(before);
    after.rules.find((rule) => rule.kind === 'derivation')!.expression =
      'contract.quantity * 100';
    expect(detectStoryDrift(before, after)).toMatchObject([
      {
        storyId: 'split',
        stepId: 'balance#sign',
        summary: expect.stringContaining('total_minor_units'),
      },
    ]);
  });

  it.each(['basedOn', 'pathParameters', 'both'] as const)(
    'locates a removed reference supporting an authored %s dependency',
    (dependency) => {
      const { before, after } = setup();
      if (dependency !== 'basedOn') {
        for (const model of [before, after]) {
          const confirm = evidenceScene(model.stories[0]).steps[2];
          if (dependency === 'pathParameters') confirm.basedOn = [];
          confirm.pathParameters = {
            requestId: { stepRef: 'payment#request', jsonpath: '$.id' },
          };
        }
      }
      after.relationships = after.relationships.filter(
        (edge) => edge.id !== 'relation.confirmation-references-request',
      );
      expect(detectStoryDrift(before, after)).toMatchObject([
        {
          stepId: 'confirm',
          reason: 'rule_or_schema_invalid',
          summary: expect.stringContaining('request'),
        },
      ]);
      after.relationships.push(
        before.relationships.find(
          ({ id }) => id === 'relation.confirmation-references-request',
        )!,
      );
      expect(detectStoryDrift(before, after)).toEqual([]);
    },
  );
});
