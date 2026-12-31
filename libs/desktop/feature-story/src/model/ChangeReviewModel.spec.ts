import type { StoryReadinessReport } from '@evidence/acceptance-compiler';
import {
  applyStoryCatalog,
  storyExecutionIndex,
  upsertStoryComposition,
} from '@evidence/model-core';
import {
  catalogIds,
  createCatalogModel,
  createRehearsablePaymentModel,
  issueScene,
} from '@evidence/model-core/testing';
import { describe, expect, it } from 'vitest';
import { reviewModelChanges } from './ChangeReviewModel';
import { reviewRehearsals } from './ChangeReviewRehearsal';

const failure = {
  storyId: 'payment',
  stepId: 'sign',
  stepSequence: 1,
  entityId: 'contract',
  kind: 'rule_failure',
  category: 'modeling',
  message: '总金额与演练预期不符',
  ruleFailure: { ruleId: 'rule.contract-total' },
} as const;

function readiness(
  status: 'compiled' | 'frontier' | 'waiting_upstream',
): StoryReadinessReport {
  const compiled = status === 'compiled';
  return {
    storyId: 'payment',
    totalSteps: 1,
    compiledPrefixLength: Number(compiled),
    modelingReadyPrefixLength: Number(compiled),
    fullyReady: compiled,
    steps: [
      {
        stepKey: 'payment#sign',
        stepId: 'sign',
        stepSequence: 1,
        status,
        ownGaps: status === 'frontier' ? [failure] : [],
      },
    ],
  };
}

describe('change review across model snapshots', () => {
  it('follows a removed rule through its historical object, story and journey dependencies', () => {
    const before = createRehearsablePaymentModel();
    upsertStoryComposition(before, {
      type: 'journey',
      id: 'payment-journey',
      title: '完整付款',
      rootStoryId: 'payment',
      prerequisiteBindings: [],
      roleBindings: [],
    });
    const after = structuredClone(before);
    after.rules = after.rules.filter(({ id }) => id !== 'rule.contract-total');
    const impact = reviewModelChanges(before, after);
    expect(impact.find(({ id }) => id === 'rule.contract-total')?.change).toBe(
      'removed',
    );
    const journey = impact.find(({ id }) => id === 'payment-journey');
    expect(journey).toMatchObject({
      kind: 'business_story',
      change: 'affected',
    });
    expect(journey?.reason?.map(({ id }) => id)).toEqual([
      'rule.contract-total',
      storyExecutionIndex(before).issueStories[0]!.steps[0]!.workObjectRef,
      'payment',
    ]);
  });

  it('attributes changes in inline operations only to the authored story', () => {
    const revision = (activity: string) => {
      const model = createCatalogModel();
      applyStoryCatalog(model, [
        {
          type: 'story',
          id: 'publish',
          title: '登记出版单位',
          inputs: {},
          scenes: [
            {
              id: 'registration',
              title: '登记',
              steps: [
                { kind: 'narrative', id: 'note', text: '准备资料' },
                {
                  kind: 'operation',
                  id: 'add',
                  actorRef: catalogIds.ops,
                  activity,
                  objectRef: catalogIds.publisher,
                  operation: { action: 'create' },
                },
              ],
            },
          ],
        },
      ]);
      return model;
    };
    const before = revision('添加出版社');
    const after = revision('登记出版社');
    const impact = reviewModelChanges(before, after);
    expect(impact).toMatchObject([{ id: 'publish', change: 'modified' }]);
    expect(reviewRehearsals(before, after, impact, undefined)).toMatchObject([
      { id: 'publish' },
    ]);
  });

  it('keeps issued facts and reads together and propagates changes to linked scenes', () => {
    const before = createRehearsablePaymentModel();
    const payment = before.stories[0]!;
    const sign = issueScene(payment).steps[0]!;
    payment.scenes[0]!.steps.push({
      kind: 'operation',
      id: 'lookup',
      operation: { action: 'read', cardinality: 'one' },
      activity: '核对签约',
      objectRef: sign.objectRef,
      actorRef: sign.actorRef,
      scope: 'authorized',
      targetRef: sign.id,
      queryParams: { detail: false },
    });
    before.stories.push({
      type: 'story',
      id: 'purchase',
      title: '采购结算',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        {
          id: 'closing',
          title: '付款',
          steps: [
            {
              kind: 'reference',
              id: 'settle',
              storyRef: payment.id,
              bindings: {},
            },
          ],
        },
      ],
    });
    const after = structuredClone(before);
    const steps = after.stories[0]!.scenes[0]!.steps;
    const first = steps[0]!;
    const last = steps.at(-1)!;
    if (!('values' in first) || !('queryParams' in last))
      throw new Error('Expected signing and lookup operations');
    first.values!.quantity = 3;
    last.queryParams = { detail: true };
    const impact = reviewModelChanges(before, after);
    expect(impact).toMatchObject([
      { kind: 'fulfillment_story', id: 'payment', change: 'modified' },
      { kind: 'business_story', id: 'purchase', change: 'affected' },
    ]);
    const [review, business] = reviewRehearsals(
      before,
      after,
      impact,
      undefined,
    );
    expect(business?.fields).toContainEqual(
      expect.objectContaining({
        ref: 'purchase/settle#lookup',
        label: expect.stringContaining('付款 · 第 4 步 · 读操作'),
      }),
    );
    expect(
      review?.fields.find(({ ref }) => ref === 'payment#sign')?.fields,
    ).toContainEqual(
      expect.objectContaining({ field: 'quantity', before: 2, after: 3 }),
    );
    expect(
      review?.fields.find(({ ref }) => ref === 'payment#lookup'),
    ).toMatchObject({
      label: expect.stringContaining('第 4 步 · 读操作（详情）'),
      fields: [
        {
          label: '查询参数',
          before: { detail: false },
          after: { detail: true },
        },
      ],
    });
  });

  it.each([
    ['compiled', 'frontier', 'new'],
    ['frontier', 'frontier', 'persistent'],
    ['frontier', 'compiled', 'cleared'],
    ['frontier', 'waiting_upstream', 'baseline-only'],
    ['waiting_upstream', 'frontier', 'current-only'],
  ] as const)(
    'classifies a failure when the step moves from %s to %s',
    (before, after, status) => {
      const model = createRehearsablePaymentModel();
      const [review] = reviewRehearsals(model, model, [], {
        readiness: {
          before: { kind: 'ready', flows: [readiness(before)] },
          after: { kind: 'ready', flows: [readiness(after)] },
        },
        contract: { kind: 'unavailable', message: '无契约' },
      });
      expect(review?.failures).toMatchObject([{ status, gap: failure }]);
    },
  );
});
