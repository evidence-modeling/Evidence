import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  applyStoryCatalog,
  createDomainGraph,
  resolveStoryTraces,
} from '@evidence/model-core';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import type { ComparisonCase } from '@evidence/desktop-contracts/discussions';
import type { ScenarioRun } from '@evidence/desktop-contracts/story';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import { ComparisonChecks } from './ComparisonChecks';
import { ScenarioTrial } from './ScenarioTrial';

afterEach(() => vi.unstubAllGlobals());

it('replays and locates each ordinary reference after a save without borrowing the original expectation', async () => {
  const document = createRehearsablePaymentModel();
  const original = document.stories[0]!;
  applyStoryCatalog(document, [
    original,
    {
      type: 'story',
      id: 'batch',
      title: '两次结算',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'repeat',
          title: '两笔到账',
          steps: ['left', 'right'].map((id) => ({
            kind: 'reference',
            id,
            storyRef: original.id,
            bindings: {},
          })),
        },
      ],
    },
  ]);
  const graph = createDomainGraph(document);
  const flows = resolveStoryTraces(document, undefined, graph);
  const base = flows.find(({ flowId }) => flowId === original.id)!;
  const sign = base.steps[0]!;
  const expectation: ComparisonCase = {
    id: 'original',
    storyId: base.flowId,
    baseStoryId: base.flowId,
    stepRef: sign.ref,
    entityId: sign.objectRef,
    field: 'total_minor_units',
    valueType: 'int',
    expected: 200,
    inputIdentity: 'previous input',
    inputSource: '原合同',
    attribution: '独立结算记录',
    subject: '甲方合同',
    period: '2026-01',
    currency: 'CNY',
    unit: '元',
    trigger: '签约',
    completion: '正式合同',
    revision: 1,
    sourceDigest: 'before',
    use: 'regression',
    recordedAt: '2026-01-01T00:00:00Z',
  };
  const run: ScenarioRun = {
    status: 'ok',
    mode: 'replay',
    base: { revision: 2, digest: 'after' },
    passed: true,
    verificationStatus: 'passed',
    gaps: [],
    data: { steps: [] },
    totalCount: 6,
    compiledCount: 6,
    sources: [
      {
        ref: { kind: 'step', id: 'batch/left#sign' },
        field: 'result',
        value: { total_minor_units: 180 },
      },
      {
        ref: { kind: 'step', id: 'batch/right#sign' },
        field: 'result',
        value: { total_minor_units: 240 },
      },
    ],
  };
  const rehearse = vi.fn(async (): Promise<ScenarioRun> => run);
  vi.stubGlobal('evidenceAPI', { story: { rehearse } });
  const locate = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const discussions = {
    ready: true,
    comparisonCases: [
      expectation,
      {
        ...expectation,
        id: 'different-conditions',
        currency: 'USD',
        period: '2026-02',
        subject: '乙方合同',
      },
    ],
  } as WorkbenchHealth['discussions'];
  const state = {
    rootPath: '/model',
    persistenceRevision: 2,
    sourceDigest: 'after',
    graph,
    session: { revision: () => 2, isDocumentLocked: () => false },
  } as unknown as EditorSessionState;
  const comparison = render(
    <QueryClientProvider client={client}>
      <ComparisonChecks
        state={state}
        base={base}
        authoredFlows={flows}
        discussions={discussions}
        available
        onLocate={locate}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByText('核对预期与回归'));
  const calls = within(screen.getByRole('region', { name: '共享来源的调用' }));
  expect(calls.getByRole('heading')).toHaveTextContent('2 次');
  for (const [ref, actual] of [
    ['left#sign', 180],
    ['right#sign', 240],
  ] as const) {
    const item = within(calls.getByText(`两次结算 · ${ref}`).closest('li')!);
    expect(
      await item.findByText(new RegExp(`模拟观察 ${actual}`)),
    ).toHaveTextContent('本对照无独立预期');
    expect(item.queryByText(/差额/)).toBeNull();
    fireEvent.click(item.getByRole('button', { name: /定位调用/ }));
    expect(locate).toHaveBeenLastCalledWith('batch', ref, 'total_minor_units');
  }
  expect(rehearse.mock.calls).toHaveLength(2);
  comparison.unmount();

  const pair = flows.find(({ flowId }) => flowId === 'batch')!;
  const ref = { kind: 'step', id: 'batch/right#sign' } as const;
  rehearse.mockResolvedValueOnce({
    ...run,
    mode: 'what_if',
    data: {
      steps: [],
      diff: [
        {
          kind: 'updated',
          ref,
          field: 'input.total_minor_units',
          before: 200,
          after: 240,
        },
        {
          kind: 'updated',
          ref,
          field: 'asOf',
          before: '2026-01-01T10:00:00Z',
          after: '2026-01-02T10:00:00Z',
        },
      ],
    },
  });
  const trial = render(
    <QueryClientProvider client={client}>
      <ScenarioTrial state={state} flow={pair} onLocate={locate} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByText('试一个假设'));
  fireEvent.keyDown(screen.getByRole('combobox', { name: '变化项' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('option', { name: '更改发生时点' }));
  fireEvent.keyDown(screen.getByRole('combobox', { name: '推演实例' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('option', { name: /right#sign/ }));
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '2026-01-02T10:00:00Z' },
  });
  fireEvent.submit(trial.container.querySelector('form')!);
  const input = await screen.findByRole('button', {
    name: /定位调用.*input\.total_minor_units/,
  });
  fireEvent.click(input);
  expect(locate).toHaveBeenLastCalledWith('right#sign', 'total_minor_units');
  fireEvent.click(screen.getByRole('button', { name: /定位调用.*asOf/ }));
  expect(locate).toHaveBeenLastCalledWith('right#sign', 'asOf');
});
