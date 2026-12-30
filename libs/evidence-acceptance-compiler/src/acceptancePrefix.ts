import type { AcceptanceStep } from './types.js';

export function copyAcceptancePrefix(
  steps: readonly AcceptanceStep[],
  length: number,
): AcceptanceStep[] {
  // Branch-local capture aliases and truncated polls must not modify the author.
  const prefix = steps
    .slice(0, length)
    .map((step) => ({ ...step, captures: { ...step.captures } }));
  let refs: Set<string> | undefined;
  for (const step of prefix) {
    if (!step.asyncPoll) continue;
    const kept = (refs ??= new Set(prefix.map(({ ref }) => ref)));
    step.asyncPoll = {
      ...step.asyncPoll,
      results: step.asyncPoll.results.filter(({ afterStepRef }) =>
        kept.has(afterStepRef),
      ),
    };
  }
  return prefix;
}
