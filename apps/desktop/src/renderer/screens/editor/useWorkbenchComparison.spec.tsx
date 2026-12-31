// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import {
  createDesktopStoryFixture,
  storyFlow,
} from '@evidence/desktop-testing/story';
import { createDomainGraph } from '@evidence/model-core';
import { expect, it, vi } from 'vitest';
import { useWorkbenchComparison } from './useWorkbenchComparison';

it('opens a comparison at the spoken occurrence and returns there instead of the old workbench selection', () => {
  const story = storyFlow();
  const document = createDesktopStoryFixture();
  const first = story.steps[0]!;
  const spoken = story.steps[1]!;
  const openVariationComparison = vi.fn();
  const locate = vi.fn(() => true);
  const args = {
    sources: {},
    surfaces: {
      selectedFlowId: story.flowId,
      workspaceRef: { current: null },
      tool: { clear: vi.fn() },
      storyLocation: { stepKey: first.ref, fieldName: 'old-field' },
      activeFlowStep: first.sequence,
      stageView: { kind: 'story' },
      canvasLens: 'business',
      openVariationComparison,
      exitStageView: vi.fn(),
      setCanvasLens: vi.fn(),
    },
    state: {
      selection: { kind: 'none' },
      document,
      graph: createDomainGraph(document),
    },
    playback: {
      story: { step: first, resetSceneTrial: vi.fn() },
      localFlows: [story],
      locate,
    },
    checks: { engineering: false },
    stage: { activeStory: story },
    overlay: {},
    glossaryNav: { setComparisonState: vi.fn() },
  } as unknown as Parameters<typeof useWorkbenchComparison>[0];
  const { result } = renderHook(() => useWorkbenchComparison(args));
  act(() => result.current.openComparison?.(spoken.ref));
  expect(openVariationComparison).toHaveBeenCalledWith(story.flowId);
  expect(result.current.comparisonOrigin.current?.location).toMatchObject({
    flowId: story.flowId,
    stepKey: spoken.ref,
    fieldName: undefined,
  });
  act(() => result.current.closeComparison(false));
  expect(locate).toHaveBeenCalledWith(
    expect.objectContaining({ flowId: story.flowId, stepKey: spoken.ref }),
    false,
  );
});
