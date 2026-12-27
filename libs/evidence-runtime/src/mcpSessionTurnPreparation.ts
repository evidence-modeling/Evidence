import type {
  AgentTurnFocus,
  CanvasContext,
  RehearsalScope,
} from '@evidence/protocol/agent';
import {
  buildWhatIfFocusContext,
  type WhatIfFocusContext,
} from '@evidence/fulfillment';
import {
  createDomainGraph,
  projectModelStories,
  rehearsalRangeOf,
  type DomainGraph,
} from '@evidence/model-core';
import {
  describeSelectionContext,
  matchesCanvasFocus,
  primaryNodeIdOf,
  type ModelSelection,
  type StoryReviewFocus,
} from '@evidence/model-session';
import { canonicalStepRef, type DomainModelDocument } from '@evidence/schema';
import { storyReadinessFor } from './storyService.js';
import type { McpWriteAuthority } from './mcpSessionWritePolicy.js';

export type McpTurnContext = McpWriteAuthority & {
  canvas: CanvasContext;
  focusNodeId: string | null;
  storyReviewFocus?: StoryReviewFocus;
};

export interface PreparedMcpTurn {
  selection: ModelSelection;
  focusNodeId: string | null;
  whatIf?: WhatIfFocusContext;
  rehearsalSteps?: ReadonlySet<string>;
  canvas: CanvasContext;
  emptyModel: boolean;
}

function canvasContextFor(
  projectRoot: string,
  graph: DomainGraph,
  selection: ModelSelection,
): CanvasContext {
  const context = describeSelectionContext(graph, selection);
  const edge = 'relationship' in context ? context.relationship : undefined;
  return {
    projectRoot,
    modelId: graph.document.manifest.id,
    selection,
    selectedEntities:
      context.kind === 'entity' || context.kind === 'entities'
        ? context.entities.map(({ id, ...entity }) => ({
            nodeId: id,
            ...entity,
          }))
        : [],
    ...(edge && {
      selectedRelationship: {
        edgeId: edge.id,
        kind: edge.kind,
        label: edge.label,
        sourceRef: edge.sourceRef,
        targetRef: edge.targetRef,
      },
    }),
  };
}

function turnSelection(
  focus: AgentTurnFocus,
  published: ModelSelection,
): ModelSelection {
  if (focus.kind === 'what_if')
    return {
      kind: 'entities',
      nodeIds: [focus.entityId],
      primaryId: focus.entityId,
      attributeName: null,
    };
  if (
    focus.kind === 'canvas' &&
    (focus.reviewDiscussion || focus.reviewExecution)
  )
    return { kind: 'none' };
  if (matchesCanvasFocus(focus, published)) return published;
  if (focus.kind === 'canvas') return { kind: 'none' };
  if (focus.kind === 'relationship')
    return { kind: 'relationship', edgeId: focus.edgeId };
  return {
    kind: 'entities',
    nodeIds: [...new Set(focus.nodeIds)],
    primaryId: focus.nodeIds[0],
    attributeName: null,
  };
}

function rehearsalStepsOf(
  rootPath: string,
  graph: DomainGraph,
  scope: RehearsalScope,
) {
  const { flowId, fromStep, toStep } = scope;
  const { selected } = projectModelStories(graph.document, {
    targetFlowId: flowId,
    readiness: storyReadinessFor(rootPath, graph.document),
  });
  const range = rehearsalRangeOf(selected?.projection.prefixProgress);
  if (
    !selected ||
    !range ||
    fromStep < range.fromStep ||
    toStep > range.toStep ||
    toStep < fromStep
  )
    throw new Error('演练范围已变化，请重新选择。');
  const sequences = new Set(
    selected.projection.gapSlots
      .filter(
        (slot) =>
          slot.category === 'example' &&
          slot.stepSequence >= fromStep &&
          slot.stepSequence <= toStep,
      )
      .map(({ stepSequence }) => stepSequence),
  );
  if (!sequences.size) throw new Error('所选范围已没有演练缺口。');
  return new Set(
    selected.flow.steps
      .filter(({ sequence }) => sequences.has(sequence))
      .map(({ storyId, stepId }) => canonicalStepRef(storyId, stepId)),
  );
}

export function prepareMcpTurn(
  rootPath: string,
  live: { document: DomainModelDocument; revision: number } | undefined,
  publishedSelection: ModelSelection,
  focus?: AgentTurnFocus,
  expectedRevision?: number,
): PreparedMcpTurn {
  if (expectedRevision !== undefined && live?.revision !== expectedRevision)
    throw new Error('画布修订版本已变化，请重试。');
  const graph = live && createDomainGraph(live.document);
  if (focus?.kind === 'what_if' && !graph)
    throw new Error('当前画布尚未同步，请重新选择推演步骤。');
  const rehearsal =
    focus?.kind === 'canvas' || focus?.kind === 'entities'
      ? focus.rehearsal
      : undefined;
  if (rehearsal && !graph)
    throw new Error('当前画布尚未同步，请重新选择演练范围。');
  const selection = focus
    ? turnSelection(focus, publishedSelection)
    : publishedSelection;
  return {
    selection,
    emptyModel: live?.document.entities.length === 0,
    focusNodeId: focus ? primaryNodeIdOf(selection) : null,
    rehearsalSteps:
      graph && rehearsal
        ? rehearsalStepsOf(rootPath, graph, rehearsal)
        : undefined,
    whatIf:
      focus?.kind === 'what_if' && graph
        ? buildWhatIfFocusContext(
            graph,
            focus,
            storyReadinessFor(rootPath, graph.document),
          )
        : undefined,
    canvas: graph
      ? canvasContextFor(rootPath, graph, selection)
      : { projectRoot: rootPath, selection, selectedEntities: [] },
  };
}
