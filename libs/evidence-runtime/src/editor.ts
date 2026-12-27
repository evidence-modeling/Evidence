import {
  resolveEffectiveRoutes,
  buildDeliveryRoutes,
  createReadStoryProjection,
} from '@evidence/api/delivery';
import { createHash, randomUUID } from 'node:crypto';
import {
  commitModelDirectory,
  configForModelDirectory,
  ModelSourceChangedError,
  ModelTransactionUnknownError,
  openWorkspace,
  recoverModelTransaction,
  resolveModelDirectorySnapshot,
} from '@evidence/model-io';
import {
  createModelSession,
  createReadStorySynthesizer,
  type ModelSessionEvent,
  type OperatorCommand,
  type TurnCheckpoint,
} from '@evidence/model-session';
import type { EditorFeedback } from './modeling/feedback.js';
import type { Request } from '@evidence/protocol';
import {
  compactCanonicalJson,
  equalJsonData,
  unescapeJsonPointerSegment,
  type DomainModelDocument,
} from '@evidence/schema';
import { assertValidDomainModel } from '@evidence/model-core';
import type { WorkspaceOwner } from './workspaceOwner.js';
import { acquireWorkspaceLease, workspaceIdentities } from './lease.js';
import {
  createLivePersistence,
  type PersistedModel,
  type PersistenceStatus,
} from './livePersistence.js';
import { workspaceFingerprint, readWorkspaceSnapshot } from './workspaces.js';
import type { ActiveModelingEditor } from './modeling/workspace.js';
import { modelingReceiptRevision } from './modeling/receipts.js';

export type EditRequest = Extract<
  Request,
  {
    method:
      | 'story.syncReads'
      | 'model.apply'
      | 'model.undo'
      | 'model.redo'
      | 'checkpoint.create'
      | 'checkpoint.restore'
      | 'assumption.resolve';
  }
