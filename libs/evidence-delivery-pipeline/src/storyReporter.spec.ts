import { expect, it } from 'vitest';
import type { BusinessStoryProjection } from '@evidence/model-core';
import { renderStoryReport } from './storyReporter.js';
import type { StoryReport } from './storyReferences.js';

const stories: BusinessStoryProjection[] = [
  {
    source: 'authored',
    prefixProgress: { compiledCount: 2, totalCount: 2 },
    gapSlots: [],
    flowId: 'payment',
    storyTitle: '采购结算',
    storySummary: '从合同到结算',
    businessGoal: '核对支付',
    scenes: [
      {
        storyId: 'payment',
        stepId: 'request',
        origin: 'local',
        localStepIndex: 1,
        stepIndex: 2,
        stepHash: 'internal-hash',
        timing: {
          rawIso: '2026-04-01T10:00:00Z',
          displayDate: '2026年4月1日 10:00 UTC',
        },
        activity: {
          actor: {
            roleId: 'seller',
            roleLabel: '卖方',
            parties: [{ partyId: 'company-a', partyLabel: '甲公司' }],
          },
          recipient: {
            roleId: 'buyer',
            roleLabel: '买方',
            parties: [{ partyId: 'company-b', partyLabel: '乙公司' }],
          },
          verb: '提交',
          actionPhrase: '提交《付款申请》',
          workObject: {
            entityId: '186b3e07-8be8-5cea-ad93-f899c416d066',
            entityLabel: '付款申请',
            entityKind: 'fulfillment_request',
            playedRoles: [{ roleId: 'invoice', roleLabel: '账单' }],
          },
        },
        narrative: {
          headline: '卖方提交《付款申请》',
          prose: '依据已签署的合同。\n\n提交给买方。',
          status: 'recorded',
        },
        prerequisites: [
          {
            previousStepIndex: 1,
            previousLocalIndex: 1,
            fromActorLabel: '卖方',
            workObjectLabel: '合同',
            businessSummary: '卖方签署《采购合同》',
          },
        ],
        documentCard: {
          title: '付款申请',
          statusLabel: '已提交',
          isBreach: false,
          systemFields: [
            {
              name: 'amount',
              label: '金额',
              value: '¥500.00',
              origin: 'derived',
              explanation: '按约定单价计算',
            },
          ],
          submittedFields: [
            {
              name: 'memo',
              origin: 'submitted',
              label: '备注',
              value: '<script>x</script> | [链接](https://example.com)',
            },
          ],
        },
        expectation: {
          assignedToRoleLabel: '买方',
          deadlineNotice: '于4月3日前',
          expectedWorkObject: '支付确认',
          isControlGap: true,
        },
      },
    ],
  },
];

const story: StoryReport = {
  type: 'business_story',
  id: 'checkout',
  title: '采购结算',
  inputs: {},
  provenance: 'simulation',
  draft: false,
  scenes: [
    {
      kind: 'fulfillment',
      id: 'pay',
      title: '付款',
      sectionId: 'payment',
      storyRef: 'payment',
      bindings: {},
    },
  ],
  replay: {
    storyId: 'checkout',
    status: 'passed',
    observation: 'simulation',
    passed: true,
    gaps: [],
    results: [],
    steps: [
      {
        ref: 'payment#request',
        sceneId: 'pay',
        stepId: 'request',
        receipt: { ...stories[0]!.scenes[0]!, provenance: 'simulation' },
      },
    ],
  },
};

it('renders a causal storyboard with real paragraphs and safely escaped model values', () => {
  const result = renderStoryReport([story], { markdown: true, system: false });
  expect(result).toContain('离线回放：通过（模拟，未请求服务）');
  expect(result).toContain('卖方（甲公司） → 买方（乙公司）');
  expect(result).toContain('单据：付款申请（扮演：账单）');
  expect(result).toContain('#### 1. 卖方提交《付款申请》');
  expect(result).toContain('承接第 1 步：卖方签署《采购合同》');
  expect(result).toContain('依据已签署的合同。\n\n提交给买方。');
  expect(result).toContain('金额：¥500\\.00（按约定单价计算）');
  expect(result).toContain('协同闭环待补');
  expect(result).toContain('于4月3日前');
  expect(result).toContain('&lt;script&gt;');
  expect(result).toContain('\\[链接\\]');
  expect(result).not.toMatch(/<script>|internal-hash|request\.payment|\| ---/u);
});

it('keeps explicit simulation labels on money and timing in story exports', () => {
  for (const markdown of [true, false]) {
    const text = renderStoryReport([story], {
      compact: true,
      markdown,
      system: false,
    });
    expect(text.match(/.*含模拟样例/u)?.[0]).toContain('采购结算');
    expect(text).toContain('买方（乙公司） · 模拟样例');
    expect(text).toContain('¥500');
  }
});

it('keeps the causal rails and commercial values in compact text, without adding color to plain output', () => {
  const plain = renderStoryReport([story], {
    compact: true,
    markdown: false,
    system: false,
  });
  expect(plain).toContain('卖方（甲公司） → 买方（乙公司）');
  expect(plain).toContain('单据：付款申请（扮演：账单）');
  expect(plain).toContain('承接第 1 步：卖方签署《采购合同》');
  expect(plain).toContain('金额：¥500.00');
  expect(plain).toContain('备注：');
  expect(plain).toContain('协同闭环待补');
  expect(plain).not.toContain('提交给买方。');
  expect(plain).not.toContain('\u001b');
  expect(
    renderStoryReport([story], { markdown: false, system: false, color: true }),
  ).toContain('\u001b');
  expect(renderStoryReport([], { markdown: true, system: false })).toContain(
    '尚无业务故事',
  );
});
