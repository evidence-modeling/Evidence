import {
  createHarnessTelemetry,
  type BuiltinPiLaunchConfig,
} from '@evidence/agent';
import { createWorkbenchPromptFactory } from '@evidence/runtime';
import type { ProviderResponse } from 'promptfoo';
import { z } from 'zod';
import type { ReviewEvidence } from '../graders/reviewAssertions.js';
import { withReviewWorkspace } from '../harness/reviewWorkbench.js';
import {
  liveReviewCaseIds,
  reviewCase,
} from '../localRegression/reviewCases.js';

// A19 depends on a concurrent host edit and a pending approval. Its deterministic
// case controls both; asking Pi to simulate that race would not exercise it.
const liveCaseId = z.enum(liveReviewCaseIds);

export async function runReviewEvaluation(
  candidate: unknown,
  request: string,
  launch: (root: string) => BuiltinPiLaunchConfig,
  signal?: AbortSignal,
): Promise<ProviderResponse> {
  const id = liveCaseId.parse(candidate);
  signal?.throwIfAborted();
  const { document, selection, target, mode } = await reviewCase(id);
  return withReviewWorkspace(document, async (workspace) => {
    const before = await workspace.snapshot();
    const telemetry = await createHarnessTelemetry({});
    const handle = await workspace.workbench({
      selection,
      mode,
      prompt: createWorkbenchPromptFactory(
        async (root) => launch(root),
        telemetry,
      ),
    });
    const cancel = () => handle.workbench.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      signal?.throwIfAborted();
      if (target) await handle.review(request, target);
      else await handle.run({ kind: 'prompt', text: request });
      signal?.throwIfAborted();
      const after = await workspace.snapshot();
      const events = handle.workbench.snapshot().events;
      // The host's decision emits another finish event without a model reply.
      const reply = events.findLast(
        (event) => event.kind === 'task.finished' && event.answer !== undefined,
      );
      const review: ReviewEvidence = { before, after, events };
      const providerFailed = events.some(
        (event) =>
          event.kind === 'task.blocked' && event.code === 'provider_error',
      );
      return {
        output: reply?.kind === 'task.finished' ? (reply.answer ?? '') : '',
        ...(providerFailed && {
          error: 'The modeling provider could not complete the review turn.',
        }),
        metadata: { review },
      };
    } finally {
      signal?.removeEventListener('abort', cancel);
      await handle.workbench.close();
    }
  });
}
