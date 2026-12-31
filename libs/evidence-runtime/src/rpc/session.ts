import { MAX_FRAME_BYTES, event } from '@evidence/protocol';
import type { SensorReport } from '@evidence/model-core';
import type { ModelingPort } from '@evidence/mcp/modeling';
import { EntityIdSchema, type DomainModelDocument } from '@evidence/schema';
import { workspacePaths } from '@evidence/model-io';
import { createSensorsEngine } from '@evidence/sensors';
import { simulationReadPolicy } from '@evidence/delivery-pipeline';
import { AcceptanceInputError } from '../acceptanceInputs.js';
import type { WorkspaceAutomation } from '../automation.js';
import type { WorkspaceEditor } from '../editor.js';
import { ModelingFeedback } from '../modeling/feedback.js';
import { PreviewLane } from '../previewLane.js';
import { StoryReader } from '../storyService.js';
import type { RuntimeEvent } from '../rpc.js';
import type { WorkspaceOwner } from '../workspaceOwner.js';
import { ChainSessions } from './chainSessions.js';
import type { OperationReceipt } from './request.js';
import type { ModelingClient } from './handlers/modeling.js';

export type Notification = {
  jsonrpc: '2.0';
  method: 'event';
  params: RuntimeEvent;
};
type Pending = { controller: AbortController; done: Promise<void> };

export const json = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value));

const sensors = createSensorsEngine();

export class WorkspaceSession {
  readonly baseline: DomainModelDocument;
  readonly previews = new PreviewLane();
  readonly feedback = new ModelingFeedback();
  readonly modeling = new Map<string, ModelingClient>();
  readonly operationReceipts = new Map<
    string,
    { key: string; receipt: OperationReceipt }
  >();
  readonly chains: ChainSessions;
  private stories?: StoryReader;
  readonly externalModeling = new Map<
    string,
    Promise<{ port: ModelingPort; close(): void }>
  >();
  private sensorReport?: { revision: number; report: SensorReport };
  private readonly events: Notification[] = [];
  private readonly tasks = new Map<string, Pending>();
  private readonly seen = new Set<string>();
  private sequence = 0;
  private closed = false;
  automation?: WorkspaceAutomation;
  clients = 1;

  constructor(
    readonly editor: WorkspaceEditor,
    readonly identity: string,
    readonly owner: WorkspaceOwner | undefined,
    private readonly notify: (message: Notification) => void,
    resolveProfiles: ConstructorParameters<typeof ChainSessions>[0],
  ) {
    this.baseline = editor.snapshot().document;
    this.chains = new ChainSessions(resolveProfiles);
  }

  get seq() {
    return this.sequence;
  }

  get isOpen() {
    return !this.closed;
  }

  readStories(document: DomainModelDocument) {
    return (this.stories ??= new StoryReader(document, this.editor.root));
  }

  latestSensors(revision: number) {
    return this.sensorReport?.revision === revision
      ? this.sensorReport.report
      : null;
  }

  async runSensors(
    snapshot: ReturnType<WorkspaceEditor['snapshot']>,
    scope?: string[],
    signal?: AbortSignal,
  ) {
    const { report } = await sensors.runFullSensors({
      modelRoot: workspacePaths(this.editor.root).model,
      authorizeEntitlement: simulationReadPolicy(this.editor.root),
      document: snapshot.document,
      baseDocument: this.baseline,
      scopeRefs: scope?.map((ref) => EntityIdSchema.parse(ref)),
      signal,
    });
    signal?.throwIfAborted();
    if (this.isOpen && this.editor.state().revision === snapshot.revision)
      this.sensorReport = { revision: snapshot.revision, report };
    return report;
  }

  invalidate() {
    this.stories = undefined;
    this.previews.invalidate();
  }

  emit(
    revision: number,
    type: Notification['params']['type'],
    data: unknown = {},
    taskId?: string,
  ) {
    const { sessionId } = this.editor.state();
    const message = event.parse({
      jsonrpc: '2.0',
      method: 'event',
      params: {
        sessionId,
        revision,
        seq: this.sequence + 1,
        type,
        data: json(data),
        ...(taskId !== undefined && { taskId }),
      },
    });
    if (Buffer.byteLength(JSON.stringify(message)) > MAX_FRAME_BYTES) {
      message.params.type = 'failed';
      message.params.data = { code: 'FRAME_TOO_LARGE' };
    }
    this.sequence++;
    this.events.push(message);
    if (this.events.length > 128) this.events.shift();
    const { notify } = this;
    notify(message);
  }

  resume(after: number) {
    const snapshotRequired =
      after > this.seq || after < this.seq - this.events.length;
    return {
      seq: this.seq,
      snapshotRequired,
      events: snapshotRequired
        ? []
        : this.events.filter((e) => e.params.seq > after),
    };
  }

  startTask(
    taskId: string,
    requestSignal: AbortSignal | undefined,
    execute: (signal: AbortSignal) => Promise<unknown>,
  ) {
    requestSignal?.throwIfAborted();
    if (this.seen.has(taskId)) throw Error('TASK_ID_REUSED');
    if (this.tasks.size >= 8 || this.seen.size >= 10000)
      throw Error('TASK_LIMIT');
    const { sessionId, revision } = this.editor.state();
    this.seen.add(taskId);
    const controller = new AbortController();
    const signal = requestSignal
      ? AbortSignal.any([requestSignal, controller.signal])
      : controller.signal;
    const finish = (
      type: 'completed' | 'cancelled' | 'failed',
      data: unknown,
    ) => {
      this.tasks.delete(taskId);
      this.emit(revision, type, data, taskId);
    };
    const done = Promise.resolve()
      .then(() => execute(signal))
      .then(
        (data) =>
          signal.aborted ? finish('cancelled', {}) : finish('completed', data),
        (error: unknown) =>
          finish(
            signal.aborted ? 'cancelled' : 'failed',
            !signal.aborted && error instanceof AcceptanceInputError
              ? { code: error.code }
              : {},
          ),
      );
    this.tasks.set(taskId, { controller, done });
    return { sessionId, taskId, accepted: true };
  }

  cancelTask(taskId: string) {
    const task = this.tasks.get(taskId);
    const accepted = !!task && !task.controller.signal.aborted;
    if (accepted) task.controller.abort();
    return { sessionId: this.editor.state().sessionId, taskId, accepted };
  }

  async stopModeling() {
    const external = [...this.externalModeling.values()];
    this.externalModeling.clear();
    await Promise.allSettled(
      external.map(async (port) => (await port).close()),
    );
    const clients = [...this.modeling.values()];
    this.modeling.clear();
    await Promise.allSettled(
      clients.map(async (client) => {
        client.cancelled = client.released = true;
        await (await client.ready).close();
      }),
    );
  }
  async stopWork() {
    for (const task of this.tasks.values()) task.controller.abort();
    await this.chains.close();
    await Promise.allSettled([...this.tasks.values()].map((task) => task.done));
    await this.feedback.close();
  }

  finishClose() {
    this.previews.invalidate('SESSION_CLOSED');
    this.stories = undefined;
    this.closed = true;
  }
}
