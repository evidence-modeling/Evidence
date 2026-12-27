import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import type { CollapsedContextProjection } from '@evidence/canvas-interaction';

import type { CanvasViewportFlow } from './canvasViewportGeometry';

interface CanvasViewportFoldOptions {
  canvasRef: RefObject<HTMLDivElement | null>;
  viewport: Pick<CanvasViewportFlow, 'getViewport' | 'setViewport'>;
  projection?: CollapsedContextProjection;
  keepAnchor: boolean;
  onFoldContext?: (id: string, collapsed: boolean) => void;
}

export function useCanvasViewportFold({
  canvasRef,
  viewport: { getViewport, setViewport },
  projection,
  keepAnchor,
  onFoldContext,
}: CanvasViewportFoldOptions) {
  const foldTrigger = useRef<{ id: string; anchor?: DOMRect } | null>(null);
  const collapsedContexts = useMemo(
    () =>
      JSON.stringify(
        [
          ...new Set(
            Array.from(projection?.placeholders.values() ?? []).flatMap(
              (items) => items.map((item) => item.contextId),
            ),
          ),
        ].sort(),
      ),
    [projection],
  );
  const foldAtButton = useCallback(
    (id: string, collapsed: boolean) => {
      const anchor = keepAnchor
        ? canvasRef.current
            ?.querySelector<HTMLElement>(
              `button[data-context-toggle="${CSS.escape(id)}"]`,
            )
            ?.getBoundingClientRect()
        : undefined;
      foldTrigger.current = { id, anchor };
      onFoldContext?.(id, collapsed);
    },
    [canvasRef, keepAnchor, onFoldContext],
  );
  useEffect(() => {
    const trigger = foldTrigger.current;
    if (!trigger) return;
    const frame = requestAnimationFrame(() => {
      const replacement = canvasRef.current?.querySelector<HTMLElement>(
        `button[data-context-toggle="${CSS.escape(trigger.id)}"]`,
      );
      if (replacement && trigger.anchor?.width) {
        const before = trigger.anchor;
        const after = replacement.getBoundingClientRect();
        const viewport = getViewport();
        void setViewport({
          ...viewport,
          x: viewport.x + before.left - after.left,
          y: viewport.y + before.top - after.top,
        });
      }
      replacement?.focus({ preventScroll: true });
      foldTrigger.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [canvasRef, collapsedContexts, getViewport, setViewport]);

  return { collapsedContexts, onFoldAtButton: onFoldContext && foldAtButton };
}
