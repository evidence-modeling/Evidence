import type { ThreadMessageLike } from '@evidence/desktop-ui-chat';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import { modelingReceipts } from './modelingReceipts';
import type { ModelingTurn } from './useModelingConversation';

export const modelingDataNames = [
  'activity',
  'progress',
  'draft',
  'save',
  'precheck',
  'replay',
  'sources',
  'approval',
  'questions',
  'recovery',
  'outcome',
  'edit-draft',
] as const;
type DataName = (typeof modelingDataNames)[number];
type Part = Exclude<ThreadMessageLike['content'], string>[number];

// The external store receives only render keys. Domain objects and callbacks stay
// with the turn, including the provisional draft and the native approval action.
export function projectModelingTurn(
  turn: ModelingTurn,
  events: ModelingWorkbenchEvent[],
  running: boolean,
  hasDraft: boolean,
  editable: boolean,
) {
  const { activities, answer, finished, blocked, previews } = turn;
  const content: Part[] = [];
  const append = (name: DataName, data = 0, id: string = name) => {
    content.push({ type: `data-${name}`, id, data });
  };
  const history = activities.filter(
    (a) => a.phase === 'tool' || a.status === 'failed',
  );
  const calls = new Map<string, ModelingTurn['activities'][number]>();
  history.forEach((a, index) => {
    if (a.callId && a.toolName) {
      calls.set(a.activityId, a);
      content.push({
        type: 'tool-call',
        toolCallId: a.activityId,
        toolName: a.toolName,
        args: {},
        ...(a.status !== 'started' && {
          result: a.outcome ?? a.status,
          isError: a.status === 'failed',
        }),
      });
    } else append('activity', index, a.activityId);
  });
  const current = running
    ? (activities.findLast(
        (a) => a.phase === 'tool' && a.status === 'started',
      ) ?? activities.findLast((a) => a.status === 'started'))
    : undefined;
  if (current && current.phase !== 'tool') append('progress');
  if (running && hasDraft && !answer && !blocked) append('draft');
  if (answer) content.push({ type: 'text', text: answer });

  const receipts = modelingReceipts(turn);
  // Reuse the first slot even when history starts with an approval (no precheck).
  const slots = new Map<string, number>();
  for (const event of events) {
    const operation =
      event.kind === 'task.blocked'
        ? (event.operationId ?? event.proposal?.operationId)
        : 'operationId' in event
          ? event.operationId
          : undefined;
    if (operation && !slots.has(operation))
      slots.set(operation, event.sequence);
  }
  const anchor = (operation: string | undefined, sequence: number) =>
    operation ? `operation:${slots.get(operation)}` : `result:${sequence}`;
  receipts.forEach((receipt, index) => {
    if (receipt.kind === 'sources') return;
    const key =
      receipt.kind === 'precheck' &&
      receipt.operationId ===
        (blocked?.operationId ?? blocked?.proposal?.operationId)
        ? `diff:${receipt.sequence}`
        : anchor(
            'operationId' in receipt ? receipt.operationId : undefined,
            receipt.sequence,
          );
    append(receipt.kind, index, key);
  });
  const saved = turn.commits.length > 0 || !!finished?.saved;
  if (blocked) {
    const kind = blocked.proposal
      ? 'approval'
      : blocked.reason === 'facts'
        ? 'questions'
        : 'recovery';
    append(
      kind,
      0,
      anchor(
        blocked.operationId ?? blocked.proposal?.operationId,
        blocked.sequence,
      ),
    );
  } else if (finished?.status === 'completed' && finished.unresolved?.length)
    append('questions');
  if (
    finished?.status === 'cancelled' ||
    (finished?.status === 'failed' && (!blocked || saved))
  )
    append('outcome');
  if (
    editable &&
    !saved &&
    !blocked?.proposal &&
    !blocked?.operationRef &&
    (previews.length || blocked)
  )
    append('edit-draft');
  const bibliography = receipts.at(-1);
  if (bibliography?.kind === 'sources')
    append('sources', receipts.length - 1, `sources:${bibliography.sequence}`);
  return {
    ...turn,
    current,
    running,
    history,
    calls,
    receipts,
    content,
    saved,
  };
}

/** Never infer a field from repeated values in prose. A compacted snapshot may
 * no longer include all the sources that the original answer used. */
export function annotatedAnswer(turn: ModelingTurn | undefined, text: string) {
  const marks = turn?.finished?.citationMarks;
  if (!turn || !marks?.length || text !== turn.answer) return text;
  const visible = new Set(turn.sources.map((row) => row.citation));
  let start = 0;
  let result = '';
  for (const { end, sources } of marks) {
    if (
      end <= start ||
      end > text.length ||
      !sources.every((n) => visible.has(n))
    )
      continue;
    result +=
      text.slice(start, end) + sources.map((n) => `\\[${n}\\]`).join('');
    start = end;
  }
  return result + text.slice(start);
}
