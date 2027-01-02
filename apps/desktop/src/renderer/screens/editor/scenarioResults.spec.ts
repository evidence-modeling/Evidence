import { expect, it } from 'vitest';
import { createDomainGraph, resolveStoryTraces } from '@evidence/model-core';
import {
  createRehearsablePaymentModel,
  evidenceScene,
} from '@evidence/model-core/testing';
import type { ComparisonCase } from '@evidence/desktop-contracts/discussions';
import {
  caseResult,
  changedScenarioOutput,
  expectationsConflict,
  scenarioInputIdentity,
  scenarioSummary,
  sharedScenarioCalls,
} from './scenarioResults';

it('keeps the original inputs when a derived amount changes, while detecting changes to the actual case', () => {
  const document = createRehearsablePaymentModel();
  const steps = evidenceScene(document.stories[0]!).steps;
  const snapshot = () => {
    const flow = resolveStoryTraces(
      document,
      undefined,
      createDomainGraph(document),
    ).find(({ flowId }) => flowId === 'payment')!;
    return {
      trace: flow.steps[0]!,
      identity: scenarioInputIdentity(flow, flow.steps[0]!.ref),
    };
  };
  const before = snapshot();
  const rule = document.rules.find(({ id }) => id === 'rule.contract-total')!;
  rule.expression = 'contract.quantity * 90';
  const after = snapshot();
  expect(before.trace.values.total_minor_units).toBe(200);
  expect(after.trace.values.total_minor_units).toBe(180);
  expect(after.identity).toBe(before.identity);
  steps[0]!.values.quantity = 3;
  expect(snapshot().identity).not.toBe(before.identity);
});

it('does not present input echoes or another output as a change to the selected commission', () => {
  const ref = { id: 'A/A#contract' };
  const contractOnly = [
    { ref, field: 'input.quantity' },
    { ref, field: 'values.quantity' },
  ];
  expect(changedScenarioOutput(contractOnly)).toBe(false);
  expect(
    changedScenarioOutput(contractOnly, { id: ref.id, field: 'quantity' }),
  ).toBe(false);
  const anotherOutput = [
    ...contractOnly,
    { ref, field: 'values.contractAmount' },
  ];
  expect(changedScenarioOutput(anotherOutput)).toBe(true);
  expect(
    changedScenarioOutput(anotherOutput, {
      id: 'A/A#receipt',
      field: 'commission',
    }),
  ).toBe(false);
  expect(scenarioSummary({ passed: true, gaps: [] }, false)).toBe(
    '此次演练输出没有变化',
  );
});

it('reports a matched occurrence regression, not another same-amount occurrence or an expectation in another period or currency', () => {
  const item: ComparisonCase = {
    id: 'A',
    baseStoryId: 'A',
    storyId: 'A',
    stepRef: 'right#receipt',
    entityId: 'receipt',
    field: 'commission',
    valueType: 'int',
    inputIdentity: 'case-A',
    sourceDigest: 'saved-source',
    inputSource: '已存凭证',
    attribution: '结算记录',
    subject: '新签 A',
    period: '2026-01',
    currency: 'CNY',
    unit: '元',
    trigger: '实收',
    completion: '结算单',
    revision: 1,
    use: 'regression',
    expected: 3000,
    recordedAt: '2026-01-01T10:00:00Z',
  };
  const run = {
    status: 'ok',
    mode: 'replay',
    base: { revision: 2, digest: 'abc' },
    verificationStatus: 'passed',
    passed: true,
    totalCount: 2,
    compiledCount: 2,
    data: { steps: [] },
    gaps: [],
    sources: [
      {
        ref: { kind: 'step', id: 'A/left#receipt' },
        field: 'values.commission',
        value: 3000,
      },
      {
        ref: { kind: 'step', id: 'A/right#receipt' },
        field: 'values.commission',
        value: 2400,
      },
    ],
  } as const;
  expect(
    caseResult(
      { ...run, data: { steps: [] }, gaps: [], sources: [...run.sources] },
      item,
    ),
  ).toEqual({ label: '回归不符', actual: 2400 });
  const alternative = { ...item, id: 'other', expected: 2400 };
  expect(expectationsConflict(item, alternative)).toBe(true);
  expect(
    expectationsConflict(item, { ...alternative, period: '2026-02' }),
  ).toBe(false);
  expect(expectationsConflict(item, { ...alternative, currency: 'USD' })).toBe(
    false,
  );
  expect(
    expectationsConflict(item, { ...alternative, subject: '新签 B' }),
  ).toBe(false);
  const document = createRehearsablePaymentModel();
  const flow = resolveStoryTraces(document).find(
    ({ flowId }) => flowId === 'payment',
  )!;
  const a = {
    ...flow.steps[0]!,
    entityId: item.entityId,
    ref: 'right#receipt',
    storyId: 'receipt-template',
    stepId: 'receipt',
  };
  const callStack = [
    { parentStoryId: 'batch', slotStepId: 'repeat', roleEntityRef: 'role' },
  ];
  const flows = [
    { ...flow, flowId: 'A', steps: [a] },
    {
      ...flow,
      flowId: 'batch',
      steps: [
        { ...a, callStack, ref: 'first/right#receipt' },
        { ...a, callStack, ref: 'second/right#receipt' },
        {
          ...a,
          storyId: 'different-template',
          callStack,
          ref: 'third/right#receipt',
        },
      ],
    },
  ];
  expect(
    sharedScenarioCalls(flows, [item]).map(({ step }) => step.ref),
  ).toEqual(['first/right#receipt', 'second/right#receipt']);
});
