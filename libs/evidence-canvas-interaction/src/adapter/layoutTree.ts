import type { Point, Size } from '../geometry.js';
import type { CanvasNodeType } from '../layout/nodeDescriptors.js';

export interface LayoutTreeNode extends Partial<Point>, Size {
  id: string;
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
