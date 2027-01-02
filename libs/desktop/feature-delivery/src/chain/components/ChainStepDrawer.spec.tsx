import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import type {
  CallReceipt,
  ChainSnapshot,
  EvidenceChainDebugApi,
} from '@evidence/desktop-contracts/chainDebug';
import { expect, it, vi } from 'vitest';
import {
  flowReviewPreview,
  forbiddenRoleDefense,
  reviewAcceptanceStep,
  reviewNegativeAcceptanceFlow,
} from '@evidence/desktop-testing/liveDelivery';
import { Sheet } from '@evidence/desktop-ui-kit';
import { ChainStepDrawer, type ChainConceptState } from './ChainStepDrawer';
import { useChainSession, type ChainSession } from '../state/useChainSession';

it('shows the failed isolated prerequisite and prevents positive, single and batch replay on a lost response', async () => {
  const flowId = 'purchase';
  const ref = 'purchase#ship';
  const base = flowReviewPreview();
  const check = forbiddenRoleDefense;
  const compiled = reviewAcceptanceStep(base, flowId, ref, 'ship', 201);
  const authored = { id: flowId, steps: [compiled] };
  const analysis = {
    ...base,
    acceptanceFlows: [authored],
    preview: { ...base.preview, negativeDefenses: { ship: [check] } },
  };
  const negative = reviewNegativeAcceptanceFlow(analysis, check);
  const step = {
    ...compiled,
    inputs: {},
    entityId: 'ship',
    routeId: 'ship',
    contextRef: 'context.trade',
    roleRef: 'buyer',
    allowedRoles: [{ ref: 'buyer', label: '买方' }],
    url: 'http://stub.evidence.invalid/ship',
    dependencies: [],
    callback: false,
    variables: {},
    receipt: undefined,
    caseIds: [check.id],
  };
  const initial: ChainSnapshot = { flowId, steps: [step], caseReceipts: {} };
  const receipt: CallReceipt = {
    id: 'check/1',
    flow: check.id,
    name: check.reusedSteps[0]!.ref,
    roleLabel: '买方',
    tier: 'derived_negative',
    method: 'POST',
    url: 'http://stub.evidence.invalid/agreement',
    passed: false,
    expectedStatus: 201,
    skipped: false,
    errored: true,
    resultUnknown: true,
    durationMs: 7,
    assertions: [],
    captures: {},
    navigation: [],
    body: undefined,
  };
  const invoke = vi.fn(async () => ({
    receipt,
    snapshot: { ...initial, caseReceipts: { [check.id]: receipt } },
  }));
  const api: EvidenceChainDebugApi = {
    startSession: vi.fn(async () => initial),
    stopSession: vi.fn(async () => undefined),
    invoke,
    resetSession: vi.fn(async () => initial),
  };
  function Drawer() {
    const [mode, setMode] = useState<'positive' | 'negative' | 'sample'>(
      'negative',
    );
    const chain = useChainSession({
      api,
      enabled: true,
      mode,
      request: { rootPath: '/model', revision: analysis.revision, flowId },
      focusEntity: vi.fn(),
    });
    return (
      <Sheet open>
        <ChainStepDrawer
          analysis={{ ...analysis, acceptanceFlows: [authored, negative] }}
          chain={chain}
          flowId={flowId}
          target={{ ref, sequence: 2, objectRef: 'ship' }}
          chooseFlow={vi.fn()}
          selectStep={vi.fn()}
          stale={false}
          entityLabel={(id) => id}
          mode={mode}
          onModeChange={setMode}
          revision={analysis.revision}
          canRetryAcrossRevisions={false}
        />
      </Sheet>
    );
  }
  render(<Drawer />);
  const batch = await screen.findByRole('button', { name: '运行筛选结果 (1)' });
  fireEvent.click(batch);
  expect(await screen.findByRole('alert')).toHaveTextContent('避免重复写入');
  expect(screen.getByText(/^前置请求/)).toHaveTextContent(
    '内置 Stub /agreement。未执行目标断言',
  );
  expect(screen.getByText('执行身份：买方')).toBeVisible();
  expect(screen.queryByRole('tab', { name: /断言与漂移|捕获变量/ })).toBeNull();
  expect(screen.queryByRole('button', { name: '复制响应体' })).toBeNull();
  expect(screen.getByText(/用例身份：访客/)).toBeVisible();
  expect(batch).toBeDisabled();
  expect(screen.getByRole('button', { name: /^重跑：/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: '重置会话' })).toBeDisabled();
  fireEvent.keyDown(screen.getByRole('tab', { name: '正向联调' }), {
    key: 'Enter',
  });
  const panel = within(screen.getByRole('tabpanel', { name: '正向联调' }));
  expect(panel.queryByRole('tab', { name: /变量|断言与漂移/ })).toBeNull();
  expect(panel.getByRole('tabpanel', { name: '响应体' })).toBeVisible();
  const run = panel.getByRole('button', { name: '运行当前步骤' });
  expect(run).toBeDisabled();
  fireEvent.keyDown(run, { key: 'Enter', ctrlKey: true });
  expect(invoke).toHaveBeenCalledExactlyOnceWith({
    id: expect.any(String),
    stepRef: ref,
    caseId: check.id,
  });
  fireEvent.click(screen.getByRole('button', { name: '已核对，重新连接' }));
  await waitFor(() =>
    expect(
      within(screen.getByRole('tabpanel', { name: '正向联调' })).getByRole(
        'button',
        { name: '运行当前步骤' },
      ),
    ).toBeEnabled(),
  );
  expect(invoke).toHaveBeenCalledOnce();
});

