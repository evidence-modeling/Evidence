import { randomUUID } from 'node:crypto';
import {
  commitModelDirectory,
  ModelSourceChangedError,
  ModelTransactionUnknownError,
  recoverModelTransaction,
  resolveModelDirectorySnapshot,
  workspacePaths,
} from '@evidence/model-io';
import { createModelSession, type ModelSession } from '@evidence/model-session';
import {
  digestCanonicalJson as digest,
  type DomainModelDocument,
} from '@evidence/schema';
import type {
  ModelingExecuteResponse as Result,
  ModelingBase,
  ModelingRef,
} from '@evidence/protocol/modeling';
import { workspaceIdentities, withWorkspaceLease } from '../lease.js';
import { WorkspaceQueue } from '../workspaceOwner.js';
import type { PersistedModel } from '../livePersistence.js';
import { readWorkspaceSnapshot } from '../workspaces.js';
import {
  receipts,
  lifetime,
  unknown,
  denied,
  type Entry,
  type Receipts,
} from './receipts.js';
import {
  createSnapshotReplay,
  replayFlowsFor,
  type EntitlementPolicy,
} from './rehearse.js';
import {
  measureStage,
  stageEnd,
  type ObserveModelingStage,
} from './workbenchTrace.js';

const queue = new WorkspaceQueue();
type Snapshot = Awaited<ReturnType<typeof readWorkspaceSnapshot>>;
export interface OpenState {
  snapshot: Snapshot;
  session: ModelSession;
  base: ModelingBase;
  book: Receipts;
}
export type VerifiedModelingSave = Pick<
  PersistedModel,
  'document' | 'sourceDigest'
> & {
  sourcePaths: Snapshot['sourcePaths'];
};
export interface ActiveModelingEditor {
  read(): Promise<{
    snapshot: Snapshot;
    revision: number;
    session: ModelSession;
    recovery?: { operationId: string; committed: boolean };
  }>;
  layout(document: DomainModelDocument): Snapshot['sourcePaths'];
  publish(
    current: OpenState,
    write: () => Promise<VerifiedModelingSave>,
    adopt: () => void,
  ): Promise<VerifiedModelingSave>;
}
export interface Publication {
  operationId: string;
  owner: string;
  fingerprint: string;
  document: DomainModelDocument;
  changes: ModelingRef[];
  verify: () => boolean;
  adopt: (checkpointId: string) => void;
  affected: string[];
  /** Persisted verification can use witnessed journeys instead of a fragment. */
  replayFlows?: string[];
}
export class Workspace {
  private readonly identity: string;
  private readonly model: string;
  private session?: ModelSession;
  private source?: string;
  private modelId?: string;
  private revision = 0;
  private readonly layouts = new WeakMap<
    DomainModelDocument,
    ReadonlyMap<string, string>
  >();
  constructor(
    readonly root: string,
    readonly now: () => number,
    private readonly editor?: ActiveModelingEditor,
    private readonly authorizeEntitlement?: EntitlementPolicy,
  ) {
    this.identity = digest(workspaceIdentities(root));
    this.model = workspacePaths(root).model;
  }
  private owned() {
    return this.identity === digest(workspaceIdentities(this.root));
  }
  run<T>(work: (current: OpenState) => Promise<T>): Promise<T> {
    const editor = this.editor;
    if (editor)
      return queue.run([this.root], async () => {
        const { snapshot, revision, session, recovery } = await editor.read();
        const { document, sourceDigest } = snapshot;
        if (!this.owned()) throw Error('workspace.replaced');
        return work({
          snapshot,
          session,
          base: { revision, digest: digest(document) },
          book: receipts(
            this.root,
            digest([this.identity, document.manifest.id]),
            sourceDigest,
            this.now(),
            recovery,
          ),
        });
      });
    return queue.run([this.root], () =>
      withWorkspaceLease([this.root], async () => {
        if (!this.owned()) throw Error('workspace.replaced');
        const recovery = await recoverModelTransaction(this.model);
        const snapshot = await readWorkspaceSnapshot(this.root);
        const { document, sourceDigest } = snapshot;
        if (
          !this.owned() ||
          (this.modelId && this.modelId !== document.manifest.id)
        )
          throw Error('workspace.replaced');
        this.modelId = document.manifest.id;
        const book = receipts(
          this.root,
          digest([this.identity, this.modelId]),
          sourceDigest,
          this.now(),
          recovery,
        );
        if (
          !this.session ||
          this.source !== sourceDigest ||
          book.revision > this.revision
        ) {
          this.revision = Math.max(
            book.revision,
            this.source && this.source !== sourceDigest
              ? this.revision + 1
              : this.revision,
          );
          this.source = sourceDigest;
          this.session = createModelSession({ document });
          this.layouts.set(this.session.getDocument(), snapshot.sourcePaths);
        }
        const base = { revision: this.revision, digest: digest(document) };
        return work({ snapshot, base, session: this.session, book });
      }),
    );
  }
  async publish(
    current: OpenState,
    op: Publication,
    observe?: ObserveModelingStage,
  ): Promise<Result> {
    const { snapshot, base, book } = current;
    const { operationId, owner, fingerprint } = op;
    if (book.uncertain) return unknown(operationId);
    if (!this.owned() || !op.verify())
      return denied(operationId, 'publication.revoked');
    const sourcePaths =
      this.editor?.layout(op.document) ??
      this.layouts.get(op.document) ??
      snapshot.sourcePaths;
    const ordered = resolveModelDirectorySnapshot(op.document, sourcePaths);
    const predicted = {
      revision: base.revision + 1,
      digest: digest(ordered.document),
    };
    if (predicted.digest === base.digest)
      return {
        status: 'unchanged',
        operationId,
        committed: false,
        base,
        refs: [],
      };
    const checkpoint = { kind: 'checkpoint' as const, id: randomUUID() };
    const result: Extract<Result, { status: 'committed' }> = {
      status: 'committed',
      committed: true,
      operationId,
      checkpoint,
      base: predicted,
      changes: op.changes,
      checks: [],
    };
    const entry: Entry = {
      owner,
      fingerprint,
      expires: this.now() + lifetime,
      before: snapshot.sourceDigest,
      pending: true,
      result,
    };
    let persisted = false;
    const write = async (): Promise<VerifiedModelingSave> => {
      const saved = await commitModelDirectory(this.model, op.document, {
        expectedDigest: snapshot.sourceDigest,
        sourcePaths,
        transaction: {
          operationId,
          prepared: (after) => {
            entry.after = after;
            book.record(entry);
          },
          beforePublish: () => {
            if (!this.owned() || !op.verify())
              throw Error('publication.revoked');
          },
        },
      });
      persisted = true;
      const actual = await readWorkspaceSnapshot(this.root);
      if (
        !this.owned() ||
        actual.sourceDigest !== saved.sourceDigest ||
        actual.sourceDigest !== entry.after ||
        digest(actual.document) !== predicted.digest
      )
        throw new ModelTransactionUnknownError();
      return actual;
    };
    const adopt = () => op.adopt(checkpoint.id);
    const finishCommit = stageEnd(observe, 'commit', operationId);
    let measuredCommit = false;
    try {
      let actual: VerifiedModelingSave;
      if (this.editor)
        actual = await this.editor.publish(current, write, adopt);
      else {
        actual = await write();
        adopt();
        this.revision = predicted.revision;
        this.source = actual.sourceDigest;
        this.layouts.set(op.document, actual.sourcePaths);
      }
      finishCommit?.(result);
      measuredCommit = true;
      const rehearsals = checkPublication(
        result.checks,
        actual.document,
        predicted,
        op,
        observe,
        operationId,
        this.authorizeEntitlement,
      );
      book.record({ ...entry, pending: false });
      // Like the story diff, titles belong to the authorized session, not the
      // durable save journal, which can be reopened with narrower permissions.
      return rehearsals ? { ...result, rehearsals } : result;
    } catch (error) {
      if (!measuredCommit)
        finishCommit?.({
          status:
            persisted || error instanceof ModelTransactionUnknownError
              ? 'unknown'
              : error instanceof ModelSourceChangedError
                ? 'stale'
                : op.verify()
                  ? 'failed'
                  : 'cancelled',
        });
      if (
        persisted ||
        error instanceof ModelTransactionUnknownError ||
        !this.owned()
      )
        return unknown(operationId);
      if (error instanceof ModelSourceChangedError) {
        const latest = await readWorkspaceSnapshot(this.root);
        const stale: Result = {
          status: 'stale',
          operationId,
          committed: false,
          base: {
            revision: base.revision + 1,
            digest: digest(latest.document),
          },
          reason: 'source.changed',
        };
        if (entry.after)
          book.record({ ...entry, pending: false, result: stale });
        return stale;
      }
      const failure = {
        status: 'denied',
        operationId,
        committed: false,
        reason: op.verify() ? 'publication.failed' : 'publication.revoked',
      } as const;
      if (entry.after) {
        try {
          book.record({ ...entry, pending: false, result: failure });
        } catch {
          return unknown(operationId);
        }
      }
      return failure;
    }
  }
}

