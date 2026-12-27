import type { ModelingTurn } from './useModelingConversation';

type Preview = ModelingTurn['previews'][number];
type Commit = ModelingTurn['commits'][number];
type Replay = ModelingTurn['rehearsals'][number];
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
const operationKey = (taskId: string, operationId: string) =>
  `${taskId}:${operationId}`;
const baseKey = ({ taskId, base }: Commit | Replay | SourceRow['event']) =>
  `${taskId}:${base.revision}:${base.digest}`;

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
        pending.set(operationKey(row.taskId, row.operationId), row);
        break;
      case 'model.committed': {
        const key = operationKey(row.taskId, row.operationId);
        const save: SaveReceipt = {
          kind: 'save',
          sequence: row.sequence,
          operationId: row.operationId,
          commit: row,
          preview: pending.get(key),
          replays: [],
          sources: [],
        };
        pending.delete(key);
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

  const { blocked, finished } = turn;
  const decisionId =
    blocked?.proposal?.operationId ??
    blocked?.operationId ??
    blocked?.operationRef?.id;
  const decisionKey =
    blocked && decisionId && operationKey(blocked.taskId, decisionId);
  const cancelled = new Set<string>();
  if (finished?.status === 'cancelled') {
    for (const activity of turn.activities) {
      if (
        activity.operationId &&
        (activity.outcome === 'cancelled' ||
          activity.outcome === 'needs_approval' ||
          activity.outcome === 'unknown')
      )
        cancelled.add(operationKey(activity.taskId, activity.operationId));
    }
  }
  for (const [key, preview] of pending) {
    if (cancelled.has(key)) continue;
    const reason = key === decisionKey ? blocked?.reason : undefined;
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
