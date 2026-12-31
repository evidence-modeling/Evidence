import type { DiscussionDecision } from '@evidence/desktop-contracts/discussions';

export function answerMeaning(text: string): DiscussionDecision['meaning'] {
  const answer = text.trim();
  if (/^(?:我也?)?(?:不知道|不清楚|待查)/u.test(answer)) return 'investigate';
  if (/^(?:公司)?(?:还没规定|没有规定|尚未决定|没有决定)/u.test(answer))
    return 'undecided';
  if (/各执一词|两边说法不同|双方说法(?:不同|冲突)/u.test(answer))
    return 'conflict';
  if (/^只(?:有)?(?:这笔|这一笔|这次|这个实例)/u.test(answer))
    return 'instance';
  return undefined;
}

export function permitsRevision(
  meaning: DiscussionDecision['meaning'],
  isolated: boolean,
) {
  return (
    !meaning || meaning === 'proposal' || (meaning === 'instance' && isolated)
  );
}
