import { useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { applyStorySources, storySources } from '@evidence/model-core';
import { createModelSession } from '@evidence/model-session';
import { useSourceStories } from './useSourceStories';

it('restores the exact source occurrence separately from the original editing selection and rejects a changed field', () => {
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
  const { result, rerender } = renderHook(
    (filter?: Parameters<typeof useSourceStories>[2]) => {
      const [sourceCursor, setSourceCursor] =
        useState<Surfaces['sourceCursor']>();
      return useSourceStories(
        state,
        {
          sourceCursor,
          setSourceCursor,
          canvasLens: 'engineering',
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
  const selection = { flowId: 'twice', stepRef: 'first#step-1' };
  const key = 'again#step-2';
  act(() =>
    result.current.focusLine(
      result.current.lines.find((line) => line.key === key),
      'expired_at',
    ),
  );
  expect(result.current.selection).toEqual(selection);
  act(() => result.current.toggleFavorite());
  act(() => {
    result.current.open('procurement');
  });
  expect(result.current.favoriteStep('twice')).toBe('again#step-2');
  expect(result.current.restore(original, 'twice', key, 'removed_field')).toBe(
    false,
  );
  expect(result.current.current?.id).toBe('procurement');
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
  expect(result.current.rehearsalSteps).toEqual([]);
  expect(result.current.selection).toEqual(selection);
});
