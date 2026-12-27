import {
  createHarnessTelemetry,
  type FeedbackKind,
  type HarnessTelemetry,
  type TurnTrace,
} from '@evidence/agent';

export type EditorFeedback = {
  turnId: string;
  kind: 'undo_ai_write' | 'overwrite_ai_write';
};

type Entry = { trace: TurnTrace; recorded: Set<FeedbackKind> };

/** In-memory linkage from a real committed checkpoint to a redacted turn trace. */
export class ModelingFeedback {
  private readonly checkpoints = new Map<string, Entry>();
  private readonly pending = new Set<Promise<void>>();
  private telemetry?: Promise<HarnessTelemetry>;

  attribute(checkpointId: string, trace: TurnTrace) {
    if (this.checkpoints.has(checkpointId)) return;
    if (this.checkpoints.size === 256)
      this.checkpoints.delete(this.checkpoints.keys().next().value!);
    this.checkpoints.set(checkpointId, { trace, recorded: new Set() });
  }

  record(checkpointId: string, kind: EditorFeedback['kind']) {
    const entry = this.checkpoints.get(checkpointId);
    if (!entry || entry.recorded.has(kind)) return;
    entry.recorded.add(kind);
    const job = (this.telemetry ??= createHarnessTelemetry())
      .then((telemetry) => telemetry.recordFeedback(entry.trace, kind))
      .catch(() => undefined)
      .finally(() => this.pending.delete(job));
    this.pending.add(job);
  }

  async close() {
    this.checkpoints.clear();
    await Promise.all(this.pending);
    await this.telemetry
      ?.then((telemetry) => telemetry.shutdown())
      .catch(() => undefined);
  }
}
