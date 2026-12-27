import { randomUUID } from 'node:crypto';
import { createReadStoryProjection } from '@evidence/api/delivery';
import {
  commitModelDirectory,
  configForModelDirectory,
  ModelSourceChangedError,
  ModelTransactionUnknownError,
  recoverModelTransaction,
  resolveModelDirectorySnapshot,
  workspacePaths,
} from '@evidence/model-io';
import {
  createModelSession,
  createReadStorySynthesizer,
  type ModelSession,
} from '@evidence/model-session';
import { strictValidateDomainModel } from '@evidence/model-core';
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
import { readWorkspaceSnapshot } from '../workspaces.js';
import {
  receipts,
  lifetime,
  unknown,
  denied,
  type Entry,
  type Receipts,
} from './receipts.js';
import { References } from './inspect.js';
import { rehearse } from './rehearse.js';

const queue = new WorkspaceQueue();
type Snapshot = Awaited<ReturnType<typeof readWorkspaceSnapshot>>;
export interface OpenState {
  snapshot: Snapshot;
  session: ModelSession;
  base: ModelingBase;
  book: Receipts;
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
  ) {
    this.identity = digest(workspaceIdentities(root));
    this.model = workspacePaths(root).model;
  }
  private owned() {
    return this.identity === digest(workspaceIdentities(this.root));
  }
  run<T>(work: (current: OpenState) => Promise<T>): Promise<T> {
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
          this.session = createModelSession({
            document,
            maintainReads: createReadStorySynthesizer(
              createReadStoryProjection(
                () => configForModelDirectory(this.model).delivery,
              ),
            ),
          });
          this.layouts.set(this.session.getDocument(), snapshot.sourcePaths);
        }
        const base = { revision: this.revision, digest: digest(document) };
        return work({ snapshot, base, session: this.session, book });
      }),
    );
  }
  async publish(current: OpenState, op: Publication): Promise<Result> {
    const { snapshot, base, book } = current;
    const { operationId, owner, fingerprint } = op;
    if (book.uncertain) return unknown(operationId);
    if (!this.owned() || !op.verify())
      return denied(operationId, 'publication.revoked');
    const sourcePaths = this.layouts.get(op.document) ?? snapshot.sourcePaths;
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
    try {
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
        return unknown(operationId);
      op.adopt(checkpoint.id);
      this.revision = predicted.revision;
      this.source = saved.sourceDigest;
      this.layouts.set(op.document, actual.sourcePaths);
      result.checks = checks(actual.document, predicted, op.affected);
      book.record({ ...entry, pending: false });
      return result;
    } catch (error) {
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

function checks(
  document: DomainModelDocument,
  base: ModelingBase,
  affected: string[],
) {
  const results: Extract<Result, { status: 'committed' }>['checks'] = [
    { code: 'persistence.reread', passed: true },
  ];
  try {
    results.push({
      code: 'model.strict',
      passed: strictValidateDomainModel(document).valid,
    });
    const refs = new References();
    for (const id of affected) {
      const kind = document.journeys.some((j) => j.id === id)
        ? 'journey'
        : document.stories.some((s) => s.id === id)
          ? 'story'
          : undefined;
      if (!kind) continue;
      const ref = { kind, id: refs.issue(kind, id).id } as const;
      const replay = rehearse(document, { mode: 'replay', base, ref }, refs);
      const passed = 'passed' in replay && replay.passed;
      results.push({
        code: 'rehearsal.replay',
        passed,
        ...(!passed && {
          message:
            'gaps' in replay
              ? (replay.gaps[0]?.code ?? 'rehearsal.blocked')
              : 'rehearsal.unavailable',
        }),
      });
    }
  } catch {
    results.push({ code: 'verification.unavailable', passed: false });
  }
  return results;
}
