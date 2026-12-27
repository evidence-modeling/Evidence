import path from 'node:path';
import { z } from 'zod';
import { checkWorkspacePath, workspacePaths } from '@evidence/model-io';
import {
  ModelingExecuteResponseSchema,
  type ModelingExecuteResponse as Result,
} from '@evidence/protocol/modeling';
import { createLocalConfig } from '../localConfig.js';
import { digestCanonicalJson } from '@evidence/schema';
import { workspaceIdentities } from '../lease.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const source = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const entry = z.strictObject({
  owner: digest,
  fingerprint: digest,
  expires: z.int(),
  before: source,
  after: source.optional(),
  pending: z.boolean(),
  result: ModelingExecuteResponseSchema.refine((result) =>
    ['committed', 'unchanged', 'denied', 'stale'].includes(result.status),
  ),
});
const book = z.strictObject({
  scope: digest,
  revision: z.int().nonnegative(),
  source,
  entries: z.array(entry).max(1024),
});
export type Entry = z.infer<typeof entry>;
export const lifetime = 24 * 60 * 60_000;
export function unknown(operationId: string): Result {
  return {
    status: 'unknown',
    operationId,
    operationRef: { kind: 'operation', id: operationId },
    verification: { tool: 'inspect', view: 'operation' },
  };
}
export function denied(operationId: string, reason: string): Result {
  return { operationId, status: 'denied', committed: false, reason };
}

function receiptStore(root: string, scope: string, actual: string) {
  const file = path.join(
    workspacePaths(root).cache,
    'modeling-operations.json',
  );
  const initial: z.infer<typeof book> = {
    scope,
    source: actual,
    revision: 0,
    entries: [],
  };
  checkWorkspacePath(root, file, 'file');
  const store = createLocalConfig(
    file,
    book,
    initial,
    '无法读取模型提交回执。',
  );
  const saved = store.read();
  return { file, store, state: saved.scope === scope ? saved : initial };
}

/** Reopening an editor may continue a durable receipt sequence, but never
 * rewrites recovery entries without the modeling queue's write authority. */
export function modelingReceiptRevision(
  root: string,
  modelId: string,
  actual: string,
): number {
  const scope = digestCanonicalJson([
    digestCanonicalJson(workspaceIdentities(root)),
    modelId,
  ]);
  const { state } = receiptStore(root, scope, actual);
  let revision = state.revision + Number(state.source !== actual);
  for (const entry of state.entries) {
    if (
      entry.pending &&
      entry.after === actual &&
      entry.result.status === 'committed'
    )
      revision = Math.max(revision, entry.result.base.revision);
  }
  return revision;
}

/** Access only inside the workspace queue and lease. A pending result is a
 * prediction, not evidence: never expose it without a matching disk revision. */
export function receipts(
  root: string,
  scope: string,
  actual: string,
  now: number,
  recovery?: { operationId: string; committed: boolean },
) {
  const { file, store, state } = receiptStore(root, scope, actual);
  const entries = new Map(state.entries.map((e) => [e.result.operationId, e]));
  const save = () => {
    checkWorkspacePath(root, file, 'file');
    store.save({ ...state, entries: [...entries.values()] });
  };
  for (const e of entries.values()) {
    if (!e.pending) continue;
    const id = e.result.operationId;
    if (e.after === actual && e.result.status === 'committed') {
      state.source = actual;
      state.revision = e.result.base.revision;
      e.pending = false;
      e.result.checks = [{ code: 'persistence.recovered', passed: true }];
      save();
    } else if (
      e.before === actual &&
      recovery?.operationId === id &&
      !recovery.committed
    ) {
      e.result = {
        status: 'denied',
        committed: false,
        operationId: id,
        reason: 'publication.rolled_back',
      };
      e.pending = false;
      save();
    }
  }
  if (state.source !== actual) state.revision++;
  return {
    revision: state.revision,
    uncertain: [...entries.values()].some((e) => e.pending),
    lookup(
      id: string,
      owner: string,
      fingerprint?: string,
    ): Result | undefined {
      const e = entries.get(id);
      if (!e) return;
      if (e.owner !== owner) return denied(id, 'operation.subject');
      if (fingerprint && e.fingerprint !== fingerprint)
        return denied(id, 'operation.reused');
      if (e.expires <= now || e.pending) return unknown(id);
      return e.result;
    },
    record(e: Entry) {
      for (const [id, old] of entries)
        if (!old.pending && old.expires <= now) entries.delete(id);
      entries.set(e.result.operationId, e);
      if (entries.size > 1024) throw Error('operation.capacity');
      if (!e.pending && e.result.status === 'committed') {
        state.source = e.after!;
        state.revision = e.result.base.revision;
      }
      save();
    },
  };
}
export type Receipts = ReturnType<typeof receipts>;
