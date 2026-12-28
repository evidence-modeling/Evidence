import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHarnessTelemetry } from '@evidence/agent';
import type {
  ModelingWorkbenchAction,
  ModelingWorkbenchEvent,
  ModelingWorkbenchReview,
  ModelingWorkbenchSelection,
} from '@evidence/protocol/modeling';
import {
  createWorkspace,
  openEditor,
  openModelingWorkbench,
  readWorkspaceSnapshot,
  type ModelingWorkbench,
  type WorkbenchPromptFactory,
  type WorkspaceEditor,
} from '@evidence/runtime';
import type { DomainModelDocument } from '@evidence/schema';

/** Keep grants, revision binding and durable snapshots outside the model runner. */
export async function withReviewWorkspace<T>(
  document: DomainModelDocument,
  use: (workspace: ReviewWorkspace) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'evidence-review-eval-'));
  try {
    await createWorkspace(root, document, { githubWorkflows: false });
    const editor = await openEditor(root);
    try {
      const telemetry = await createHarnessTelemetry({});
      return await use({
        editor,
        async snapshot() {
          const persisted = await readWorkspaceSnapshot(root);
          return {
            document: persisted.document,
            sourceDigest: persisted.sourceDigest,
            revision: editor.state().persistedRevision,
          };
        },
        async workbench({ selection, prompt, mode = 'W', approveEach }) {
          const taskId = randomUUID();
          const events: ModelingWorkbenchEvent[] = [];
          const workbench = await openModelingWorkbench(editor, {
            taskId,
            selection,
            prompt,
            telemetry,
            authorize: () => ({
              task: taskId,
              client: 'review-eval',
              subject: 'reviewer',
              approver: 'reviewer',
              mode,
              contexts: 'all',
              createContexts: mode === 'W',
              expires: Number.MAX_SAFE_INTEGER,
              approveEach,
            }),
            notify: (event) => events.push(event),
          });
          return {
            workbench,
            events,
            run: (action) => workbench.run(randomUUID(), action),
            async review(
              text,
              target,
              revision = editor.state().persistedRevision,
            ) {
              const turnId = randomUUID();
              await workbench.run(
                turnId,
                { kind: 'prompt', text, review: { revision, target } },
                { trustedUserInput: true },
              );
              // Only the SE01 host grants the new receipt relationship. The
              // model cannot authorize its own proposal or confirm facts.
              if (
                target.kind !== 'variation' ||
                target.variationKind !== 'roleify_and_invert_dependency' ||
                approveEach
              )
                return;
              const pending = events.findLast(
                (e) => e.turnId === turnId && e.kind === 'task.blocked',
              );
              if (
                pending?.kind !== 'task.blocked' ||
                pending.reason !== 'approval'
              )
                return;
              const proposal = pending.proposal;
              if (!proposal || proposal.facts) return;
              const checked = events.findLast(
                (e) =>
                  e.turnId === turnId &&
                  e.kind === 'draft.checked' &&
                  e.operationId === proposal.operationId,
              );
              if (
                checked?.kind !== 'draft.checked' ||
                checked.requiredApprovals.length !== 1 ||
                checked.requiredApprovals[0]?.ref.kind !== 'relationship'
              )
                return;
              await workbench.decide({
                proposalRef: proposal.proposalRef,
                digest: proposal.digest,
                approved: true,
              });
            },
          };
        },
      });
    } finally {
      await editor.close(true);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

interface ReviewWorkspace {
  editor: WorkspaceEditor;
  snapshot(): Promise<{
    document: DomainModelDocument;
    sourceDigest: string;
    revision: number;
  }>;
  workbench(options: {
    selection?: ModelingWorkbenchSelection;
    prompt?: WorkbenchPromptFactory;
    mode?: 'R' | 'W';
    approveEach?: true;
  }): Promise<{
    workbench: ModelingWorkbench;
    events: ModelingWorkbenchEvent[];
    run(action: ModelingWorkbenchAction): Promise<void>;
    review(
      text: string,
      target: ModelingWorkbenchReview['target'],
      revision?: number,
    ): Promise<void>;
  }>;
}
