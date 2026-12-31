export function transitionOpacity(cut, frame, enabled = true) {
  const { type, frames } = cut.transition;
  if (!enabled || type !== 'dissolve' || frame >= frames) return 1;
  return (frame + 1) / (frames + 1);
}
