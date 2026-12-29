import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import type { ModelingTurn } from './useModelingConversation';

type Preview = Extract<ModelingWorkbenchEvent, { kind: 'draft.checked' }>;
type Commit = Extract<ModelingWorkbenchEvent, { kind: 'model.committed' }>;
type Replay = Extract<ModelingWorkbenchEvent, { kind: 'rehearsal.finished' }>;
type SourceRow = ModelingTurn['sources'][number];

type SaveReceipt = {
  kind: 'save';
  sequence: number;
  operationId: string;
  commit: Commit;
  preview?: Preview;
  replays: Replay[];
  sources: SourceRow[];
};
type SourcesReceipt = {
  kind: 'sources';
  sequence: number;
  sources: SourceRow[];
};
export type ModelingReceipt =
  | SaveReceipt
  | SourcesReceipt
  | {
      kind: 'precheck';
      sequence: number;
      operationId: string;
      preview: Preview;
      unknown: boolean;
    }
  | { kind: 'replay'; sequence: number; rehearsal: Replay };

type Row = Preview | Commit | Replay | SourceRow;
const bySequence = (a: Row, b: Row) =>
  ('event' in a ? a.event : a).sequence - ('event' in b ? b.event : b).sequence;
const byCitation = (a: SourceRow, b: SourceRow) =>
  (a.citation ?? Number.MAX_SAFE_INTEGER) -
  (b.citation ?? Number.MAX_SAFE_INTEGER);
type Block = Extract<ModelingWorkbenchEvent, { kind: 'task.blocked' }>;
type AtBase = Pick<ModelingWorkbenchEvent, 'taskId' | 'base'>;
const baseKey = ({ taskId, base }: AtBase) =>
  JSON.stringify([taskId, base.revision, base.digest]);
export const operationKey = (taskId: string, operationId: string) =>
  JSON.stringify([taskId, operationId]);
export const operationAtBase = (event: AtBase, operationId: string) =>
  JSON.stringify([baseKey(event), operationId]);
export const blockedOperation = (event: Block) =>
  event.operationId ?? event.proposal?.operationId ?? event.operationRef?.id;

// A publication points at the saved base; its candidate and proposal point at
// the input base. Retained legacy events may record both at the same base.
function isPublicationOf(commit: Commit, input: AtBase & { sequence: number }) {
  return (
    commit.taskId === input.taskId &&
    commit.sequence > input.sequence &&
    (commit.base.revision === input.base.revision + 1 ||
      baseKey(commit) === baseKey(input))
  );
}

export interface ModelingDecisions {
  pending: Block[];
  repaired: Set<string>;
  cancelled: Set<string>;
  published: Set<string>;
}

export function modelingDecisions(
  events: readonly ModelingWorkbenchEvent[],
): ModelingDecisions {
  const repairs = new Set<string>();
  for (const event of events) {
    if (
      event.kind === 'task.activity' &&
      event.toolName === 'execute' &&
      event.view === 'repair' &&
      event.operationId &&
      (event.outcome === 'invalid' ||
        event.outcome === 'previewed' ||
        event.outcome === 'needs_approval' ||
        event.outcome === 'committed' ||
        event.outcome === 'unchanged')
    )
      repairs.add(operationAtBase(event, event.operationId));
  }
  const pending = new Map<string, Block>();
  const chains = new Map<string, string[]>();
  const cancelled = new Set<string>();
  const staged = new Set<string>();
  const repaired = new Set<string>();
  const published = new Set<string>();
  for (const event of events) {
    switch (event.kind) {
      case 'task.blocked': {
        const id = blockedOperation(event);
        const base = baseKey(event);
        const key = id ? operationAtBase(event, id) : base;
        if (id && (event.reason === 'stale' || event.reason === 'denied')) {
          // A decision about the original operation can report that its base
          // has since moved on. The operation ref still identifies that write.
          for (const [oldKey, block] of pending) {
            if (
              block.taskId === event.taskId &&
              blockedOperation(block) === id &&
              (block.proposal || block.operationRef) &&
              block.base.revision < event.base.revision
            )
              pending.delete(oldKey);
          }
        }
        if (id && event.reason === 'invalid') {
          // A repair applies to the current work draft, not to every earlier
          // failed operation on this model. Only an explicit repair links IDs.
          const chain = repairs.has(key) ? chains.get(base) : undefined;
          const previous = chain?.at(-1);
          if (previous && pending.get(previous)?.reason === 'invalid')
            pending.delete(previous);
          if (chain) {
            if (previous !== key) chain.push(key);
          } else chains.set(base, [key]);
        }
        pending.delete(key);
        pending.set(key, event);
        break;
      }
      case 'draft.checked': {
        const key = operationAtBase(event, event.operationId);
        const base = baseKey(event);
        const chain = chains.get(base);
        const previous = chain?.at(-1);
        if (chain && previous && (previous === key || repairs.has(key))) {
          if (pending.get(previous)?.reason === 'invalid')
            pending.delete(previous);
          for (const attempt of chain) repaired.add(attempt);
        }
        chains.delete(base);
        break;
      }
      case 'model.committed':
        for (const [key, block] of pending) {
          if (
            blockedOperation(block) === event.operationId &&
            isPublicationOf(event, block)
          ) {
            pending.delete(key);
            published.add(key);
          }
        }
        break;
      case 'task.activity': {
        if (!event.operationId) break;
        const key = operationAtBase(event, event.operationId);
        if (event.outcome === 'cancelled') cancelled.add(key);
        else if (
          event.toolName === 'execute' &&
          event.outcome === 'previewed' &&
          (event.view === 'apply' || event.view === 'repair')
        )
          staged.add(key);
        break;
      }
      case 'task.finished':
        if (event.status === 'cancelled') {
          for (const key of staged) {
            const block = pending.get(key);
            if (block?.reason !== 'unknown' && !block?.operationRef)
              cancelled.add(key);
          }
          staged.clear();
          for (const [key, block] of pending) {
            // A stop does not prove that an unacknowledged write did not happen.
            if (block.reason === 'unknown' || block.operationRef) continue;
            pending.delete(key);
            if (block.reason === 'approval') cancelled.add(key);
          }
          chains.clear();
        }
        break;
    }
  }
  return { pending: [...pending.values()], repaired, cancelled, published };
}

