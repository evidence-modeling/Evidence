import { useMemo } from 'react';
import { ViewportPortal } from '@xyflow/react';
import type {
  CollapsedContextProjection,
  ContextScope,
  DomainGraphLayout,
  Rect,
} from '@evidence/canvas-interaction';
import type { InquiryFocus } from '@evidence/desktop-contracts/agentIpc';
import type {
  ModelOverlay,
  OverlayChange,
} from '@evidence/desktop-contracts/canvas';
import type {
  DiagnosticIndex,
  DomainGraph,
  SensorIssue,
} from '@evidence/model-core';

import { ChangeRing, EdgeChangeHalo, edgeGuideBetween } from './canvasOverlay';
import { nodeBox } from './canvasViewportGeometry';
import { DiagnosticMarkers } from './DiagnosticMarkers';

interface CanvasViewportAnnotationsProps {
  graph: DomainGraph;
  layout: DomainGraphLayout;
  projection?: CollapsedContextProjection;
  scope: ContextScope | null;
  readingReceiptId?: string;
  canvasVisible: boolean;
  inquiryPreview?: InquiryFocus | null;
  overlay: ModelOverlay | null;
  diagnostics?: DiagnosticIndex;
  onOpenIssues?: (issues: readonly SensorIssue[]) => void;
}

export function CanvasViewportAnnotations({
  graph,
  layout,
  projection,
  scope,
  readingReceiptId,
  canvasVisible,
  inquiryPreview,
  overlay,
  diagnostics,
  onOpenIssues,
}: CanvasViewportAnnotationsProps) {
  const patchEdgeGuides = useMemo(() => {
    const guides = new Map<string, { path: string; change: OverlayChange }>();
    if (!overlay?.edgeMarks.size) return guides;
    const drawn = new Set(
      layout.edges.flatMap(({ relationshipId }) => [
        relationshipId,
        ...(projection?.edgeOrigins.get(relationshipId)?.relationshipIds ?? []),
      ]),
    );
    const removed = new Map(
      overlay.removedEdges.map((edge) => [edge.id, edge]),
    );
    for (const [id, change] of overlay.edgeMarks) {
      if (drawn.has(id)) continue;
      const edge = removed.get(id) ?? graph.getRelationship(id);
      if (!edge) continue;
      const source = nodeBox(layout, edge.sourceRef);
      const target = nodeBox(layout, edge.targetRef);
      if (source && target)
        guides.set(id, { path: edgeGuideBetween(source, target).path, change });
    }
    return guides;
  }, [graph, layout, overlay, projection?.edgeOrigins]);

  const changeRings = useMemo(
    () =>
      overlay === null
        ? []
        : [...overlay.marks.entries()].flatMap(([nodeId, change]) => {
            const item =
              layout.nodeById.get(nodeId) ??
              layout.contextGroupById.get(nodeId);
            return item === undefined ? [] : [{ nodeId, change, item }];
          }),
    [layout.nodeById, layout.contextGroupById, overlay],
  );

  const inquiryMarks = useMemo(() => {
    if (!canvasVisible || !inquiryPreview) return null;
    let refs: readonly string[];
    if (inquiryPreview.kind === 'relationship') {
      const edge = graph.getRelationship(inquiryPreview.edgeId);
      if (!edge) return null;
      const origins = projection?.edgeOrigins;
      const route =
        layout.edgeById.get(edge.id) ??
        (origins?.size
          ? layout.edges.find(({ relationshipId }) =>
              origins.get(relationshipId)?.relationshipIds.includes(edge.id),
            )
          : undefined);
      if (route)
        return (
          <polyline
            data-inquiry-edge-id={edge.id}
            points={route.points.map(({ x, y }) => `${x},${y}`).join(' ')}
            strokeWidth={4}
            vectorEffect="non-scaling-stroke"
          />
        );
      refs = [edge.sourceRef, edge.targetRef];
    } else refs = inquiryPreview.nodeIds;

    const boxes = new Map<string, Rect>();
    const foldedOwners = new Set<string>();
    for (const id of refs) {
      if (!graph.getEntity(id)) continue;
      const box = nodeBox(layout, id);
      if (box) boxes.set(id, box);
      else foldedOwners.add(projection?.hiddenOwners.get(id) ?? id);
    }
    if (foldedOwners.size && projection)
      for (const [id, summaries] of projection.placeholders) {
        if (!summaries.some(({ contextId }) => foldedOwners.has(contextId)))
          continue;
        const box = nodeBox(layout, id);
        if (box) boxes.set(id, box);
      }
    if (!boxes.size) return null;
    return [...boxes].map(([id, { x, y, width, height }]) => (
      <rect
        key={id}
        data-inquiry-node-id={id}
        x={x - 8}
        y={y - 8}
        width={width + 16}
        height={height + 16}
        rx={8}
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
    ));
  }, [canvasVisible, graph, inquiryPreview, layout, projection]);

  return (
    <ViewportPortal>
      <div
        className="absolute"
        style={{ zIndex: 6, left: 0, top: 0, pointerEvents: 'none' }}
      >
        {diagnostics !== undefined && onOpenIssues !== undefined ? (
          <DiagnosticMarkers
            index={diagnostics}
            layout={layout}
            scope={scope}
            readingReceiptId={readingReceiptId}
            onOpen={onOpenIssues}
          />
        ) : null}
        {patchEdgeGuides.size > 0 && (
          <svg
            aria-hidden="true"
            className="absolute left-0 top-0 size-px overflow-visible"
          >
            {[...patchEdgeGuides].map(([id, { change, path }]) => (
              <EdgeChangeHalo
                key={id}
                id={id}
                change={change}
                path={path}
                guide
              />
            ))}
          </svg>
        )}
        {changeRings.map(({ nodeId, change, item }) => (
          <ChangeRing
            key={`mark-${nodeId}`}
            id={nodeId}
            label={item.entity.label}
            box={item.worldBox}
            change={change}
          />
        ))}
        {inquiryMarks && (
          <svg
            aria-hidden="true"
            className="absolute left-0 top-0 size-px overflow-visible"
            fill="none"
            stroke="var(--color-info)"
            strokeDasharray="5 4"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {inquiryMarks}
          </svg>
        )}
      </div>
    </ViewportPortal>
  );
}
