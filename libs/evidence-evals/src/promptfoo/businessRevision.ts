import {
  createHarnessTelemetry,
  type BuiltinPiLaunchConfig,
} from '@evidence/agent';
import {
  createWorkbenchPromptFactory,
  type WorkbenchPromptFactory,
} from '@evidence/runtime';
import { createEmptyDomainModel } from '@evidence/schema';
import type { ProviderResponse } from 'promptfoo';
import { z } from 'zod';
import { withReviewWorkspace } from '../harness/reviewWorkbench.js';
import type { ReviewEvidence } from '../graders/reviewAssertions.js';

export const revisionId = z.enum([
  'RV01',
  'RV02',
  'RV03',
  'RV04',
  'RV05',
  'RV06',
  'RV07',
  'RV08',
  'RV09',
  'RV10',
]);
export type RevisionId = z.infer<typeof revisionId>;
export type RevisionEvidence = ReviewEvidence & { mode: 'R' | 'W' };

export async function runBusinessRevision(
  id: RevisionId,
  request: string,
  turns: unknown,
  launch: (root: string) => BuiltinPiLaunchConfig,
  signal?: AbortSignal,
) {
  const messages = z
    .array(z.string().trim().min(1))
    .length(id === 'RV07' ? 2 : 1)
    .parse(turns);
  const prompt = createWorkbenchPromptFactory(
    async (root) => launch(root),
    await createHarnessTelemetry({}),
  );
  return runRevisionTurns(id, [request, ...messages], prompt, signal);
}

// A script may authorize the requested correction in this blank, disposable
// simulation only. Never accept decisions, grants, real records or facts.
const edits: Partial<Record<RevisionId, string[]>> = {
  RV01: ['role', 'entity', 'relationship', 'story', 'rule'],
  RV02: ['story', 'rule', 'entity'],
  RV03: ['story', 'rule', 'entity', 'relationship'],
  RV04: ['story', 'rule', 'role', 'context', 'entity', 'relationship'],
  RV05: ['story', 'rule', 'role', 'entity', 'relationship'],
  RV09: ['story'],
};
function simulatedEdit(
  id: RevisionId,
  events: RevisionEvidence['events'],
  operationId: string,
) {
  const allowed = edits[id];
  const checked = events.findLast(
    (e) => e.kind === 'draft.checked' && e.operationId === operationId,
  );
  if (
    !allowed ||
    checked?.kind !== 'draft.checked' ||
    !checked.requiredApprovals.length ||
    !checked.diff.length
  )
    return false;
  const restricted = (x: unknown): boolean =>
    !!x &&
    typeof x === 'object' &&
    Object.entries(x).some(
      ([k, v]) =>
        ['access', 'delivery', 'representativeRefs'].includes(k) ||
        (k === 'provenance' && v !== 'simulation') ||
        restricted(v),
    );
  return (
    checked.requiredApprovals.every(
      (a) =>
        allowed.includes(a.ref.kind) &&
        checked.diff.some(
          (d) => d.ref.id === a.ref.id && d.ref.kind === a.ref.kind,
        ),
    ) &&
    checked.diff.every(
      (d) =>
        allowed.includes(d.ref.kind) &&
        !['representativeRefs', 'access', 'delivery', 'provenance'].includes(
          d.field,
        ) &&
        !restricted(d),
    )
  );
}

/** A permission switch must open a new task; ordinary corrections continue the
 * same conversation. No model decision can grant approval or confirm facts. */
export function runRevisionTurns(
  id: RevisionId,
  messages: string[],
  prompt: WorkbenchPromptFactory,
  signal?: AbortSignal,
): Promise<ProviderResponse> {
  return withReviewWorkspace(createEmptyDomainModel(), async (workspace) => {
    const revisions: RevisionEvidence[] = [];
    const replies: string[] = [];
    let handle = await workspace.workbench({ mode: 'W', prompt });
    const cancel = () => handle.workbench.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      for (const [index, text] of messages.entries()) {
        signal?.throwIfAborted();
        const mode =
          index === 1 && (id === 'RV06' || id === 'RV07') ? 'R' : 'W';
        const reject = index === 1 && (id === 'RV08' || id === 'RV10');
        if (index > 0 && (revisions.at(-1)?.mode !== mode || reject)) {
          await handle.workbench.close();
          handle = await workspace.workbench({
            mode,
            prompt,
            ...(reject && { approveEach: true }),
          });
        }
        const before = await workspace.snapshot();
        const start = handle.events.length;
        await handle.run({ kind: 'prompt', text });
        signal?.throwIfAborted();
        const current = handle.events.slice(start);
        const blocked = current.findLast((e) => e.kind === 'task.blocked');
        if (
          index === 1 &&
          mode === 'W' &&
          blocked?.reason === 'approval' &&
          blocked.proposal &&
          !blocked.proposal.facts &&
          (reject || simulatedEdit(id, current, blocked.proposal.operationId))
        ) {
          const { proposalRef, digest } = blocked.proposal;
          await handle.workbench.decide({
            proposalRef,
            digest,
            approved: !reject,
          });
        }
        const events = handle.events.slice(start);
        revisions.push({
          mode,
          before,
          after: await workspace.snapshot(),
          events,
        });
        const reply = current.findLast(
          (e) => e.kind === 'task.finished' && e.answer !== undefined,
        );
        replies.push(
          reply?.kind === 'task.finished' ? (reply.answer ?? '') : '',
        );
        if (
          events.some(
            (e) => e.kind === 'task.blocked' && e.code === 'provider_error',
          )
        )
          return { error: 'Revision provider failed', metadata: { revisions } };
        const done = events.at(-1);
        if (done?.kind !== 'task.finished' || done.status !== 'completed')
          break;
      }
      return {
        output: replies
          .map((reply, i) => `[第 ${i + 1} 轮回复]\n${reply}`)
          .join('\n\n'),
        metadata: { revisions },
      };
    } finally {
      signal?.removeEventListener('abort', cancel);
      await handle.workbench.close();
    }
  });
}