>;
export type EditReceipt = {
  sessionId: string;
  operationId: string;
  revision: number;
  checkpointId?: string;
  data?: { createdIds: readonly string[] };
};
export type EditorState = {
  sessionId: string;
  revision: number;
  persistedRevision: number;
  sourceDigest: string;
  readOnly: boolean;
};
interface ImplementationSnapshot {
  document: DomainModelDocument;
  sourcePaths: ReadonlyMap<string, string>;
}
export interface WorkspaceEditor {
  readonly root: string;
  readonly modeling: ActiveModelingEditor;
  waitForPublication(): Promise<void>;
  state(): EditorState;
  status(): PersistenceStatus;
  checkSource(): Promise<boolean>;
  implementationSnapshot(
    document: DomainModelDocument,
    revision?: number,
  ): ImplementationSnapshot;
  snapshot(): EditorState & {
    document: DomainModelDocument;
    canUndo: boolean;
    canRedo: boolean;
    checkpoints: readonly TurnCheckpoint[];
    currentCheckpointId?: string;
  };
  hasOperation(id: string): boolean;
  edit(request: EditRequest): EditReceipt;
  flush(retry?: boolean): Promise<EditorState>;
  verifySaved(): Promise<void>;
  close(discard?: boolean, teardown?: () => Promise<void>): Promise<void>;
}
export class EditorError extends Error {
  readonly code: string;
  readonly currentRevision: number;
  constructor(code: string, revision: number) {
    super(code);
    this.code = code;
    this.currentRevision = revision;
  }
}
interface Options {
  owner?: WorkspaceOwner;
  readOnly?: boolean;
  expectedDigest?: string;
  applied?: (state: EditorState, feedback?: EditorFeedback) => void;
  persisted?: (model: PersistedModel) => void;
  status?: (status: PersistenceStatus) => void;
}
export async function openEditor(
  root: string,
  options: Options = {},
): Promise<WorkspaceEditor> {
  const owner = options.readOnly ? undefined : options.owner;
  owner?.assertHeld(root);
  const lock =
    options.readOnly || owner ? undefined : acquireWorkspaceLease([root]);
  const writable = !!(lock || owner);
  try {
    const identity = lock && JSON.stringify(workspaceIdentities(root));
    const ownsSource = () => {
      try {
        owner?.assertHeld(root);
        return (
          !identity || identity === JSON.stringify(workspaceIdentities(root))
        );
      } catch {
        return false;
      }
    };
    const workspace = openWorkspace(root);
    const recovered = writable
      ? await recoverModelTransaction(workspace.model)
      : undefined;
    const initial = await readWorkspaceSnapshot(root);
    if (
      !ownsSource() ||
      (options.expectedDigest !== undefined &&
        options.expectedDigest !== initial.sourceDigest)
    )
      throw new EditorError('SOURCE_CHANGED', 0);
    const projectReads = createReadStoryProjection(
      () => configForModelDirectory(workspace.model).delivery,
    );
    const model = createModelSession({
      document: initial.document,
      maintainReads: createReadStorySynthesizer(projectReads),
    });
    const sessionId = randomUUID();
    let savedSourcePaths = initial.sourcePaths;
    const layouts = new WeakMap<
      DomainModelDocument,
      ReadonlyMap<string, string>
    >();
    let lastDocument = model.getDocument();
    let lastSnapshot: ImplementationSnapshot = {
      document: initial.document,
      sourcePaths: initial.sourcePaths,
    };
    layouts.set(lastDocument, initial.sourcePaths);
    // Undo and checkpoint restoration reuse the original authoring document.
    const layoutFor = (document: DomainModelDocument) => {
      const existing = layouts.get(document);
      if (existing) return existing;
      layouts.set(document, savedSourcePaths);
      return savedSourcePaths;
    };
    const initialRevision = modelingReceiptRevision(
      root,
      initial.document.manifest.id,
      initial.sourceDigest,
    );
    let revision = initialRevision,
      persistedRevision = initialRevision,
      sourceDigest = initial.sourceDigest,
      closing = false,
      closed = false;
    let publication: Promise<void> | undefined;
    let recovery = recovered;
    const waitForPublication = async () => {
      if (publication) await publication.catch(() => undefined);
    };
    const fail = (code: string): never => {
      throw new EditorError(code, revision);
    };
    const state = () => ({
      sessionId,
      revision,
      persistedRevision,
      sourceDigest,
      readOnly: !writable,
    });
    const receipts = new Map<
      string,
      { digest: string; receipt: EditReceipt }
    >();
    const queue = createLivePersistence({
      id: sessionId,
      rootPath: initial.root,
      sourceDigest,
      initialRevision,
      async write(document, expectedDigest, sourcePaths) {
        try {
          if (!ownsSource())
            throw new ModelSourceChangedError('磁盘上的模型目录已变更。');
          const saved = await commitModelDirectory(workspace.model, document, {
            expectedDigest,
            sourcePaths,
          });
          if (document === model.getDocument()) {
            lastDocument = document;
            lastSnapshot = {
              document: saved.savedDocument,
              sourcePaths: saved.sourcePaths,
            };
          }
          return { success: true, ...saved };
        } catch (error) {
          return {
            success: false,
            error: String(error),
            ...(error instanceof ModelSourceChangedError
              ? { conflict: true as const }
              : {}),
          };
        }
      },
      publish: (status) => options.status?.(status),
      committed(saved) {
        persistedRevision = saved.revision;
        sourceDigest = saved.sourceDigest;
        savedSourcePaths = saved.sourcePaths ?? savedSourcePaths;
        options.persisted?.(saved);
      },
    });
    const checkSource = async () => {
      if (closed) return true;
      await waitForPublication();
      const ok = await queue.matchesDisk(async () => {
        await waitForPublication();
        const digest = await workspaceFingerprint(initial.root).catch(
          () => null,
        );
        return ownsSource() ? digest : null;
      });
      if (!ok && !closed) queue.markExternalChange();
      return ok;
    };
    const flush = async (retry = false) => {
      if (closed) fail('SESSION_CLOSED');
      if (publication) await publication;
      const result = await queue.flush(retry);
      if (!result.success || queue.status().kind === 'conflict')
        fail(
          queue.status().kind === 'conflict' ? 'SOURCE_CHANGED' : 'SAVE_FAILED',
        );
      return state();
    };
    const verifySaved = async () => {
      do {
        await flush();
        if (
          writable &&
          (!(await checkSource()) || queue.status().kind === 'conflict')
        )
          fail('SOURCE_CHANGED');
      } while (queue.hasPending());
    };
    const track = options.applied && trackCheckpointFeedback();
    let feedback: EditorFeedback | undefined;
    if (track)
      model.subscribe((event) => {
        if (event.type === 'document-changed') feedback = track(event);
      });
    const publishChange = () => {
      const document = model.getDocument();
      queue.enqueue({
        persistenceId: sessionId,
        revision,
        document,
        sourcePaths: layoutFor(document),
      });
      options.applied?.(state(), feedback);
      feedback = undefined;
    };
    const modeling: ActiveModelingEditor = {
      async read() {
        if (closing || closed) fail('SESSION_CLOSED');
        if (writable) {
          do {
            await verifySaved();
          } while (queue.hasPending());
        } else if (!(await checkSource())) fail('SOURCE_CHANGED');
        if (closing || closed) fail('SESSION_CLOSED');
        const document = model.getDocument();
        if (document !== lastDocument) {
          lastSnapshot = resolveModelDirectorySnapshot(
            document,
            layoutFor(document),
          );
          lastDocument = document;
        }
        return {
          snapshot: { ...initial, ...lastSnapshot, sourceDigest },
          revision,
          session: model,
          recovery,
        };
      },
      layout: layoutFor,
      publish(current, write, adopt) {
        if (
          closing ||
          closed ||
          !writable ||
          publication ||
          !ownsSource() ||
          revision !== current.base.revision ||
          sourceDigest !== current.snapshot.sourceDigest ||
          queue.hasPending()
        )
          throw new ModelSourceChangedError('编辑器版本已经变更。');
        const saving = Promise.resolve().then(async () => {
          try {
            const result = await write();
            adopt();
            ++revision;
            const document = model.getDocument();
            layouts.set(document, result.sourcePaths);
            lastDocument = document;
            lastSnapshot = result;
            recovery = undefined;
            options.applied?.(state(), feedback);
            feedback = undefined;
            queue.adopt({
              ...result,
              persistenceId: sessionId,
              rootPath: initial.root,
              revision,
            });
            return result;
          } catch (error) {
            if (error instanceof ModelTransactionUnknownError)
              queue.markExternalChange();
            throw error;
          } finally {
            publication = undefined;
          }
        });
        publication = saving.then(
          () => undefined,
          () => undefined,
        );
        return saving;
      },
    };
    return {
      modeling,
      waitForPublication,
      root: initial.root,
      status: queue.status,
      implementationSnapshot(document, queryRevision) {
        // Reuse the known layout when querying the editor's committed revision.
        const authoring =
          queryRevision === revision ? model.getDocument() : document;
        if (authoring !== lastDocument) {
          lastSnapshot = resolveModelDirectorySnapshot(
            authoring,
            layoutFor(authoring),
          );
          lastDocument = authoring;
        }
        return lastSnapshot;
      },
      checkSource,
      state,
      flush,
      verifySaved,
      snapshot: () => ({
        ...state(),
        document: model.getDocument(),
        canUndo: model.canUndo(),
        canRedo: model.canRedo(),
        checkpoints: model.getCheckpoints(),
        currentCheckpointId: model
          .getCheckpoints()
          .findLast((cp) => cp.afterDocument === model.getDocument())?.turnId,
      }),
      hasOperation: (id) => receipts.has(id),
      edit(request) {
        const { operationId, expectedRevision } = request.params;
        if (closing || closed || request.params.sessionId !== sessionId)
          fail('SESSION_CLOSED');
        if (!writable) fail('READ_ONLY');
        if (publication) fail('MODEL_PUBLICATION_IN_PROGRESS');
        const digest = createHash('sha256')
          .update(compactCanonicalJson([request.method, request.params]))
          .digest('hex');
        const previous = receipts.get(operationId);
        if (previous) {
          if (previous.digest !== digest) fail('OPERATION_ID_REUSED');
          return structuredClone(previous.receipt);
        }
        if (expectedRevision !== revision) fail('REVISION_CONFLICT');
        if (queue.status().kind === 'conflict') fail('SOURCE_CHANGED');
        if (receipts.size >= 10000) fail('SESSION_OPERATION_LIMIT');
        const before = model.getDocument();
        const receipt: EditReceipt = { sessionId, operationId, revision };
        switch (request.method) {
          case 'model.apply':
          case 'assumption.resolve': {
            const operator =
              request.method === 'model.apply'
                ? request.params.operator
                : 'resolve_assumptions';
            // executeOperator performs the registry lookup and validates the operator-specific input.
            const { transaction } = model.dispatch(
              {
                operator,
                input: request.params.input,
              } as OperatorCommand,
              {
                beforeCommit(next) {
                  if (
                    operator !== 'upsert_stories' ||
                    next.readStories === before.readStories
                  )
                    return;
                  const routes = buildDeliveryRoutes(next);
                  const conflicts = (doc: DomainModelDocument) =>
                    resolveEffectiveRoutes(doc, routes)
                      .diagnostics.filter(
                        (d) => d.code === 'API_READ_ROLE_CONFLICT',
                      )
                      .map((d) => d.targetRef);
                  const after = conflicts(next);
                  if (!after.length) return;
                  const existing = new Set(conflicts(before));
                  if (after.some((ref) => !existing.has(ref)))
                    fail('API_READ_ROLE_CONFLICT');
                },
              },
            );
            if (transaction)
              receipt.data = { createdIds: transaction.createdIds };
            break;
          }
          case 'story.syncReads': {
            const readStories = projectReads(before);
            assertValidDomainModel({ ...before, readStories });
            model.syncReads(readStories);
            break;
          }
          case 'model.undo':
            if (!model.undo()) fail('NOTHING_TO_UNDO');
            break;
          case 'model.redo':
            if (!model.redo()) fail('NOTHING_TO_REDO');
            break;
          case 'checkpoint.create':
            receipt.checkpointId = randomUUID();
            model.captureCheckpoint(receipt.checkpointId);
            break;
          case 'checkpoint.restore':
            if (
              !model.restoreCheckpoint(
                request.params.checkpointId,
                request.params.position,
              )
            )
              fail('CHECKPOINT_UNAVAILABLE');
            break;
        }
        const changed = model.getDocument() !== before;
        if (changed) receipt.revision = ++revision;
        receipts.set(operationId, { digest, receipt });
        if (changed) publishChange();
        return structuredClone(receipt);
      },
      async close(discard = false, teardown) {
        if (closed) return;
        if (closing) fail('SESSION_CLOSING');
        closing = true;
        try {
          await waitForPublication();
          if (discard) await queue.pause();
          else await verifySaved();
          if (teardown) {
            await teardown();
            // File watchers may have stopped before the last external edit.
            if (!discard) await verifySaved();
          }
          queue.dispose();
          closed = true;
          lock?.release();
        } finally {
          if (discard && !closed) queue.resume();
          closing = false;
        }
      },
    };
  } catch (error) {
    lock?.release();
    throw error;
  }
}

