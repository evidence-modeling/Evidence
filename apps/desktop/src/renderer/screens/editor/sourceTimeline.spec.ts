import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import {
  createDomainGraph,
  resolveStoryTraces,
  projectStoryReceipts,
} from '@evidence/model-core';
import {
  createFinanceReplayFixture,
  evidenceScene,
} from '@evidence/model-core/testing';
import type { DomainModelDocument } from '@evidence/schema';
import { useSourceStories } from './useSourceStories';

function read(document: DomainModelDocument, id: string) {
  const graph = createDomainGraph(document);
  const state = {
    graph,
    document,
    flows: resolveStoryTraces(document, undefined, graph),
    persistenceRevision: 1,
    session: { clearSelection: vi.fn() },
  };
  const { result } = renderHook(() =>
    useSourceStories(state, {
      sourceCursor: { id },
      setSourceCursor: vi.fn(),
      canvasLens: 'engineering',
      stageView: { kind: 'story', flowId: id },
      closeDeliveryForAction: vi.fn(),
      showEngineering: vi.fn(),
      exitStageView: vi.fn(),
      clearStoryLocation: vi.fn(),
    }),
  );
  return { state, sources: result.current };
}

it('keeps receipt links and engineering fields in the repeated scene across intervening operations', () => {
  const document = createDesktopStoryFixture();
  const story = document.stories[0]!;
  const first = evidenceScene(story).steps[0]!;
  story.scenes[0]!.steps.splice(1, 0, {
    id: 'check',
    kind: 'operation',
    operation: { action: 'read', cardinality: 'one' },
    objectRef: first.objectRef,
    activity: '查看协议',
    actorRef: first.actorRef,
    scope: 'public',
    targetRef: first.id,
  });
  document.stories.push({
    id: 'order',
    type: 'story',
    title: '两次采购',
    provenance: 'simulation',
    inputs: {},
    scenes: [
      {
        id: 'intro',
        title: '说明',
        steps: [{ kind: 'narrative', id: 'intro', text: '分两批交付。' }],
      },
      ...['first', 'repeat'].map((id) => ({
        id,
        title: id,
        steps: [
          { kind: 'reference' as const, id, storyRef: story.id, bindings: {} },
        ],
      })),
    ],
  });
  const { state, sources } = read(document, 'order');
  const scenes = projectStoryReceipts(sources, state);
  expect(scenes.has('intro')).toBe(false);
  expect(scenes.has('repeat#check')).toBe(false);
  expect(scenes.get('first#step-2')?.stepIndex).toBe(3);
  expect(scenes.get('repeat#step-2')).toMatchObject({
    stepRef: 'repeat#step-2',
    stepIndex: 7,
    localStepIndex: 7,
    prerequisites: [{ previousStepIndex: 5 }],
    documentCard: {
      sources: [{ receiptRef: 'repeat#step-1' }],
      submittedFields: [
        { name: 'started_at', rawValue: first.asOf },
        { name: 'expired_at', rawValue: '2026-11-11T09:00:00Z' },
      ],
    },
    engineeringXRay: { inputs: ['started_at', 'expired_at'] },
  });
  expect(scenes.get('repeat#step-3')?.prerequisites).toMatchObject([
    { previousStepIndex: 7, previousLocalIndex: 7 },
  ]);
});

it('uses only the concrete return of an assembled role slot, never the unbound slot or a missing composition', () => {
  const { model } = createFinanceReplayFixture('shared');
  const { state, sources } = read(model, 'accounting');
  const scene = projectStoryReceipts(sources, state).get('root#finance-slot');
  expect(scene).toMatchObject({
    stepRef: 'root#finance-slot',
    storyId: 'finance',
    stepId: 'return',
    stepIndex: 7,
    origin: 'delegated',
  });
  const unbound = read(model, 'caller');
  expect(projectStoryReceipts(unbound.sources, unbound.state).size).toBe(0);
  const flows = state.flows.filter((flow) => !flow.composed);
  expect(projectStoryReceipts(sources, { ...state, flows }).size).toBe(0);
});

it('does not turn a rejected example into a receipt or a subsequent receipt source', () => {
  const document = createDesktopStoryFixture();
  evidenceScene(document.stories[0]!).steps[0]!.expect = { '$.status': 403 };
  const { state, sources } = read(document, 'procurement');
  const scenes = projectStoryReceipts(sources, state);
  expect(scenes.has('procurement#step-1')).toBe(false);
  expect(scenes.get('procurement#step-2')).toMatchObject({
    stepIndex: 2,
    prerequisites: [],
    documentCard: { unavailableSourceCount: 1 },
  });
});
