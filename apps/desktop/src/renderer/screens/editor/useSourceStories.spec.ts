import { useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import {
  applyStorySources,
  resolveStoryTraces,
  storySources,
} from '@evidence/model-core';
import { createFinanceReplayFixture } from '@evidence/model-core/testing';
import { createModelSession } from '@evidence/model-session';
import { useSourceStories } from './useSourceStories';

it('uses one occurrence for reading, edits and replay across lenses and rejects a changed field on restore', () => {
  const document = createDesktopStoryFixture();
  const set = storySources(document);
  set.businessStories.push({
    type: 'business_story',
    id: 'twice',
    title: '分两次采购',
    provenance: 'simulation',
    inputs: {},
    scenes: [
      ...['first', 'again'].map((id) => ({
        kind: 'fulfillment' as const,
        id,
        sectionId: id,
        title: id,
        storyRef: 'procurement',
        bindings: {},
      })),
      {
        kind: 'narrative',
        id: 'end',
        sectionId: 'end',
        title: '结束',
        text: '等待通知。',
      },
    ],
  });
  applyStorySources(document, set);
  const session = createModelSession({ document });
  const state = {
    document,
    graph: session.getGraph(),
    persistenceRevision: 1,
    session,
  };
  type Surfaces = Parameters<typeof useSourceStories>[1];
  let canvasLens: Surfaces['canvasLens'] = 'engineering';
  const { result, rerender } = renderHook(
    (filter?: Parameters<typeof useSourceStories>[2]) => {
      const [sourceCursor, setSourceCursor] =
        useState<Surfaces['sourceCursor']>();
      return useSourceStories(
        state,
        {
          sourceCursor,
          setSourceCursor,
          canvasLens,
          stageView: { kind: 'story', flowId: 'procurement' },
          closeDeliveryForAction: vi.fn(),
          showEngineering: vi.fn(),
          exitStageView: vi.fn(),
          clearStoryLocation: vi.fn(),
        },
        filter,
      );
    },
  );
  act(() => {
    result.current.open('twice', 'first', 'first#step-1');
  });
  const original = result.current.cursor;
  expect(result.current.selection?.stepRef).toBe('first#step-1');
  const key = 'again#step-2';
  const selection = { flowId: 'twice', stepRef: key };
  act(() =>
    result.current.focusLine(
      result.current.lines.find((line) => line.key === key),
      'expired_at',
    ),
  );
  expect(result.current.selection).toEqual(selection);
  canvasLens = 'business';
  rerender();
  expect(result.current.cursor?.stepRef).toBe(key);
  expect(result.current.selected).toBe(result.current.focused);
  expect(result.current.field?.name).toBe('expired_at');
  act(() => {
    result.current.open('procurement');
  });
  expect(result.current.restore(original, 'twice', key, 'removed_field')).toBe(
    false,
  );
  expect(result.current.current?.id).toBe('procurement');
  act(() => {
    result.current.reopen('twice');
  });
  expect(result.current.selection).toEqual(selection);
  expect(result.current.field).toBeUndefined();
  act(() => {
    expect(result.current.restore(original, 'twice', key, 'expired_at')).toBe(
      true,
    );
  });
  expect(result.current.selection).toEqual(selection);
  expect(result.current.sentenceFocus).toMatchObject({
    flowId: 'twice',
    stepRef: key,
    fieldName: 'expired_at',
  });
  rerender({ flowId: 'twice', revision: 1, refs: new Set(['first#step-1']) });
  expect(result.current.sentenceFocus).toBeUndefined();
  expect(result.current.field).toBeUndefined();
  rerender(undefined);
  act(() => {
    result.current.restore(original, 'twice', 'end');
  });
  expect(result.current.sentenceFocus).toMatchObject({ text: '等待通知。' });
  expect(result.current.stepRef).toBeUndefined();
  expect(result.current.selection).toEqual({ flowId: 'twice' });
  expect(result.current.cursor?.stepRef).toBe('end');
});

it('prefers the authored root to automatic graph selection, but honors an explicit initial field link', () => {
  const document = createDesktopStoryFixture();
  const set = storySources(document);
  set.businessStories.push({
    type: 'business_story',
    id: 'purchase',
    title: '采购设备',
    inputs: {},
    provenance: 'simulation',
    scenes: [
      {
        id: 'place',
        sectionId: 'order',
        title: '下单',
        kind: 'fulfillment',
        storyRef: 'procurement',
        bindings: {},
      },
    ],
  });
  applyStorySources(document, set);
  const session = createModelSession({ document });
  const graph = session.getGraph();
  const state = {
    document,
    graph,
    session,
    persistenceRevision: 1,
    flows: resolveStoryTraces(document, undefined, graph),
  };
  const surfaces: Parameters<typeof useSourceStories>[1] = {
    sourceCursor: undefined,
    setSourceCursor: vi.fn(),
    canvasLens: 'business',
    stageView: { kind: 'story', flowId: 'procurement' },
    closeDeliveryForAction: vi.fn(),
    showEngineering: vi.fn(),
    exitStageView: vi.fn(),
    clearStoryLocation: vi.fn(),
  };
  const { result, rerender } = renderHook(() =>
    useSourceStories(state, surfaces),
  );
  expect(result.current.current?.id).toBe('purchase');
  expect(result.current.selected).toBeUndefined();
  surfaces.storyLocation = {
    source: 'initial',
    flowId: 'procurement',
    stepKey: 'procurement#step-2',
    fieldName: 'expired_at',
    nonce: 1,
    workspace: 'local',
  };
  rerender();
  expect(result.current.current?.id).toBe('procurement');
  expect(result.current.stepRef).toBe('procurement#step-2');
  expect(result.current.field?.name).toBe('expired_at');
  surfaces.canvasLens = 'engineering';
  rerender();
  expect(result.current.field?.name).toBe('expired_at');
  surfaces.sourceCursor = { id: 'purchase', stepRef: 'place#step-1' };
  rerender();
  expect(result.current.stepRef).toBe('place#step-1');
  expect(result.current.field).toBeUndefined();
});

it('maps graph, review and diagnostic returns to the same unique authored slot', () => {
  const { model: document } = createFinanceReplayFixture('shared');
  const session = createModelSession({ document });
  const graph = session.getGraph();
  const flows = resolveStoryTraces(document, undefined, graph);
  const flow = flows.find(({ flowId }) => flowId === 'accounting')!;
  const returned = flow.steps.find(
    ({ storyId, stepId }) => storyId === 'finance' && stepId === 'return',
  )!;
  const selectFlow = vi.fn();
  const setSourceCursor = vi.fn();
  const { result, rerender } = renderHook(
    (source: 'graph' | 'review' | 'diagnostic') =>
      useSourceStories(
        { document, graph, flows, persistenceRevision: 1, session },
        {
          sourceCursor: null,
          setSourceCursor,
          selectFlow,
          canvasLens: 'business',
          stageView: { kind: 'story', flowId: flow.flowId },
          storyLocation: {
            flowId: flow.flowId,
            stepKey: returned.ref,
            source,
            nonce: 1,
            workspace: 'local',
          },
          closeDeliveryForAction: vi.fn(),
          showEngineering: vi.fn(),
          exitStageView: vi.fn(),
          clearStoryLocation: vi.fn(),
        },
      ),
    { initialProps: 'graph' as 'graph' | 'review' | 'diagnostic' },
  );
  expect(result.current.selection).toEqual({
    flowId: 'accounting',
    stepRef: 'root#finance-slot',
  });
  expect(result.current.executionRef).toBe(returned.ref);
  act(() => result.current.focusLine(result.current.focused));
  expect(selectFlow).toHaveBeenCalledWith(flow.flowId, returned.sequence);
  expect(setSourceCursor).toHaveBeenCalledWith(
    expect.objectContaining({ id: flow.flowId, stepRef: 'root#finance-slot' }),
  );
  for (const origin of ['review', 'diagnostic'] as const) {
    rerender(origin);
    expect(result.current.stepRef).toBe('root#finance-slot');
    expect(result.current.executionRef).toBe(returned.ref);
  }
});
