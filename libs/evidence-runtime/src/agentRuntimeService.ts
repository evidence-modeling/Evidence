import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  AgentTurnFocus,
  LiveDeliveryInput,
  LiveModelInput,
  PatchTransaction,
} from '@evidence/protocol/agent';
import {
  createPiAgentSession,
  createHarnessTelemetry,
  type FeedbackKind,
  type TurnTrace,
  type BuiltinPiLaunchConfig,
  type PiAgentSession,
  type PiAgentSessionOptions,
  type AgentStreamEvent,
} from '@evidence/agent';
import type { AgentSessionState } from '@evidence/agent/browser';
import type { SensorReport } from '@evidence/model-core';
import type { SensorsEngine } from '@evidence/sensors';
import { checkWorkspacePath, openWorkspace } from '@evidence/model-io';
import {
  EvidenceMcpError,
  type EvidenceMcpAppRequest,
  type McpBridgeContext,
} from '@evidence/mcp';
import { createAgentTurnActor } from './agentTurnMachine.js';
import {
  cancelledMessage,
  createAgentSessionLifecycle,
} from './agentRuntimeSessionLifecycle.js';
import {
  createAgentTurnPreparation,
  type PromptResult,
} from './agentRuntimeTurnPreparation.js';
import { createRuntimeMcpSession, type ActiveMcpTurn } from './mcpSession.js';

export function workspaceAgentSessionDirectory(rootPath: string) {
  const { root, cache } = openWorkspace(rootPath);
  const directory = path.join(cache, 'sessions');
  checkWorkspacePath(root, directory, 'directory');
  return directory;
}

export interface AgentRuntimeTransport {
  publishSessionState: (state: AgentSessionState) => void;
  publishEvent: (event: AgentStreamEvent) => void;
  publishReport: (report: SensorReport) => void;
  publishPatch: (transaction: PatchTransaction) => void;
}

export interface AgentRuntimeOptions {
  rootPath: string;
  implementationSnapshot?: Parameters<
    typeof createRuntimeMcpSession
  >[0]['implementationSnapshot'];
  transport: AgentRuntimeTransport;
  sensors?: Pick<SensorsEngine, 'runFullSensors'>;
  sessionFactory?: (options: PiAgentSessionOptions) => PiAgentSession;
  sessionDirectory?: string;
  resolveLaunchSpec?: (
    sessionDirectory: string,
  ) => Promise<BuiltinPiLaunchConfig>;
  exportFeedback?: (trace: TurnTrace, kind: FeedbackKind) => Promise<void>;
  approve?: Parameters<typeof createRuntimeMcpSession>[0]['approve'];
  writePolicy?: Parameters<typeof createRuntimeMcpSession>[0]['writePolicy'];
  mcpLaunch?: { command: string; args: string[] };
  mcpEndpoint?: string | (() => string | undefined);
}

type Turn = ActiveMcpTurn & {
  retry?: { taskId: string; requestAttempt: number };
  committed: PatchTransaction[];
  lastWriteAt?: number;
};

export class AgentTurnCancelledError extends Error {
  constructor() {
    super(cancelledMessage);
    this.name = 'AgentTurnCancelledError';
  }
}

