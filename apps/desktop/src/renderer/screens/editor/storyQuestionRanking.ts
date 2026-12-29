import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';
import type { TriageItem } from '@evidence/desktop-feature-story';
import type { Assumption, DisputePlayback } from '@evidence/schema';

export type ReviewDecision = Assumption | DisputePlayback;

export function chooseStoryQuestion({
  reviews,
  discussion,
  activeStep,
  decisionFor,
  canReview,
}: {
  reviews: readonly TriageItem[] | undefined;
  discussion: WorkbenchBusinessQuestion | undefined;
  activeStep: number | null;
  decisionFor: (item: TriageItem) => ReviewDecision | undefined;
  canReview: (item: TriageItem, decision: ReviewDecision) => boolean;
}) {
  let best:
    | { item: TriageItem; decision: ReviewDecision; priority: number }
    | undefined;
  for (const item of reviews ?? []) {
    if (item.processed) continue;
    const decision = decisionFor(item);
    if (!decision || !canReview(item, decision)) continue;
    const impact = decision.type === 'assumption' ? decision.impact : undefined;
    const priority =
      (impact === 'high' ? 4 : impact === 'medium' ? 2 : 0) +
      Number(item.sequence === activeStep);
    if (!best || priority > best.priority) best = { item, decision, priority };
  }
  if (best && best.priority >= 4) return { kind: 'review' as const, ...best };
  if (discussion) return { kind: 'discussion' as const, item: discussion };
  return best ? { kind: 'review' as const, ...best } : undefined;
}
