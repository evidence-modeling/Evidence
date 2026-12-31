export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const clamp = (value: number): number => Math.max(0, Math.round(value));

export const intersectRects = (
  left: CaptureRect,
  right: CaptureRect,
): CaptureRect | null => {
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const rightEdge = Math.min(left.x + left.width, right.x + right.width);
  const bottomEdge = Math.min(left.y + left.height, right.y + right.height);
  const width = rightEdge - x;
  const height = bottomEdge - y;

  if (width <= 0 || height <= 0) {
    return null;
  }

  return {
    x: clamp(x),
    y: clamp(y),
    width: clamp(width),
    height: clamp(height),
  };
};

export const insetRect = (
  rect: CaptureRect,
  inset: { top: number; left: number },
): CaptureRect => ({
  x: rect.x + inset.left,
  y: rect.y + inset.top,
  width: Math.max(1, rect.width - inset.left),
  height: Math.max(1, rect.height - inset.top),
});

export const resolveCaptureRect = ({
  target,
  stage,
  viewport,
  viewportInset,
}: {
  target: CaptureRect | null;
  stage: CaptureRect | null;
  viewport: CaptureRect;
  viewportInset: number;
}): CaptureRect | null => {
  const visible = insetRect(viewport, {
    top: viewportInset,
    left: viewportInset,
  });
  const content = target ?? stage;

  if (content === null) {
    return null;
  }

  return intersectRects(content, visible);
};