/** One Pi conversation and one live model mirror per editor. */
export const createAgentRuntime = ({
  rootPath,
  implementationSnapshot,
  transport,
  sensors,
  sessionFactory = createPiAgentSession,
  sessionDirectory,
  resolveLaunchSpec,
  approve,
  writePolicy,
  mcpLaunch,
  mcpEndpoint,
  exportFeedback = async (trace, kind) => {
    const telemetry = await createHarnessTelemetry();
    try {
      await telemetry.recordFeedback(trace, kind);
    } finally {
      await telemetry.shutdown();
    }
  },
}: AgentRuntimeOptions) => {
  const resolvedRoot = path.resolve(rootPath);
  const traces = new Map<
    string,
    { trace: TurnTrace; writtenAt?: number; sent: Set<FeedbackKind> }
  >();
  const feedback = (turnId: string, kind: FeedbackKind) => {
    const turn = traces.get(turnId);
    if (!turn || turn.sent.has(kind)) return;
    if (kind !== 'retry_turn' && turn.writtenAt === undefined) return;
    if (
      (kind === 'undo_ai_write' || kind === 'overwrite_ai_write') &&
      Date.now() - (turn.writtenAt ?? 0) > 60_000
    )
      return;
    turn.sent.add(kind);
    void exportFeedback(turn.trace, kind).catch(() => turn.sent.delete(kind));
  };
  let disposed = false;
  const turns = createAgentTurnActor<Turn, PromptResult>();
  const activeTurn = () => turns.getSnapshot().context.job?.turn ?? null;
  const lifecycle = createAgentSessionLifecycle(
    {
      rootPath: resolvedRoot,
      sessionFactory,
      sessionDirectory,
      resolveLaunchSpec,
      mcpLaunch,
      mcpEndpoint,
    },
    {
      isDisposed: () => disposed,
      hasActiveTurn: () => activeTurn() !== null,
      publishSessionState: (state) => transport.publishSessionState(state),
      recordTrace(token, trace) {
        const turn = activeTurn();
        if (
          !turn ||
          turn.controller.signal.aborted ||
          turn.sessionToken !== token ||
          trace.turnId !== turn.id
        )
          return;
        traces.set(turn.id, {
          trace: turn.retry ? { ...trace, ...turn.retry } : trace,
          writtenAt: turn.lastWriteAt,
          sent: new Set(),
        });
        if (traces.size > 100)
          traces.delete(traces.keys().next().value as string);
      },
    },
  );
  const publishEvent = (event: AgentStreamEvent) => {
    if (disposed) return;
    try {
      transport.publishEvent(event);
    } catch {
      // A disconnected window cannot change the provider's outcome.
    }
  };
  const model = createRuntimeMcpSession({
    rootPath: resolvedRoot,
    implementationSnapshot,
    sensors,
    publishReport: transport.publishReport,
    getTurn: activeTurn,
    approve,
    writePolicy,
    onCommit(transaction) {
      const turn = activeTurn();
      if (turn) {
        turn.committed.push(transaction);
        turn.lastWriteAt = Date.now();
        const traced = traces.get(turn.id);
        if (traced) traced.writtenAt = turn.lastWriteAt;
      }
      if (turn?.review) return;
      try {
        transport.publishPatch(transaction);
      } catch {
        /* Replay on prompt settlement. */
      }
    },
  });

  const preparation = createAgentTurnPreparation(resolvedRoot, model);

  const canCancelTurn = (turnId: string) => activeTurn()?.id === turnId;
  const resetModel = async ({
    rewarm = false,
    turnId,
  }: { rewarm?: boolean; turnId?: string } = {}) => {
    if (turnId !== undefined && !canCancelTurn(turnId)) return;
    const turn = activeTurn();
    const token = lifecycle.activeToken();
    const cancel = token !== undefined && turn?.sessionToken === token;
    if (turn) turns.send({ type: 'CANCEL' });
    preparation.reset();
    const stopped = lifecycle.retireSession(cancel);
    if (rewarm && !disposed) void lifecycle.warm();
    else lifecycle.clearState();
    // Settle cancellation immediately. Startup and workspace close still wait
    // for disposal so two clients cannot append to the same session file.
    if (turn) void stopped.catch(() => undefined);
    else await stopped;
  };

  return {
    rootPath: resolvedRoot,
    modelRoot: model.modelRoot,
    commitMcpPatch: model.commitMcpPatch,
    requestSessionPatch: model.requestSessionPatch,
    async handleMcpRead(
      request: EvidenceMcpAppRequest,
      context: McpBridgeContext,
    ) {
      const turn = activeTurn();
      const token = context.sessionToken;
      if (
        token !== undefined &&
        (!lifecycle.ownsToken(token) ||
          (turn && (!turn.running || turn.sessionToken !== token)))
      )
        throw new EvidenceMcpError('NO_ACTIVE_PROJECT', 'SESSION_CLOSED');
      return model.handleMcpRead(request, context);
    },
    ownsToken: lifecycle.ownsToken,
    getSessionState: lifecycle.getSessionState,
    warm: lifecycle.warm,
    async prompt(
      text: string,
      focus?: AgentTurnFocus,
      expectedRevision?: number,
      committed: PatchTransaction[] = [],
      turnId: string = randomUUID(),
      retryOfTurnId?: string,
      commitReview?: (transactions: readonly PatchTransaction[]) => void,
    ): Promise<PromptResult> {
      if (disposed) throw new Error('当前项目已关闭。');
      if (activeTurn()) throw new Error('本轮访谈尚未结束。');
      const prepared = preparation.prepare(
        text,
        focus,
        expectedRevision,
        !!retryOfTurnId,
      );
      const { access } = prepared;
      const priorTrace = retryOfTurnId
        ? traces.get(retryOfTurnId)?.trace
        : undefined;
      const turn: Turn = {
        id: turnId,
        retry: retryOfTurnId
          ? {
              taskId: priorTrace?.taskId ?? retryOfTurnId,
              requestAttempt: (priorTrace?.requestAttempt ?? 1) + 1,
            }
          : undefined,
        ...prepared.context,
        controller: new AbortController(),
        get sessionToken() {
          const { job, prepared } = turns.getSnapshot().context;
          return job?.turn === turn ? prepared?.sessionToken : undefined;
        },
        get running() {
          const snapshot = turns.getSnapshot();
          return (
            snapshot.matches({ active: { running: 'streaming' } }) &&
            snapshot.context.job?.turn === turn &&
            snapshot.context.prepared?.sessionToken ===
              lifecycle.activeToken() &&
            !turn.controller.signal.aborted
          );
        },
        committed,
      };
      const settleReview = turn.review ? model.beginReview() : undefined;
      const firstWrite = committed.length;
      const prepare = async (signal: AbortSignal) => {
        const active = await lifecycle.ensureReady(access, signal);
        signal.throwIfAborted();
        const prompt = prepared.buildPrompt();
        return {
          sessionToken: active.token,
          subscribe: (receive: (event: AgentStreamEvent) => void) =>
            active.client.subscribe((event) => {
              if (!lifecycle.isActive(active)) return;
              receive(event);
            }),
          run: () => {
            active.access = access;
            if (retryOfTurnId) feedback(retryOfTurnId, 'retry_turn');
            return active.client.prompt(prompt.text, {
              turnId,
              ...(turn.retry && { retry: turn.retry }),
              userTextOffset: prompt.userTextOffset,
              emptyModel: prepared.emptyModel && !turn.readOnly,
            });
          },
          finish() {
            const hasWrites = committed.length > firstWrite;
            const staged = prepared.validateReview(hasWrites);
            if (settleReview && hasWrites)
              commitReview?.(committed.slice(firstWrite));
            return prepared.finish(turnId, staged);
          },
        };
      };
      const { promise, resolve, reject } =
        Promise.withResolvers<PromptResult>();
      turns.send({
        type: 'PROMPT',
        job: {
          turn,
          prepare,
          receive(event) {
            prepared.captureAnswer?.(event);
            publishEvent(event);
          },
          providerFinished: () => turn.controller.abort(),
          settle(outcome, provider) {
            turn.controller.abort();
            let accepted = false;
            try {
              if (outcome.type === 'cancelled')
                throw new AgentTurnCancelledError();
              if (outcome.type === 'failed') throw outcome.error;
              if (provider?.aborted) throw new AgentTurnCancelledError();
              if (provider?.incomplete)
                throw new Error(prepared.incompleteMessage);
              const result = outcome.finish();
              accepted = true;
              resolve(result);
            } catch (error) {
              reject(error);
            } finally {
              settleReview?.(accepted);
              if (settleReview && !accepted) committed.length = firstWrite;
              publishEvent(
                outcome.type === 'cancelled'
                  ? { type: 'agent-settled', aborted: true }
                  : (provider ?? { type: 'agent-settled', aborted: false }),
              );
            }
          },
        },
      });
      return promise;
    },
    discardReviewPreview(previewId: string) {
      preparation.discardRewrite(previewId);
      const turn = activeTurn();
      if (turn?.review?.rewrite?.id === previewId)
        void resetModel({ turnId: turn.id }).catch(() => undefined);
    },
    runSensors: model.runSensors,
    latestReport: model.latestReport,
    notifyModelChanged(
      input: LiveDeliveryInput,
      signal?: LiveModelInput['feedback'],
    ) {
      if (model.replace(input)) {
        preparation.clearRewrite();
        if (signal) feedback(signal.turnId, signal.kind);
      }
    },
    setCanvasSelection: model.setCanvasSelection,
    canCancelTurn,
    resetModel,
    dispose() {
      disposed = true;
      void resetModel().catch(() => undefined);
      turns.stop();
      model.dispose();
    },
  };
};

export type AgentRuntime = ReturnType<typeof createAgentRuntime>;
