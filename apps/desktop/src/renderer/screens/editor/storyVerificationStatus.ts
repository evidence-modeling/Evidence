import type { StoryRehearsal } from '@evidence/desktop-contracts/story';

type Status = StoryRehearsal['status'];

export const verificationLabel = {
  passed: '验证通过',
  failed: '验证失败',
  incomplete: '验证未完成',
  narrative_only: '仅叙述',
} satisfies Record<Status, string>;

export const verificationTone = {
  passed: 'text-success',
  failed: 'text-destructive',
  incomplete: 'text-warning',
  narrative_only: 'text-muted-foreground',
} satisfies Record<Status, string>;

export function verificationStatus(run: StoryRehearsal): Status {
  if (run.status !== 'passed') return run.status;
  // Every occurrence must have an observation, including expected refusals and deletes.
  return run.passed &&
    !run.gaps.length &&
    run.steps.length > 0 &&
    run.steps.length === run.results.length &&
    run.steps.every(({ sceneId, stepId }, i) => {
      const result = run.results[i]!;
      return result.sceneId === sceneId && result.stepId === stepId;
    })
    ? 'passed'
    : 'incomplete';
}

export function modelingVerificationStatus(run: {
  verificationStatus?: Status;
  passed: boolean;
  compiledCount: number;
  totalCount: number;
  gaps?: readonly { code: string }[];
  firstFailure?: unknown;
}): Status {
  if (run.verificationStatus && run.verificationStatus !== 'passed')
    return run.verificationStatus;
  if (
    run.passed &&
    run.totalCount > 0 &&
    run.compiledCount === run.totalCount &&
    !run.gaps?.length &&
    !run.firstFailure
  )
    return 'passed';
  // Retained receipts may only have the old boolean. Missing inputs and failed
  // assertions can share a gap code, so do not infer a failure from it.
  return run.totalCount === 0 && run.gaps?.[0]?.code === 'no_steps'
    ? 'narrative_only'
    : 'incomplete';
}