it('looks up the exact chain sample field without executing, and restores the original focus and scroll', () => {
  const analysis = flowReviewPreview();
  const invoke = vi.fn();
  const runTo = vi.fn();
  const reset = vi.fn();
  const chain = {
    target: { mode: 'stub' },
    busy: false,
    resetVersion: 0,
    invoke,
    runTo,
    reset,
  } as unknown as ChainSession;
  const onViewConcept = vi.fn();
  const onCaptureConceptState = vi.fn<(state: ChainConceptState) => void>();
  const props = {
    analysis,
    chain,
    flowId: 'late',
    target: { ref: 'late#3', sequence: 4, objectRef: 'refund' },
    chooseFlow: vi.fn(),
    selectStep: vi.fn(),
    stale: false,
    entityLabel: () => '退款请求',
    mode: 'sample' as const,
    onModeChange: vi.fn(),
    revision: analysis.revision,
    canRetryAcrossRevisions: false,
    onViewConcept,
    onCaptureConceptState,
    hasConceptAttribute: (_: string, name: string) => name === 'days',
  };
  const drawer = (
    overrides?: Partial<React.ComponentProps<typeof ChainStepDrawer>>,
  ) => (
    <Sheet open>
      <ChainStepDrawer {...props} {...overrides} />
    </Sheet>
  );
  const { rerender } = render(drawer());
  const button = screen.getByRole('button', { name: '词典：days' });
  const scroll = button.closest<HTMLElement>('[data-concept-scroll]')!;
  scroll.scrollTop = 83;
  scroll.scrollLeft = 15;
  fireEvent.click(button);
  expect(onViewConcept).toHaveBeenCalledExactlyOnceWith('refund', 'days', {
    flowId: 'late',
    stepKey: 'late#3',
  });
  const state = onCaptureConceptState.mock.calls[0]![0];
  expect(state.sequence).toBe(4);
  rerender(<div />);
  rerender(drawer({ restoreConceptState: { requestId: 1, state } }));
  const restored = screen.getByRole('button', { name: '词典：days' });
  expect(restored).toHaveFocus();
  expect(restored.closest('[data-concept-scroll]')).toHaveProperty(
    'scrollTop',
    83,
  );
  expect(restored.closest('[data-concept-scroll]')).toHaveProperty(
    'scrollLeft',
    15,
  );
  rerender(drawer({ stale: true }));
  expect(screen.queryByRole('button', { name: '词典：退款请求' })).toBeNull();
  rerender(drawer({ revision: analysis.revision + 1 }));
  expect(screen.queryByRole('button', { name: '词典：days' })).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  expect(runTo).not.toHaveBeenCalled();
  expect(reset).not.toHaveBeenCalled();
});

it('previews another flow without making the existing backend session actionable', () => {
  const base = flowReviewPreview();
  const analysis = {
    ...base,
    reviewRoutes: base.reviewRoutes.map((route) => {
      if (route.id !== 'refund') return route;
      const repeated = route.examples.find(
        (item) => item.occurrenceId === 'late#3',
      )!;
      return {
        ...route,
        examples: [
          { ...repeated, flowId: 'other', requestBody: { days: 9 } },
          { ...repeated, label: 'late/late#3' },
        ],
      };
    }),
  };
  const onModeChange = vi.fn();
  const runTo = vi.fn();
  const reset = vi.fn();
  const preview = {
    flowId: 'late',
    target: { ref: 'late#3', sequence: 4, objectRef: 'refund' },
    routeId: 'refund',
    revision: analysis.revision,
  };
  const props = {
    analysis,
    chain: {
      target: { mode: 'backend', baseUrl: 'http://backend.example' },
      runTo,
      reset,
    } as unknown as ChainSession,
    flowId: 'purchase',
    target: { ref: 'purchase#sign', sequence: 1, objectRef: 'agreement' },
    chooseFlow: vi.fn(),
    selectStep: vi.fn(),
    stale: false,
    entityLabel: (id: string) => id,
    mode: 'positive' as const,
    onModeChange,
    revision: analysis.revision,
    canRetryAcrossRevisions: false,
  };
  const { rerender } = render(
    <Sheet open>
      <ChainStepDrawer {...props} glossaryPreview={preview} />
    </Sheet>,
  );
  const drawer = screen.getByRole('region', { name: '链式联调' });
  expect(screen.getByText('示例 · 未执行')).toBeVisible();
  expect(screen.getByLabelText('请求体 JSON')).toHaveTextContent('"days": 3');
  expect(screen.queryByRole('button', { name: '正向联调' })).toBeNull();
  expect(screen.queryByRole('button', { name: '重置会话' })).toBeNull();
  fireEvent.keyDown(drawer, { key: 'Enter', ctrlKey: true });
  expect(runTo).not.toHaveBeenCalled();
  expect(reset).not.toHaveBeenCalled();
  expect(onModeChange).not.toHaveBeenCalled();
  rerender(
    <Sheet open>
      <ChainStepDrawer
        {...props}
        glossaryPreview={{
          ...preview,
          target: { ...preview.target, sequence: 3 },
        }}
      />
    </Sheet>,
  );
  expect(screen.getByRole('status')).toHaveTextContent('此联调来源已失效');
  expect(screen.queryByText('示例 · 未执行')).toBeNull();
});
