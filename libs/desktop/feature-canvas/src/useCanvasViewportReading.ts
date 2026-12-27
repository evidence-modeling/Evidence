import { useMemo, useState } from 'react';
import type {
  ContextScope,
  DomainGraphLayout,
  FlowHighlightResult,
} from '@evidence/canvas-interaction';
import type { DomainGraph } from '@evidence/model-core';

import { buildReadingStepLayout } from './state/readingStepLayout';
import { storyStepScope } from './state/storyStepScope';
import type { ConvertLayoutInput } from './useReactFlowAdapter';

interface CanvasViewportReadingOptions {
  modelLayout: DomainGraphLayout;
  graph: DomainGraph;
  contextScope: ContextScope | null;
  flowHighlight: FlowHighlightResult | null;
  activeFlowStep: number | null;
  companionFlowControls: boolean;
  storyRange: 'step' | 'story';
  receiptEvidencePath?: ConvertLayoutInput['activeStoryPath'];
  traceHop?: ConvertLayoutInput['traceHop'];
}

export function useCanvasViewportReading({
  modelLayout,
  graph,
  contextScope,
  flowHighlight,
  activeFlowStep,
  companionFlowControls,
  storyRange,
  receiptEvidencePath,
  traceHop,
}: CanvasViewportReadingOptions) {
  const activeStoryPath = useMemo(
    () =>
      companionFlowControls || storyRange === 'step'
        ? storyStepScope(modelLayout, flowHighlight, activeFlowStep)
        : null,
    [
      companionFlowControls,
      storyRange,
      modelLayout,
      flowHighlight,
      activeFlowStep,
    ],
  );
  const stepScope = storyRange === 'step' ? activeStoryPath : null;
  const focusedReceiptPath =
    companionFlowControls && flowHighlight && storyRange === 'story'
      ? receiptEvidencePath
      : null;
  const sourceHop =
    traceHop && focusedReceiptPath?.nodeIds.has(traceHop.entityId)
      ? traceHop
      : undefined;
  const [detailFlowId, setDetailFlowId] = useState<string>();
  const readingStep = useMemo(
    () =>
      companionFlowControls &&
      flowHighlight &&
      flowHighlight.source !== 'structural' &&
      stepScope &&
      activeFlowStep !== null
        ? buildReadingStepLayout(
            graph,
            modelLayout,
            flowHighlight,
            activeFlowStep,
            stepScope,
          )
        : null,
    [
      companionFlowControls,
      graph,
      modelLayout,
      flowHighlight,
      activeFlowStep,
      stepScope,
    ],
  );
  const reading =
    detailFlowId && detailFlowId === flowHighlight?.storyId
      ? null
      : readingStep;
  const layout = reading?.layout ?? modelLayout;
  const scope = reading ? null : (stepScope ?? contextScope);

  const showReadingToggle =
    !!readingStep && (!reading || readingStep.hasDetails);
  const toggleReading = () =>
    setDetailFlowId(reading ? flowHighlight?.storyId : undefined);
  return {
    activeStoryPath,
    stepScope,
    focusedReceiptPath,
    sourceHop,
    reading,
    layout,
    scope,
    showReadingToggle,
    toggleReading,
  };
}
