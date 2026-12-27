import type { DomainGraphLayout, Rect } from '@evidence/canvas-interaction';
import type { ReactFlowInstance } from '@xyflow/react';

import type { CanvasFlowNode, CanvasFlowEdge } from './useReactFlowAdapter';

export type CanvasViewportFlow = ReactFlowInstance<
  CanvasFlowNode,
  CanvasFlowEdge
>;
export type CanvasBoard = 'reading' | 'detail' | 'model';

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 2;
export const FIT_PADDING = 0.08;

export const reducedMotion = (): boolean =>
  globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)')
    .matches === true;

export const nodeBox = (layout: DomainGraphLayout, id: string) =>
  layout.nodeById.get(id)?.worldBox ??
  layout.contextGroupById.get(id)?.worldBox;
export const centerOf = (box: Rect) => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});
