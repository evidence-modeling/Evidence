import { fireEvent, render, screen, within } from '@testing-library/react';
import type {
  ModelingRef,
  ModelingSourceLocation,
} from '@evidence/protocol/modeling';
import { expect, it, vi } from 'vitest';
import { Changes, ModelingEvidence } from './ModelingEvidence';
import { ModelingActivity } from './ModelingTimeline';
import { modelingDecisions, modelingReceipts } from './modelingReceipts';
import type {
  ModelingConversationState,
  ModelingTurn as Turn,
} from './useModelingConversation';

type Chat = ModelingConversationState;
const taskId = 'test-task';
const flowId = 'subscription';
const payment: ModelingRef = { kind: 'step', id: 'payment' };
const delivery: ModelingRef = { kind: 'step', id: 'delivery' };
const paymentLocation: Extract<ModelingSourceLocation, { kind: 'step' }> = {
  kind: 'step',
  flowId,
  stepRef: `${flowId}#pay`,
  title: '付款确认',
};
const deliveryLocation: Extract<ModelingSourceLocation, { kind: 'step' }> = {
  kind: 'step',
  flowId,
  stepRef: `${flowId}#deliver`,
  title: '开通阅读',
};

function envelope(sequence: number, revision: number, digest = 'a'.repeat(64)) {
  return {
    version: 1 as const,
    taskId,
    turnId: 'test-turn',
    sequence,
    base: { revision, digest },
  };
}

function preview(
  sequence: number,
  revision: number,
  operationId: string,
  title: string,
): Turn['previews'][number] {
  const pay = {
    id: 'pay',
    sequence: 3,
    activity: '付款',
    actorRef: 'actor-internal-id',
  };
  return {
    ...envelope(sequence, revision),
    kind: 'draft.checked',
    operationId,
    diff: [
      {
        kind: 'updated',
        ref: { kind: 'story', id: 'story-handle' },
        field: 'steps',
        before: [{ ...pay, values: { payment_method: '余额支付' } }],
        after: [{ ...pay, values: { payment_method: title } }],
      },
    ],
    impact: [{ ref: payment, summary: `付款凭证 · ${title}` }],
    gaps: [],
    requiredApprovals: [],
  };
}

function commit(
  sequence: number,
  revision: number,
  operationId: string,
): Turn['commits'][number] {
  return {
    ...envelope(sequence, revision),
    kind: 'model.committed',
    operationId,
    checkpoint: { kind: 'checkpoint', id: `checkpoint-${revision}` },
    changes: [payment],
    locations: { [payment.id]: paymentLocation },
    checks: [],
  };
}

function setup(overrides: Partial<Turn>, currentTask = taskId) {
  const { activities = [], blocked, finished } = overrides;
  const decisions = modelingDecisions(
    [
      ...activities,
      ...(blocked ? [blocked] : []),
      ...(finished ? [finished] : []),
    ].sort((a, b) => a.sequence - b.sequence),
  );
  const turn: Turn = {
    activities: [],
    blocked: undefined,
    blockers: decisions.pending,
    decisions,
    response: undefined,
    answer: undefined,
    finished: undefined,
    commit: undefined,
    preview: undefined,
    rehearsal: undefined,
    commits: [],
    previews: [],
    rehearsals: [],
    sources: [],
    ...overrides,
  };
  const locate = vi.fn<Chat['locate']>();
  const begin = vi.fn<Chat['begin']>();
  const onSourceFilter = vi.fn<Chat['scope']['onSourceFilter']>();
  const sourceAttribute = vi.fn<Chat['scope']['sourceAttribute']>();
  const chat = {
    scope: {
      revision: 11,
      connected: true,
      selection: { flowId },
      storyFiltered: false,
      sourceAttribute,
      stepAttribute: vi.fn(),
      onSourceFilter,
      steps: [
        {
          ref: paymentLocation.stepRef,
          sequence: 3,
          label: '付款确认',
        },
        {
          ref: deliveryLocation.stepRef,
          sequence: 4,
          label: '开通阅读',
        },
      ],
    },
    locate,
    begin,
    task: { id: currentTask, mode: 'W' as const },
    unavailable: false,
  };
  render(
    <>
      {modelingReceipts(turn).map((receipt) => (
        <ModelingEvidence
          key={receipt.sequence}
          chat={chat}
          turn={turn}
          latest
          receipt={receipt}
        />
      ))}
    </>,
  );
  return { locate, begin, onSourceFilter, sourceAttribute };
}

