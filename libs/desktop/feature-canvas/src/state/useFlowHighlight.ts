import { useMemo } from 'react';
import {
  applySimulationToFlowHighlight,
  computeFlowHighlight,
  type FlowSimulationSnapshot,
  type DomainGraphLayout,
  type CollapsedContextProjection,
} from '@evidence/canvas-interaction';
import {
  storyExecutionPlan,
  type FlowScenarioTrace,
  type DomainGraph,
} from '@evidence/model-core';

export function useFlowHighlight({
  graph,
  canvas,
  selectedFlowId,
  localFlows,
  currentFlows,
  simulation,
}: {
  graph: DomainGraph;
  canvas: { layout: DomainGraphLayout; projection: CollapsedContextProjection };
  selectedFlowId: string | null;
  localFlows: readonly FlowScenarioTrace[];
  currentFlows: readonly FlowScenarioTrace[];
  simulation: FlowSimulationSnapshot;
}) {
  const { document } = graph;
  const resolvedFlow = useMemo(() => {
    const local = localFlows.find(({ flowId }) => flowId === selectedFlowId);
    if (!local) return null;
    const trace =
      currentFlows.find(
        ({ flowId, traceDigest }) =>
          flowId === local.flowId && traceDigest === local.traceDigest,
      ) ?? local;
    const plan = storyExecutionPlan(document, trace.flowId);
    if (trace.source !== 'structural' && !plan) return null;
    const resolvedSteps =
      plan?.graph?.steps ??
      trace.steps.map((step) => ({
        ...step,
        id: step.stepId,
        workObjectRef: step.entityId,
        basedOn: [...step.basedOn],
        values: { ...step.values },
      }));
    return {
      trace,
      resolvedSteps,
      localOnly: !trace.composed && trace.source === 'authored',
      story: {
        forkedFrom: trace.forkedFrom,
        kind: trace.kind,
        id: trace.flowId,
        title: trace.flowTitle,
        primaryContextRef: trace.primaryContextRef ?? '',
        steps: resolvedSteps,
      },
    };
  }, [document, selectedFlowId, localFlows, currentFlows]);
  const baseHighlight = useMemo(
    () =>
      resolvedFlow &&
      computeFlowHighlight({
        ...resolvedFlow,
        graph,
        layout: canvas.layout,
        projection: canvas.projection,
      }),
    [resolvedFlow, graph, canvas.layout, canvas.projection],
  );
  return useMemo(
    () =>
      baseHighlight &&
      applySimulationToFlowHighlight(baseHighlight, simulation),
    [baseHighlight, simulation],
  );
}