export function modelingReceipts(turn: ModelingTurn): ModelingReceipt[] {
  const receipts: ModelingReceipt[] = [];
  const savesByBase = new Map<string, SaveReceipt>();
  const pending = new Map<string, Preview>();
  const uniqueSources = new Map<string, SourceRow>();
  for (const row of turn.sources) {
    const { ref, field } = row.source;
    const key = JSON.stringify([baseKey(row.event), ref.kind, ref.id, field]);
    const previous = uniqueSources.get(key);
    if (
      !previous ||
      (byCitation(row, previous) || bySequence(row, previous)) < 0
    )
      uniqueSources.set(key, row);
  }

  const rows: Row[] = [
    ...turn.previews,
    ...turn.commits,
    ...turn.rehearsals,
    ...uniqueSources.values(),
  ];
  rows.sort(bySequence);
  let standalone: SourcesReceipt | undefined;
  for (const row of rows) {
    if ('event' in row) {
      const save = savesByBase.get(baseKey(row.event));
      if (save) {
        save.sources.push(row);
      } else {
        if (!standalone) {
          standalone = {
            kind: 'sources',
            sequence: row.event.sequence,
            sources: [],
          };
        }
        standalone.sources.push(row);
      }
      continue;
    }
    switch (row.kind) {
      case 'draft.checked':
        pending.set(operationAtBase(row, row.operationId), row);
        break;
      case 'model.committed': {
        const exact = operationAtBase(row, row.operationId);
        let preview = pending.get(exact);
        let matched = exact;
        if (!preview) {
          for (const [key, candidate] of pending) {
            if (
              candidate.operationId === row.operationId &&
              isPublicationOf(row, candidate) &&
              (!preview || candidate.sequence > preview.sequence)
            ) {
              preview = candidate;
              matched = key;
            }
          }
        }
        if (preview) pending.delete(matched);
        const save: SaveReceipt = {
          kind: 'save',
          sequence: row.sequence,
          operationId: row.operationId,
          commit: row,
          preview,
          replays: [],
          sources: [],
        };
        savesByBase.set(baseKey(row), save);
        receipts.push(save);
        break;
      }
      case 'rehearsal.finished': {
        const save =
          row.mode === 'replay' ? savesByBase.get(baseKey(row)) : undefined;
        if (save) save.replays.push(row);
        else
          receipts.push({
            kind: 'replay',
            sequence: row.sequence,
            rehearsal: row,
          });
        break;
      }
    }
  }

  const decisions = new Map<string, Block['reason']>();
  for (const block of turn.decisions.pending) {
    const id = blockedOperation(block);
    if (id) decisions.set(operationAtBase(block, id), block.reason);
  }
  for (const [key, preview] of pending) {
    if (turn.decisions.cancelled.has(key)) continue;
    const reason = decisions.get(key);
    if (reason === 'approval' || reason === 'denied') continue;
    const unknown = reason === 'unknown';
    if (unknown && !preview.diff.length) continue;
    receipts.push({
      kind: 'precheck',
      sequence: preview.sequence,
      operationId: preview.operationId,
      preview,
      unknown,
    });
  }

  receipts.sort((a, b) => a.sequence - b.sequence);
  // Source reads often arrive before the replay. Keep the resulting decision
  // or replay in view; the unpaired bibliography belongs below those results.
  if (standalone) receipts.push(standalone);
  for (const receipt of receipts) {
    if (receipt.kind === 'save' || receipt.kind === 'sources')
      receipt.sources.sort(byCitation);
  }
  return receipts;
}
