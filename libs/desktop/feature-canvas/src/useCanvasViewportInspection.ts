import {
  useEffect,
  useRef,
  useState,
  type KeyboardEventHandler,
  type RefObject,
} from 'react';
import type { NodeMouseHandler } from '@xyflow/react';
import type {
  ContextScope,
  DomainGraphLayout,
} from '@evidence/canvas-interaction';

import type { CardSummary } from './cardSummary';
import { getNodeStrategy } from './nodes';
import type { CanvasFlowNode } from './useReactFlowAdapter';

interface CanvasViewportInspectionOptions {
  canvasRef: RefObject<HTMLDivElement | null>;
  layout: DomainGraphLayout;
  scope: ContextScope | null;
  summaries: ReadonlyMap<string, CardSummary>;
  primaryId: string | null;
  xrayEnabled: boolean;
  onClearSelection: () => void;
}

export function useCanvasViewportInspection({
  canvasRef,
  layout,
  scope,
  summaries,
  primaryId,
  xrayEnabled,
  onClearSelection,
}: CanvasViewportInspectionOptions) {
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const previewNode = (id: string | null) => {
    window.clearTimeout(hoverTimer.current);
    setHoveredNodeId(null);
    if (id !== null) {
      hoverTimer.current = window.setTimeout(() => setHoveredNodeId(id), 160);
    }
  };
  useEffect(() => () => window.clearTimeout(hoverTimer.current), [xrayEnabled]);
  const xrayTarget = (id: string | null) => {
    if (!xrayEnabled || id === null) return null;
    if (scope && !scope.nodeIds.has(id) && !scope.contextIds.has(id))
      return null;
    const placed = layout.nodeById.get(id) ?? layout.contextGroupById.get(id);
    const summary = summaries.get(id);
    // Folded representatives do not have an authored schema.
    return placed && summary
      ? {
          entity: placed.entity,
          box: placed.worldBox,
          summary,
          selected: id === primaryId,
        }
      : null;
  };
  const xray = xrayTarget(hoveredNodeId) ?? xrayTarget(primaryId);

  const onKeyDown: KeyboardEventHandler<HTMLDivElement> = (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !xray) return;
    if (!(event.target instanceof HTMLElement)) return;
    const fromPreview = !!event.target.closest('[data-node-xray]');
    if (!fromPreview && !event.target.closest('[data-node-id]')) return;
    event.stopPropagation();
    previewNode(null);
    if (fromPreview && primaryId) {
      canvasRef.current
        ?.querySelector<HTMLElement>(
          `[data-node-id="${CSS.escape(primaryId)}"]`,
        )
        ?.focus({ preventScroll: true });
    }
    if (xray.selected) onClearSelection();
  };

  const onNodeMouseEnter: NodeMouseHandler<CanvasFlowNode> = (_, node) =>
    previewNode(xrayEnabled ? node.id : null);
  const onNodeMouseLeave = () => previewNode(null);
  const onNodeClick: NodeMouseHandler<CanvasFlowNode> = (_, node) => {
    // Clicking empty context paper clears selection just like the pane.
    if (getNodeStrategy(node.type)?.capabilities.isContainer)
      onClearSelection();
  };

  return {
    hoveredEdgeId,
    setHoveredEdgeId,
    xray,
    onKeyDown,
    onNodeMouseEnter,
    onNodeMouseLeave,
    onNodeClick,
  };
}
