import type {
  ContextEntityAST,
  EntityAST,
  RelationshipAST,
} from '@evidence/schema';
import type { Point, Rect } from '../geometry.js';

import type { CanvasNodeType, ContextNodeType } from './nodeDescriptors.js';

export type CanvasViewMode = 'simplified' | 'standard';

export interface LayoutNode {
  nodeId: string;
  nodeType: Exclude<CanvasNodeType, ContextNodeType>;
  entity: Exclude<EntityAST, ContextEntityAST>;
  box: Rect;
  worldBox: Rect;
  contextId: string | null;
  straddlesBoundary?: boolean;
}

export interface ContextLayoutGroup {
  contextId: string;
  nodeType: ContextNodeType;
  entity: ContextEntityAST;
  box: Rect;
  worldBox: Rect;
  titleBox: Rect;
  nodeIds: readonly string[];
}

export interface LayoutEdgeRoute {
  startPoint: Point;
  bendPoints: readonly Point[];
  endPoint: Point;
}

export type LayoutEdgeKind = RelationshipAST['kind'] | 'role_refs';

export interface LayoutEdge {
  relationshipId: string;
  kind: LayoutEdgeKind;
  flowKind?: import('@evidence/schema').RelationshipFlowKind;
  sourceRef: string;
  targetRef: string;
  points: readonly Point[];
  route: LayoutEdgeRoute;
  dashed: boolean;
  arrow: boolean;
  crossContext: boolean;
  label: string;
}

export interface FulfillmentPairEdge {
  id: string;
  requestId: string;
  confirmationId: string;
  points: readonly Point[];
}

export interface ResponsibilityLink {
  sourceRef: string;
  roleId: string;
  kind: 'contract_party' | 'responsibility';
}

export interface DomainGraphLayout {
  bounds: Rect;
  nodes: readonly LayoutNode[];
  nodeById: ReadonlyMap<string, LayoutNode>;
  contextGroups: readonly ContextLayoutGroup[];
  contextGroupById: ReadonlyMap<string, ContextLayoutGroup>;
  edges: readonly LayoutEdge[];
  edgeById: ReadonlyMap<string, LayoutEdge>;
  fulfillmentPairs: readonly FulfillmentPairEdge[];
  responsibilityLinks: readonly ResponsibilityLink[];
}
