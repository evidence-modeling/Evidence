import { describe, expect, it } from 'vitest';
import {
  createFinanceReplayFixture,
  createPaymentSource,
  issueScene,
  createProcurementModel,
} from '../testing/modelFixture.js';
import { sliceDocumentByContext } from './contextSlice.js';

describe('sliceDocumentByContext', () => {
  it('scopes every top-level collection and keeps whole stories relevant to the context', () => {
    const model = createProcurementModel();
    const [procurement, catalogue] = model.manifest.entryContextRefs;
    const payment = createPaymentSource();
    const scene = issueScene(payment);
    const [sign, request] = scene.steps;
    const product = model.entities.find(({ key }) => key === 'thing.product')!;
    const buyerAgent = model.entities.find(
      ({ key }) => key === 'party.buyer-agent',
    )!;
    const catalogueStep = {
      ...sign,
      actorRef: buyerAgent.id,
      targetActorRef: undefined,
      objectRef: product.id,
    };
    const crossing = {
      ...payment,
      id: 'crossing',
      contextRef: catalogue,
      scenes: [
        { ...scene, steps: [catalogueStep] },
        { id: 'request', title: '申请', steps: [request] },
      ],
    };
    model.stories = [
      payment,
      {
        ...payment,
        id: 'catalogue',
        contextRef: catalogue,
        scenes: [{ ...scene, steps: [catalogueStep] }],
      },
      crossing,
      {
        ...payment,
        id: 'target-only',
        contextRef: catalogue,
        scenes: [
          {
            ...scene,
            steps: [{ ...catalogueStep, targetActorRef: sign.actorRef }],
          },
        ],
      },
      {
        ...payment,
        id: 'primary-only',
        scenes: [{ ...scene, steps: [catalogueStep] }],
      },
    ];
    model.relationships.push({
      ...model.relationships[0],
      id: 'relation.catalogue',
      sourceRef: buyerAgent.id,
      targetRef: product.id,
    });
    model.rules.push({
      ...model.rules[0],
      id: 'rule.catalogue',
      contextRef: catalogue,
    });

    const slice = sliceDocumentByContext(model, { contextRef: procurement });
    const collections = {
      entities: slice.entities.map(({ key }) => key),
      relationships: slice.relationships.map(({ id }) => id),
      rules: slice.rules.map(({ id }) => id),
      stories: slice.stories.map(({ id }) => id),
    } satisfies {
      [Key in keyof typeof slice as (typeof slice)[Key] extends unknown[]
        ? Key
        : never]: unknown[];
    };
    expect(collections).toEqual({
      entities: [
        'context.procurement',
        'contract.procurement',
        'role.buyer',
        'role.seller',
        'request.payment',
        'confirmation.payment',
        'evidence.bank-slip',
        'role.catalogue-item',
      ],
      relationships: [
        'relation.request-references-contract',
        'relation.confirmation-references-request',
        'relation.slip-references-request',
      ],
      rules: ['rule.payment-completed', 'rule.contract-total'],
      stories: ['payment', 'crossing', 'target-only', 'primary-only'],
    });
    expect(slice.stories[1]).toEqual(crossing);
    expect(slice.manifest).toBe(model.manifest);
  });

  it('retains the authored caller and its occurrence overrides, not private execution instances', () => {
    const model = createProcurementModel();
    const payment = createPaymentSource();
    model.stories = [
      {
        type: 'story',
        id: 'installments',
        title: '分期付款',
        inputs: {},
        scenes: [
          {
            id: 'deposit',
            title: '预付款',
            steps: [
              { kind: 'narrative', id: 'terms', text: '先支付定金。' },
              {
                kind: 'reference',
                id: 'first',
                storyRef: payment.id,
                bindings: {},
                overrides: {
                  steps: { request: { values: { requested_minor_units: 50 } } },
                },
              },
            ],
          },
        ],
      },
      payment,
      {
        type: 'story',
        id: 'unrelated',
        title: '未分配',
        inputs: {},
        scenes: [
          {
            id: 'other',
            title: '未分配',
            steps: [{ kind: 'narrative', id: 'other', text: '未分配。' }],
          },
        ],
      },
    ];
    const slice = sliceDocumentByContext(model, {
      contextRef: payment.contextRef,
    });
    expect(slice.stories).toEqual([model.stories[0], payment]);
    expect(slice.stories[0]).toBe(model.stories[0]);
  });

  it('lets callers omit rules and stories independently, even without a context', () => {
    const { model } = createFinanceReplayFixture('shared');
    expect(sliceDocumentByContext(model)).toBe(model);
    expect(sliceDocumentByContext(model, { includeStories: false })).toEqual({
      ...model,
      stories: [],
    });
    expect(sliceDocumentByContext(model, { includeRules: false })).toEqual({
      ...model,
      rules: [],
    });
    expect(
      sliceDocumentByContext(model, {
        contextRef: model.manifest.entryContextRefs[0],
        includeStories: false,
        includeRules: false,
      }),
    ).toMatchObject({ rules: [], stories: [] });
  });

  // Regression for 034ffa4d7. A single matching reference retains the entire story.
  it('retains exactly the stories that touch the selected context', () => {
    const model = createProcurementModel();
    const [localContext, otherContext] = model.manifest.entryContextRefs;
    const local = model.entities.find(({ key }) => key === 'role.buyer')!.id;
    const other = model.entities.find(
      ({ key }) => key === 'party.buyer-agent',
    )!.id;
    for (let matches = 0; matches < 16; matches++) {
      const story = createPaymentSource();
      story.contextRef = matches & 1 ? localContext : otherContext;
      const scene = issueScene(story);
      const [sign, request] = scene.steps;
      scene.steps = [
        {
          ...sign,
          actorRef: other,
          objectRef: other,
          targetActorRef: undefined,
        },
        {
          ...request,
          actorRef: matches & 2 ? local : other,
          objectRef: matches & 4 ? local : other,
          targetActorRef: matches & 8 ? local : undefined,
        },
      ];
      model.stories = [story];
      const slice = sliceDocumentByContext(model, { contextRef: localContext });
      expect(slice.stories, `matching references: ${matches}`).toEqual(
        matches ? [story] : [],
      );
      if (matches) expect(slice.stories[0]).toBe(story);
    }
  });
});
