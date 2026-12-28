import type { HarnessTelemetry, TurnSpan } from '@evidence/agent';
import { MODELING_PROTOCOL_VERSION } from '@evidence/protocol/modeling';

export type ObserveModelingStage = NonNullable<TurnSpan['recordModelingStage']>;
type ModelingStage = Parameters<ObserveModelingStage>[0];
type StageResult = {
  status?: string;
  compiledCount?: number;
  totalCount?: number;
  passed?: boolean;
  valid?: boolean;
};

export function stageEnd(
  observe: ObserveModelingStage | undefined,
  phase: ModelingStage['phase'],
  operationId?: string,
) {
  if (!observe) return;
  const startedAt = performance.now();
  return (result: StageResult) =>
    observe({
      phase,
      operationId,
      startedAt,
      durationMs: performance.now() - startedAt,
      status:
        result.status ?? (result.valid === false ? 'invalid' : 'completed'),
      compiledCount: result.compiledCount,
      totalCount: result.totalCount,
      passed: result.passed,
    });
}

interface WorkbenchTrace {
  span: TurnSpan;
  observe: ObserveModelingStage;
  repair(): void;
  progress(kind: string): void;
  approvalStart(operationId: string): void;
  approvalEnd(status: string): void;
  finish(status: string): Promise<void>;
}

export async function beginWorkbenchTrace(
  telemetry: HarnessTelemetry,
  sessionId: string,
  taskId: string,
  turnId: string,
): Promise<WorkbenchTrace | undefined> {
  const startedAt = performance.now();
  const launched = Promise.withResolvers<TurnSpan | undefined>();
  const ended = Promise.withResolvers<{ stopReason: string }>();
  const pending = telemetry
    .withTurnSpan(
      {
        sessionId,
        taskId,
        turnId,
        requestAttempt: 1,
        modelingProtocol: MODELING_PROTOCOL_VERSION,
        systemPrompt: '',
        userText: '',
        writeTools: new Set(['execute']),
      },
      (span) => {
        launched.resolve(span);
        return ended.promise;
      },
    )
    .catch(() => launched.resolve(undefined));
  const span = await launched.promise;
  if (!span) {
    ended.resolve({ stopReason: 'disabled' });
    return;
  }
  let firstVisibleMs: number | undefined;
  let firstWriteMs: number | undefined;
  let latest = startedAt;
  let longestNoProgressMs = 0;
  let approvalWaitMs = 0;
  let approval: { operationId: string; at: number } | undefined;
  let fixAttempts = 0;
  let finished = false;
  const observe: ObserveModelingStage = (stage) => {
    if (!finished) span.recordModelingStage?.(stage);
  };
  function approvalEnd(status: string) {
    if (!approval) return;
    const completedAt = performance.now();
    const durationMs = completedAt - approval.at;
    approvalWaitMs += durationMs;
    observe({
      phase: 'approval_wait',
      startedAt: approval.at,
      durationMs,
      status,
      operationId: approval.operationId,
    });
    latest = completedAt;
    approval = undefined;
  }
  return {
    span,
    observe,
    repair() {
      fixAttempts++;
    },
    progress(kind: string) {
      if (finished) return;
      const at = performance.now();
      firstVisibleMs ??= at - startedAt;
      if (kind === 'model.committed') firstWriteMs ??= at - startedAt;
      longestNoProgressMs = Math.max(longestNoProgressMs, at - latest);
      latest = at;
    },
    approvalStart(operationId: string) {
      approval = { operationId, at: performance.now() };
    },
    approvalEnd,
    async finish(status: string) {
      if (finished) return;
      approvalEnd(status);
      finished = true;
      const at = performance.now();
      span.recordModelingOutcome?.({ status });
      span.recordModelingProgress?.({
        elapsedMs: at - startedAt,
        firstVisibleMs,
        firstWriteMs,
        longestNoProgressMs: Math.max(longestNoProgressMs, at - latest),
        approvalWaitMs,
        fixAttempts,
      });
      ended.resolve({ stopReason: status });
      await pending;
    },
  };
}
export function measureStage<T extends StageResult>(
  observe: ObserveModelingStage | undefined,
  phase: ModelingStage['phase'],
  operationId: string | undefined,
  run: () => T,
): T {
  if (!observe) return run();
  const finish = stageEnd(observe, phase, operationId);
  try {
    const result = run();
    finish?.(result);
    return result;
  } catch (error) {
    finish?.({ status: 'failed' });
    throw error;
  }
}

export async function measureAsyncStage<T extends StageResult>(
  observe: ObserveModelingStage | undefined,
  phase: ModelingStage['phase'],
  operationId: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (!observe) return run();
  const finish = stageEnd(observe, phase, operationId);
  try {
    const result = await run();
    finish?.(result);
    return result;
  } catch (error) {
    finish?.({ status: 'failed' });
    throw error;
  }
}
