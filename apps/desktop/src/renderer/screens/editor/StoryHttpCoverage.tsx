import { useMemo } from 'react';
import type {
  DeliveryReviewRoute,
  LiveDeliveryPreview,
} from '@evidence/desktop-contracts/delivery';
import type { SourceStories } from './useSourceStories';

type Use = NonNullable<DeliveryReviewRoute['operationUses']>[number];

export function StoryHttpCoverage({
  analysis,
  storyId,
  steps,
  bindings,
}: {
  analysis: LiveDeliveryPreview | null;
  storyId: string;
  steps?: SourceStories['steps'];
  bindings?: ReadonlyMap<string, readonly { use: Use }[]>;
}) {
  const coverage = useMemo(() => {
    if (!analysis) return;
    const flow = analysis.storyFlows.find((flow) => flow.storyId === storyId);
    if (flow) {
      let bound = 0;
      for (const step of flow.steps) if (step.routeId !== null) bound++;
      return `${bound}/${flow.steps.length}`;
    }
    // Non-projected stories can reuse a system step in multiple scenes. Count
    // occurrences, not unique routes or their additional HTTP dependencies.
    if (!steps || !bindings) return;
    let bound = 0;
    for (const step of steps) {
      if (bindings.get(step.ref)?.some(({ use }) => use.origin === 'explicit'))
        bound++;
    }
    return `${bound}/${steps.length}`;
  }, [analysis, storyId, steps, bindings]);
  if (!coverage && !steps) return null;
  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      {coverage ? `HTTP 绑定 ${coverage} 步` : 'HTTP 绑定未核对'}
    </span>
  );
}