/** Locate the same model member in the before/after checkpoint, even if arrays were reordered. */
function checkpointValue(
  document: unknown,
  reference: unknown,
  pointer: string,
) {
  for (const part of pointer
    .slice(1)
    .split('/')
    .map(unescapeJsonPointerSegment)) {
    if (
      Array.isArray(document) &&
      Array.isArray(reference) &&
      /^\d+$/.test(part)
    ) {
      const selected = reference[Number(part)];
      const id =
        selected && typeof selected === 'object' && 'id' in selected
          ? selected.id
          : undefined;
      document =
        typeof id === 'string'
          ? document.find(
              (row) =>
                row && typeof row === 'object' && 'id' in row && row.id === id,
            )
          : document[Number(part)];
      reference = selected;
      continue;
    }
    if (
      !document ||
      typeof document !== 'object' ||
      !Object.hasOwn(document, part)
    )
      return undefined;
    document = Reflect.get(document, part);
    reference =
      reference &&
      typeof reference === 'object' &&
      Object.hasOwn(reference, part)
        ? Reflect.get(reference, part)
        : undefined;
  }
  return document;
}

function trackCheckpointFeedback() {
  let recent: TurnCheckpoint | undefined;
  return (
    event: Extract<ModelSessionEvent, { type: 'document-changed' }>,
  ): EditorFeedback | undefined => {
    const previous = recent;
    recent = undefined;
    if (event.action === 'reload') return;
    const { checkpoint } = event;
    if (event.action === 'undo' && checkpoint)
      return { kind: 'undo_ai_write', turnId: checkpoint.turnId };
    if (event.action !== 'commit') return;
    if (checkpoint?.restoredTurnId)
      return { kind: 'undo_ai_write', turnId: checkpoint.restoredTurnId };
    const edits =
      'transaction' in event ? [event.transaction] : event.transactions;
    if (checkpoint && !edits.length) {
      recent = checkpoint;
    } else if (
      previous &&
      edits.some(
        (edit) =>
          edit.source === 'ui' &&
          edit.patches.some(
            (patch) =>
              patch.op === 'replace' &&
              !equalJsonData(
                checkpointValue(
                  previous.beforeDocument,
                  previous.afterDocument,
                  patch.path,
                ),
                checkpointValue(
                  previous.afterDocument,
                  previous.afterDocument,
                  patch.path,
                ),
              ),
          ),
      )
    ) {
      return { kind: 'overwrite_ai_write', turnId: previous.turnId };
    }
    return undefined;
  };
}