type Commit = Extract<Result, { status: 'committed' }>;

function checkPublication(
  results: Commit['checks'],
  document: DomainModelDocument,
  base: ModelingBase,
  { replayFlows, affected }: Publication,
  observe?: ObserveModelingStage,
  operationId?: string,
  authorizeEntitlement?: EntitlementPolicy,
) {
  let rehearsals: Commit['rehearsals'];
  results.push({ code: 'persistence.reread', passed: true });
  try {
    const snapshot = createSnapshotReplay(document, base, authorizeEntitlement);
    results.push({ code: 'model.strict', passed: snapshot.valid });
    if (!affected.length && !replayFlows?.length) return;
    const flows = replayFlows
      ? replayFlows.map((id) => {
          const plan = snapshot.sources.root(id);
          if (!plan) throw Error('FLOW_NOT_FOUND');
          return {
            id,
            title: plan.title,
            kind: plan.source.composition
              ? ('journey' as const)
              : ('story' as const),
          };
        })
      : replayFlowsFor(snapshot.sources, new Set(affected));
    for (const { id, kind, title } of flows) {
      const replay = measureStage(
        observe,
        'rehearse',
        operationId,
        () =>
          snapshot.replay(kind, id) ?? {
            status: 'unavailable' as const,
            passed: false,
          },
      );
      const { passed } = replay;
      const run = replay.status === 'ok' ? replay : undefined;
      (rehearsals ??= []).push({
        kind,
        title,
        passed,
        verificationStatus: run?.verificationStatus ?? 'incomplete',
        compiledCount: run?.compiledCount ?? 0,
        totalCount: run?.totalCount ?? 0,
      });
      results.push({
        code: 'rehearsal.replay',
        passed,
        ...(!passed && {
          message:
            replay.status === 'ok'
              ? (replay.gaps[0]?.code ?? 'rehearsal.blocked')
              : 'rehearsal.unavailable',
        }),
      });
    }
  } catch {
    results.push({ code: 'verification.unavailable', passed: false });
  }
  return rehearsals;
}