it('keeps each publication’s own diff and replay, with only the live checkpoint undoable', () => {
  const first = commit(2, 10, 'payment-one');
  const current = commit(5, 11, 'payment-two');
  current.changes.push(
    { kind: 'story', id: 'story-handle' },
    { kind: 'story', id: 'subscription-story' },
    { kind: 'story', id: 'payment-story' },
    { kind: 'story', id: 'delivery-story' },
    { kind: 'relationship', id: 'relation-handle' },
  );
  current.storyChanges = { stories: 4, operations: 6 };
  const failure: Turn['rehearsals'][number] = {
    ...envelope(6, 11),
    kind: 'rehearsal.finished',
    mode: 'replay',
    provenance: 'simulation',
    passed: false,
    compiledCount: 3,
    totalCount: 4,
    firstFailure: delivery,
    gaps: [
      { code: 'rehearsal.missing', message: '开通阅读时还没有到账凭证。' },
    ],
    stepLocations: { [delivery.id]: deliveryLocation },
  };
  const source = {
    ref: payment,
    field: 'values.received_amount',
    fieldLabel: '实收金额',
    value: '199 元',
    title: '付款凭证',
    jump: true,
    location: paymentLocation,
  };
  const sourceEvent = {
    ...envelope(7, 11),
    kind: 'source.resolved' as const,
    sources: [source],
  };
  const { locate, begin, onSourceFilter } = setup({
    previews: [
      preview(1, 9, 'payment-one', '银行转账'),
      preview(4, 10, 'payment-two', '扫码支付'),
      preview(8, 11, 'payment-next', '尚未入账'),
    ],
    commits: [first, current],
    rehearsals: [
      {
        ...envelope(3, 10),
        kind: 'rehearsal.finished',
        mode: 'replay',
        passed: true,
        compiledCount: 4,
        totalCount: 4,
        gaps: [],
      },
      failure,
      {
        ...failure,
        ...envelope(9, 11, 'b'.repeat(64)),
        gaps: [
          { code: 'rehearsal.missing', message: '另一基线缺少签收记录。' },
        ],
      },
    ],
    sources: [{ event: sourceEvent, source }],
    finished: {
      ...envelope(10, 11),
      kind: 'task.finished',
      status: 'failed',
      saved: true,
      verified: false,
    },
  });
  const older = within(screen.getByRole('region', { name: '已保存版本 10' }));
  const latest = within(screen.getByRole('region', { name: '已保存版本 11' }));
  expect(older.getByText('模型回放 · 验证通过 · 4/4 步')).toBeVisible();
  expect(older.getByText('模型有新版本，待重新核算。')).toBeVisible();
  expect(older.queryByText(/个故事|个操作/u)).toBeNull();
  expect(latest.getByText('模型回放 · 验证未完成 · 3/4 步')).toBeVisible();
  expect(
    latest.getByText(
      '含模拟样例，不能据此确认实际业务记录。回放不是 HTTP 验收。',
    ),
  ).toBeVisible();
  expect(latest.getByText('开通阅读时还没有到账凭证。')).toBeVisible();
  expect(latest.getByText('变更 4 个故事 · 6 个操作')).toBeVisible();
  expect(latest.getByText('6 个模型对象变更')).not.toBeVisible();
  expect(latest.queryByText('另一基线缺少签收记录。')).not.toBeInTheDocument();
  expect(screen.getByText('另一基线缺少签收记录。')).toBeVisible();
  fireEvent.click(older.getByText('查看差异', { exact: true }));
  fireEvent.click(latest.getByText('查看差异', { exact: true }));
  expect(latest.getByText('6 个模型对象变更')).toBeVisible();
  expect(latest.getByText('其中：1 个步骤、1 条关系')).toBeVisible();
  expect(older.getByText('银行转账', { exact: true })).toBeVisible();
  expect(latest.getByText('扫码支付', { exact: true })).toBeVisible();
  expect(
    older.queryByText('扫码支付', { exact: true }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText(/actor-internal-id|story-handle/),
  ).not.toBeInTheDocument();
  expect(screen.getByText('预检差异 · 未保存')).toBeVisible();
  expect(
    older.queryByRole('button', { name: '撤销本次修改' }),
  ).not.toBeInTheDocument();
  expect(older.queryByRole('button', { name: /^定位/ })).toBeNull();
  expect(older.queryByText('查看回放')).toBeNull();
  fireEvent.click(latest.getByRole('button', { name: '定位第 3 步' }));
  fireEvent.click(latest.getByRole('button', { name: '定位第 4 步' }));
  expect(locate).toHaveBeenNthCalledWith(1, current, payment, 'change');
  expect(locate).toHaveBeenNthCalledWith(2, failure, delivery, 'rehearsal');
  fireEvent.click(latest.getByRole('button', { name: '撤销本次修改' }));
  expect(begin).toHaveBeenCalledExactlyOnceWith({
    kind: 'undo',
    base: current.base,
    checkpoint: current.checkpoint,
  });
  const sources = within(latest.getByRole('region', { name: '来源' }));
  fireEvent.click(sources.getByRole('button', { name: '全部来源（1）' }));
  fireEvent.click(
    sources.getByRole('button', { name: '在故事中仅看相关原件（1/2 步）' }),
  );
  expect(onSourceFilter).toHaveBeenCalledExactlyOnceWith(
    new Set([paymentLocation.stepRef]),
  );
  fireEvent.click(sources.getByRole('button', { name: '付款凭证 · 实收金额' }));
  expect(locate).toHaveBeenNthCalledWith(3, sourceEvent, payment, source.field);
});

it('keeps a combination’s draft, saved checks and replay verdicts separate', () => {
  const draft = preview(1, 10, 'publish', '转账');
  const saved = commit(2, 11, 'publish');
  const composed = {
    kind: 'story' as const,
    composition: true as const,
    title: '订阅与开通',
    totalCount: 2,
    compiledCount: 1,
    passed: false,
  };
  draft.rehearsals = [
    {
      ...composed,
      verificationStatus: 'incomplete',
      gaps: [
        { code: 'execution_failed', message: '缺少金额', introduced: false },
      ],
    },
  ];
  saved.rehearsals = [
    { ...composed, verificationStatus: 'failed' },
    {
      kind: 'story',
      title: '商量订阅',
      verificationStatus: 'narrative_only',
      compiledCount: 0,
      totalCount: 0,
      passed: false,
    },
  ];
  saved.checks = [
    { code: 'rehearsal.replay', passed: false, message: 'execution_failed' },
    { code: 'rehearsal.replay', passed: false, message: 'no_steps' },
  ];
  setup({
    previews: [draft],
    commits: [saved],
    rehearsals: [
      {
        ...envelope(3, 11),
        kind: 'rehearsal.finished',
        mode: 'replay',
        verificationStatus: 'failed',
        passed: false,
        compiledCount: 1,
        totalCount: 2,
        gaps: [{ code: 'execution_failed', message: '实收金额不符' }],
      },
    ],
  });
  const checks = screen.getByRole('list', { name: '保存后验证' });
  expect(checks).toHaveTextContent('组合故事「订阅与开通」 · 验证失败');
  expect(checks).toHaveTextContent('「商量订阅」 · 仅叙述');
  expect(screen.getByRole('region', { name: '演练结果' })).toHaveTextContent(
    '模型回放 · 验证失败 · 1/2 步',
  );
  fireEvent.click(screen.getByText('查看差异'));
  expect(screen.getByRole('list', { name: '预检验证' })).toHaveTextContent(
    '组合故事「订阅与开通」 · 验证未完成',
  );
});

it('never treats zero coverage or a retained incomplete run as a pass', () => {
  const run = {
    kind: 'rehearsal.finished' as const,
    mode: 'replay' as const,
    passed: true,
    compiledCount: 0,
    totalCount: 0,
    gaps: [],
  };
  setup({
    rehearsals: [
      { ...run, ...envelope(1, 11) },
      { ...run, ...envelope(2, 11), totalCount: 2, compiledCount: 1 },
      {
        ...run,
        ...envelope(3, 11),
        passed: false,
        gaps: [{ code: 'no_steps', message: '只有叙述。' }],
      },
    ],
  });
  expect(screen.queryByText(/验证通过|验证失败|0\/0 步/)).toBeNull();
  expect(screen.getAllByText(/验证未完成/)).toHaveLength(2);
  expect(screen.getByText('模型回放 · 仅叙述')).toBeVisible();
});

it('does not infer a failed replay from a legacy save check', () => {
  const saved = commit(2, 11, 'save-with-checks');
  saved.storyChanges = { stories: 1, operations: 0 };
  saved.checks = [
    { code: 'persistence.reread', passed: true },
    { code: 'rehearsal.replay', passed: false },
  ];
  setup({ commits: [saved] });
  expect(screen.getByText('已保存版本 11')).toBeVisible();
  expect(screen.getByText('变更 1 个故事')).toBeVisible();
  expect(screen.queryByText(/个操作|模型回放/u)).toBeNull();
  expect(screen.getByText('保存后 · 验证未完成')).toBeVisible();
  expect(screen.queryByText(/验证失败|验证通过/)).toBeNull();
  fireEvent.click(screen.getByText('查看已保存变更'));
  expect(screen.getByRole('list', { name: '保存后检查' })).toHaveTextContent(
    '保存检查 · 受影响故事演练：未通过',
  );
});

it.each([
  ['replay.denied', 'scope.denied', '当前权限不允许回放。'],
  ['replay.stale', 'baseline.changed', '模型版本已变化，未能回放。'],
  ['replay.denied', 'replay.cancelled', '回放已取消，未取得回放结果。'],
  ['replay.denied', 'replay.failed', '未能取得模型回放结果。'],
])(
  'does not report an unexecuted replay as a failed model check (%s, %s)',
  (code, message, explanation) => {
    const saved = commit(1, 11, 'save-before-replay');
    saved.checks = [{ code: 'persistence.reread', passed: true }];
    setup({
      commits: [saved],
      rehearsals: [
        {
          ...envelope(2, 11),
          kind: 'rehearsal.finished',
          mode: 'replay',
          passed: false,
          compiledCount: 0,
          totalCount: 0,
          gaps: [{ code, message }],
        },
      ],
    });
    const receipt = within(
      screen.getByRole('region', { name: '已保存版本 11' }),
    );
    const replay = within(receipt.getByRole('region', { name: '演练结果' }));
    expect(replay.getByText('模型回放未执行 · 验证未完成')).toBeVisible();
    expect(
      replay.getByText(`${explanation}已有的保存回执仍然有效。`),
    ).toBeVisible();
    expect(replay.queryByText(/验证失败|0\/0 步/u)).not.toBeInTheDocument();
    expect(replay.getByText(code)).not.toBeVisible();
    expect(replay.getByText(`· ${message}`)).not.toBeVisible();
    fireEvent.click(replay.getByText('查看技术详情'));
    expect(replay.getByText(code)).toBeVisible();
    expect(replay.getByText(`· ${message}`)).toBeVisible();
    expect(receipt.getByRole('button', { name: '撤销本次修改' })).toBeVisible();
  },
);

it('shows an observed 403 even when the simulation passed its negative example', () => {
  setup({
    rehearsals: [
      {
        ...envelope(1, 11),
        kind: 'rehearsal.finished',
        mode: 'replay',
        provenance: 'simulation',
        passed: true,
        compiledCount: 1,
        totalCount: 1,
        gaps: [],
        reads: [
          {
            ref: delivery,
            read: {
              actor: 'reader-1',
              role: '订阅人',
              resource: '影片',
              scope: 'authorized',
              target: 'video-1',
              entitlement: 'right-1',
              result: {
                kind: 'rejected',
                status: 403,
                code: 'role.forbidden',
                reason: 'policy',
              },
            },
          },
        ],
      },
    ],
  });
  const result = within(screen.getByRole('region', { name: '演练结果' }));
  fireEvent.click(result.getByText('读取核验（1）'));
  expect(result.getByText('影片 · 拒绝 403 · role.forbidden')).toBeVisible();
  expect(result.getByText('操作授权或实例条件未通过')).toBeVisible();
  expect(result.getByText('权益 · right-1')).toBeVisible();
  expect(result.queryByText(/允许读取/)).toBeNull();
});

it('keeps a simulated what-if separate from model replay and from saving', () => {
  setup({
    rehearsals: [
      {
        ...envelope(1, 11),
        kind: 'rehearsal.finished',
        mode: 'what_if',
        provenance: 'simulation',
        passed: false,
        compiledCount: 1,
        totalCount: 2,
        gaps: [{ code: 'missing_evidence', message: '缺少签收凭证。' }],
      },
    ],
  });
  const result = within(screen.getByRole('region', { name: '演练结果' }));
  expect(
    result.getByText('假设推演 · 不写回模型 · 缺少演练所需的凭证 · 1/2 步'),
  ).toBeVisible();
  expect(
    result.getByText('含模拟样例，不能据此确认实际业务记录。'),
  ).toBeVisible();
  expect(result.queryByText(/模型回放|HTTP 验收/u)).not.toBeInTheDocument();
  expect(screen.queryByText(/已保存版本/u)).not.toBeInTheDocument();
  expect(result.queryByRole('button', { name: /退出推演/u })).toBeNull();
});

it('localizes a timestamp source and keeps its raw value and citation available', () => {
  const value = '2026-06-01T10:16:00+08:00';
  const source = {
    ref: payment,
    field: 'values.paid_when',
    fieldLabel: '付款时间',
    valueType: 'timestamp',
    title: '付款凭证',
    value,
    jump: true,
    location: paymentLocation,
  };
  const text = {
    ...source,
    field: 'values.identifier',
    fieldLabel: '业务编号',
    valueType: 'string',
  };
  const event = {
    ...envelope(1, 11),
    kind: 'source.resolved' as const,
    sources: [source, text],
  };
  const { locate } = setup({
    sources: [
      { event, source, citation: 1 },
      { event, source: text, citation: 2 },
    ],
  });
  fireEvent.click(screen.getByRole('button', { name: '全部来源（2）' }));
  const date = screen.getByText('2026年6月1日 10:16（UTC+08:00）');
  expect(date).toHaveAttribute('datetime', value);
  const raw = screen.getByText('查看原值');
  const original = within(raw.closest('details')!).getByText(value);
  expect(original).not.toBeVisible();
  expect(
    screen.getAllByText(value).find((node) => node !== original),
  ).toBeVisible();
  fireEvent.click(raw);
  expect(original).toBeVisible();
  fireEvent.click(
    screen.getByRole('button', { name: '[1] 付款凭证 · 付款时间' }),
  );
  expect(locate).toHaveBeenCalledExactlyOnceWith(event, payment, source.field);
});

it('resolves the same field key independently for each work object without assuming a business domain', () => {
  const step = (workObjectRef: string, sequence: number, quantity: number) => ({
    id: `stage-${sequence}`,
    sequence,
    workObjectRef,
    values: { quantity },
  });
  const before = [step('lab', 1, 2), step('land', 2, 4), step('other', 3, 7)];
  const after = [step('lab', 1, 3), step('land', 2, 5), step('other', 3, 8)];
  render(
    <Changes
      diff={[
        {
          ref: { kind: 'story', id: 'story' },
          kind: 'updated',
          field: 'steps',
          before,
          after,
        },
      ]}
      impact={[]}
      stepAttribute={(entity, name) =>
        entity === 'other'
          ? undefined
          : {
              name,
              label: entity === 'lab' ? '样本管数' : '地块面积',
              meaning: entity === 'lab' ? '试管计数' : '使用面积',
              valueType: 'int',
              required: true,
              keyData: false,
            }
      }
    />,
  );
  const difference = screen.getByRole('list', { name: '差异' });
  expect(difference).toHaveTextContent('样本管数');
  expect(difference).toHaveTextContent('地块面积');
  expect(difference).toHaveTextContent('quantity');
  expect(difference).not.toHaveTextContent('数量');
});
it('shows archived source evidence read-only even at the current revision', () => {
  const source = {
    ref: payment,
    field: 'values.received_amount',
    fieldLabel: '实收金额',
    value: '199 元',
    title: '付款凭证',
    jump: true,
    location: paymentLocation,
  };
  const event = {
    ...envelope(2, 11),
    kind: 'source.resolved' as const,
    sources: [source],
  };
  const { locate, onSourceFilter, sourceAttribute } = setup(
    { commits: [commit(1, 11, 'old-task')], sources: [{ event, source }] },
    'different-task',
  );
  const receipt = within(screen.getByRole('region', { name: '已保存版本 11' }));
  const sources = within(receipt.getByRole('region', { name: '来源' }));
  fireEvent.click(sources.getByRole('button', { name: '全部来源（1）' }));
  expect(sources.getByText('199 元')).toBeVisible();
  expect(sources.getByText('付款凭证 · 实收金额')).toBeVisible();
  expect(sources.queryByRole('button', { name: /实收金额/ })).toBeNull();
  expect(sources.queryByRole('checkbox')).toBeNull();
  expect(
    sources.queryByRole('button', { name: /相关原件/ }),
  ).not.toBeInTheDocument();
  expect(receipt.queryByRole('button', { name: /^定位/ })).toBeNull();
  expect(
    receipt.queryByRole('button', { name: '撤销本次修改' }),
  ).not.toBeInTheDocument();
  expect(locate).not.toHaveBeenCalled();
  expect(onSourceFilter).not.toHaveBeenCalled();
  expect(sourceAttribute).not.toHaveBeenCalled();
});

it('keeps a source plan provisional while publication is unknown', () => {
  render(
    <ol>
      <ModelingActivity
        running={false}
        engineering
        activity={{
          ...envelope(3, 11),
          kind: 'task.activity',
          activityId: 'write',
          phase: 'tool',
          status: 'completed',
          label: '核对 1 项建模调整',
          toolName: 'execute',
          outcome: 'unknown',
          items: [
            {
              category: 'write',
              operator: 'author_sources',
              label: '编排故事',
              detail: '开通权益',
            },
          ],
        }}
      />
    </ol>,
  );
  expect(screen.getByText(/写入结果待查证/u)).toBeVisible();
  const group = screen.getByRole('list', { name: '故事编排' });
  expect(group).toHaveTextContent('拟编排故事 · 开通权益');
  expect(group).toHaveTextContent('author_sources');
  expect(screen.queryByText(/已保存/u)).not.toBeInTheDocument();
});

it('groups evolution activity under business relationships and stories', () => {
  render(
    <ol>
      <ModelingActivity
        running={false}
        engineering={false}
        activity={{
          ...envelope(3, 11),
          kind: 'task.activity',
          activityId: 'review',
          phase: 'tool',
          status: 'completed',
          label: '核对 2 项建模调整',
          toolName: 'execute',
          outcome: 'committed',
          items: [
            {
              category: 'write',
              operator: 'invert_dependency',
              label: '通过凭证角色接收确认',
              detail: '《验收确认》接收《复测回执》',
            },
            {
              category: 'write',
              operator: 'spawn_variation',
              label: '登记第二例子',
              detail: '《验收》与《复测》',
            },
          ],
        }}
      />
    </ol>,
  );
  expect(screen.getByText('业务关系与授权').parentElement).toHaveTextContent(
    '《验收确认》接收《复测回执》',
  );
  expect(screen.getByText('故事编排').parentElement).toHaveTextContent(
    '《验收》与《复测》',
  );
  expect(
    screen.queryByText('建模调整', { exact: true }),
  ).not.toBeInTheDocument();
});

it.each(['approval', 'denied', 'cancelled'] as const)(
  'hides only the precheck owned by the %s decision',
  (reason) => {
    const operationId = 'needs-review';
    const decision: Partial<Turn> =
      reason === 'cancelled'
        ? {
            activities: [
              {
                ...envelope(3, 11),
                kind: 'task.activity',
                activityId: 'review',
                phase: 'tool',
                status: 'completed',
                label: '提交修改',
                operationId,
                outcome: 'cancelled',
              },
            ],
            finished: {
              ...envelope(4, 11),
              kind: 'task.finished',
              status: 'cancelled',
              saved: false,
              verified: false,
            },
          }
        : {
            blocked: {
              ...envelope(3, 11),
              kind: 'task.blocked',
              operationId,
              reason,
            },
          };
    setup({
      ...decision,
      previews: [
        preview(1, 11, operationId, '签字'),
        preview(2, 11, 'review-only', '盖章'),
      ],
    });
    fireEvent.click(screen.getByText('预检差异 · 未保存'));
    expect(screen.getByText('盖章', { exact: true })).toBeVisible();
    expect(screen.queryByText('签字', { exact: true })).not.toBeInTheDocument();
  },
);

it.each([true, false])(
  'keeps an unknown operation’s precheck only when there is a difference to inspect (%s)',
  (hasDiff) => {
    const unknown = preview(1, 11, 'awaiting-verification', '纸质');
    setup({
      previews: [
        { ...unknown, diff: hasDiff ? unknown.diff : [] },
        preview(2, 11, 'review-only', '电子'),
      ],
      blocked: {
        ...envelope(3, 11),
        kind: 'task.blocked',
        operationId: unknown.operationId,
        reason: 'unknown',
        operationRef: { kind: 'operation', id: unknown.operationId },
      },
    });
    if (hasDiff) {
      fireEvent.click(screen.getByText('查看待查证变更'));
      expect(screen.getByText('纸质', { exact: true })).toBeVisible();
    } else {
      expect(screen.queryByText('查看待查证变更')).not.toBeInTheDocument();
    }
    fireEvent.click(screen.getByText('预检差异 · 未保存'));
    expect(screen.getByText('电子', { exact: true })).toBeVisible();
  },
);

it('keeps background reads out of an uncited clarification until expanded', () => {
  const source = {
    ref: payment,
    field: 'date',
    fieldLabel: '日期',
    title: '付款单',
    value: '昨天',
    jump: true,
    location: paymentLocation,
  };
  setup({
    sources: [
      {
        event: {
          ...envelope(1, 11),
          kind: 'source.resolved',
          sources: [source],
        },
        source,
      },
    ],
    finished: {
      ...envelope(2, 11),
      kind: 'task.finished',
      status: 'completed',
      saved: false,
      verified: false,
      answer: '由谁送货？',
      unresolved: ['由谁送货？'],
    },
  });
  const sources = within(screen.getByRole('region', { name: '来源' }));
  expect(sources.queryByText('付款单 · 日期')).not.toBeInTheDocument();
  fireEvent.click(sources.getByRole('button', { name: '全部来源（1）' }));
  expect(sources.getByRole('button', { name: '付款单 · 日期' })).toBeVisible();
});

it('retains official citation order and numbers when expanding and filtering sources', () => {
  const row = (
    sequence: number,
    revision: number,
    field: string,
    fieldLabel: string,
    citation?: number,
    jump = true,
  ): Turn['sources'][number] => {
    const source = {
      ref: payment,
      field,
      fieldLabel,
      title: '凭证',
      value: fieldLabel,
      ...(citation === 2 && { provenance: 'simulation' as const }),
      jump,
      location: jump ? paymentLocation : undefined,
    };
    return {
      event: {
        ...envelope(sequence, revision),
        kind: 'source.resolved',
        sources: [source],
      },
      source,
      citation,
    };
  };
  const cited = row(2, 11, 'amount', '金额', 2);
  const { locate } = setup({
    sources: [
      row(1, 11, 'method', '方式'),
      cited,
      row(3, 11, 'date', '日期', 1, false),
      row(4, 11, 'amount', '金额'),
      row(5, 10, 'amount', '旧金额'),
    ],
  });
  const sources = within(screen.getByRole('region', { name: '来源' }));
  expect(
    sources.getAllByText(/^\[[12]\]/u).map((item) => item.textContent),
  ).toEqual(['[1] 凭证 · 日期', '[2] 凭证 · 金额 · 模拟样例']);
  const simulated = sources.getByRole('button', {
    name: '[2] 凭证 · 金额 · 模拟样例',
  });
  expect(simulated).toBeVisible();
  expect(
    sources.queryByRole('button', { name: /方式/u }),
  ).not.toBeInTheDocument();
  fireEvent.click(sources.getByRole('button', { name: '全部来源（4）' }));
  expect(sources.getByRole('button', { name: '凭证 · 方式' })).toBeVisible();
  expect(sources.getByText('凭证 · 旧金额')).toBeVisible();
  expect(sources.queryByRole('button', { name: /旧金额/ })).toBeNull();
  expect(sources.getByText('旧金额 · 来源已过期')).toBeVisible();
  fireEvent.click(
    sources.getByRole('checkbox', { name: '只看可定位来源（2/4 项）' }),
  );
  expect(sources.queryByText('[1] 凭证 · 日期')).not.toBeInTheDocument();
  fireEvent.click(simulated);
  expect(locate).toHaveBeenCalledExactlyOnceWith(
    cited.event,
    payment,
    'amount',
  );
});
