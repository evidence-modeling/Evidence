import type { RelationshipAST } from '@evidence/schema';

export type OverlayChange = 'added' | 'removed' | 'modified';

export interface ModelOverlay {
  marks: ReadonlyMap<string, OverlayChange>;
  edgeMarks: ReadonlyMap<string, OverlayChange>;
  removedEdges: readonly RelationshipAST[];
  contextRemovals: ReadonlyMap<string, { nodes: number; edges: number }>;
}
