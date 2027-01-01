import {
  useCallback,
  useState,
  type ComponentPropsWithRef,
  type Ref,
} from 'react';
import { Button } from '@evidence/desktop-ui-kit';
import type { Point } from '@evidence/canvas-interaction';

// One browser observer for the transformed HTML targets, including edge-label
// portals. The implicit root also accounts for clipping by the temporary pane.
const visibilityListeners = new WeakMap<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;

export function useCanvasTabStop<T extends HTMLElement>(
  enabled = true,
  outerRef?: Ref<T>,
) {
  const [visible, setVisible] = useState(false);
  const ref = useCallback(
    (element: T | null) => {
      if (!element) return;
      observer ??= new IntersectionObserver(
        (entries) => {
          for (const { target, intersectionRatio } of entries)
            visibilityListeners.get(target)?.(intersectionRatio > 0);
        },
        // Zero-area contact with the clip boundary does not make a tab stop.
        { threshold: Number.EPSILON },
      );
      visibilityListeners.set(element, setVisible);
      observer.observe(element);
      const cleanup =
        typeof outerRef === 'function' ? outerRef(element) : undefined;
      if (outerRef && typeof outerRef !== 'function')
        outerRef.current = element;
      return () => {
        observer?.unobserve(element);
        visibilityListeners.delete(element);
        if (typeof outerRef === 'function') {
          if (cleanup) cleanup();
          else outerRef(null);
        } else if (outerRef) outerRef.current = null;
      };
    },
    [outerRef],
  );
  return { ref, tabIndex: enabled && visible ? 0 : -1 };
}

export function CanvasGraphButton({
  ref,
  ...props
}: ComponentPropsWithRef<'button'>) {
  const tabStop = useCanvasTabStop<HTMLButtonElement>(true, ref);
  return <button {...props} {...tabStop} />;
}

export function CanvasGraphStyledButton({
  ref,
  ...props
}: ComponentPropsWithRef<typeof Button>) {
  const tabStop = useCanvasTabStop<HTMLButtonElement>(true, ref);
  return <Button {...props} {...tabStop} />;
}

// Test the actual polyline in world coordinates. A route's bounding box (and
// likewise its midpoint) can disagree with whether any segment is on screen.
export function routeInCanvas(
  route: readonly Point[],
  [x, y, zoom]: readonly [number, number, number],
  width: number,
  height: number,
  radius: number,
): boolean {
  if (width <= 0 || height <= 0) return false;
  const left = -x / zoom;
  const right = (width - x) / zoom;
  const top = -y / zoom;
  const bottom = (height - y) / zoom;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!;
    const b = route[i]!;
    if (
      Math.max(a.x, b.x) <= left - radius ||
      Math.min(a.x, b.x) >= right + radius ||
      Math.max(a.y, b.y) <= top - radius ||
      Math.min(a.y, b.y) >= bottom + radius
    )
      continue;
    // Expand each side by the stroke radius. Test the four round corners
    // separately so that an expanded bounding box does not create blind stops.
    if (
      crossesBox(a, b, left - radius, top, right + radius, bottom) ||
      crossesBox(a, b, left, top - radius, right, bottom + radius) ||
      nearSegment(a, b, left, top, radius) ||
      nearSegment(a, b, left, bottom, radius) ||
      nearSegment(a, b, right, top, radius) ||
      nearSegment(a, b, right, bottom, radius)
    )
      return true;
  }
  return false;
}

function crossesBox(
  a: Point,
  b: Point,
  left: number,
  top: number,
  right: number,
  bottom: number,
) {
  if (
    Math.max(a.x, b.x) <= left ||
    Math.min(a.x, b.x) >= right ||
    Math.max(a.y, b.y) <= top ||
    Math.min(a.y, b.y) >= bottom
  )
    return false;
  if (a.x === b.x || a.y === b.y) return true;
  const tx1 = (left - a.x) / (b.x - a.x);
  const tx2 = (right - a.x) / (b.x - a.x);
  const ty1 = (top - a.y) / (b.y - a.y);
  const ty2 = (bottom - a.y) / (b.y - a.y);
  return (
    Math.max(0, Math.min(tx1, tx2), Math.min(ty1, ty2)) <
    Math.min(1, Math.max(tx1, tx2), Math.max(ty1, ty2))
  );
}

function nearSegment(a: Point, b: Point, x: number, y: number, radius: number) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t =
    dx || dy
      ? Math.max(
          0,
          Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)),
        )
      : 0;
  return (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2 < radius ** 2;
}
