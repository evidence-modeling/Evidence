import type { Point, Size } from '../geometry.js';
import type { CanvasNodeType } from '../layout/nodeDescriptors.js';

/** Layout geometry before flattening. Children and routes are owner-local. */
export interface LayoutTreeNode extends Partial<Point>, Size {
  id: string;
  /** Absent on the synthetic layout root. */
  nodeType?: CanvasNodeType;
  straddlesBoundary?: boolean;
  children?: LayoutTreeNode[];
  edges?: LayoutTreeEdge[];
}

export interface LayoutTreeEdge {
  id: string;
  sourceId: string;
  targetId: string;
  points?: Point[];
}
