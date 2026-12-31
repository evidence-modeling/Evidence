import { compareText } from '@evidence/schema';

export interface DiscoveryLocation {
  readonly storyId: string;
  readonly stepRef?: string;
  readonly field?: string;
}

export interface DiscoveryCandidate<T> {
  readonly id: string;
  readonly fingerprint: string;
  /** Same target, kind of gap, and basis (not display text or a sample value). */
  readonly duplicates?: readonly string[];
  readonly action: 'inspect' | 'review' | 'ask';
  readonly impact: 'required' | 'high' | 'located' | 'explore';
  readonly reason: string;
  readonly locations?: readonly DiscoveryLocation[];
  readonly contextRef?: string;
  readonly subjectRefs?: readonly string[];
  readonly evidenceRefs: readonly string[];
  readonly handled?: boolean;
  readonly target: T;
}

export const discoveryKey = (...parts: string[]) => JSON.stringify(parts);

const impact = { required: 0, high: 1, located: 2, explore: 3 } as const;

/** Pick one action within the user's task. Handled reviews still own their gaps. */
export function selectDiscovery<T>(
  candidates: readonly DiscoveryCandidate<T>[],
  focus: {
    readonly intent?: 'stop' | 'answer' | 'discover';
    readonly location?: DiscoveryLocation;
    readonly contextRef?: string;
    readonly subjectRef?: string;
  } = {},
): DiscoveryCandidate<T> | undefined {
  if (focus.intent === 'stop') return;
  const distance = (candidate: DiscoveryCandidate<T>) => {
    if (focus.location) {
      const { storyId, stepRef, field } = focus.location;
      let best = Infinity;
      for (const location of candidate.locations ?? []) {
        if (location.storyId !== storyId) continue;
        if (field && location.field && location.field !== field) continue;
        best = Math.min(
          best,
          stepRef && stepRef === location.stepRef
            ? field && field === location.field
              ? 0
              : 1
            : 2,
        );
      }
      return best;
    }
    if (focus.subjectRef && candidate.subjectRefs?.includes(focus.subjectRef))
      return 1;
    if (focus.contextRef)
      return candidate.contextRef === focus.contextRef ? 3 : Infinity;
    return focus.subjectRef ? Infinity : 4;
  };
  const owned = new Set<string>();
  for (const candidate of candidates)
    if (candidate.action === 'review' && distance(candidate) !== Infinity)
      for (const key of candidate.duplicates ?? []) owned.add(key);
  let best: DiscoveryCandidate<T> | undefined;
  let bestRank = Infinity;
  for (const candidate of candidates) {
    if (
      candidate.handled ||
      (focus.intent === 'answer' && candidate.action !== 'inspect')
    )
      continue;
    if (
      candidate.action === 'ask' &&
      candidate.duplicates?.some((key) => owned.has(key))
    )
      continue;
    const proximity = distance(candidate);
    if (proximity === Infinity) continue;
    const rank =
      (impact[candidate.impact] - (candidate.action === 'inspect' ? 4 : 0)) *
        5 +
      proximity;
    if (
      rank < bestRank ||
      (rank === bestRank &&
        best &&
        (compareText(candidate.id, best.id) ||
          compareText(candidate.fingerprint, best.fingerprint)) < 0)
    ) {
      bestRank = rank;
      best = candidate;
    }
  }
  return best;
}
