import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  getSupportedThinkingLevels,
  type ModelThinkingLevel,
} from '@earendil-works/pi-ai';
import {
  createHarnessTelemetry,
  createIsolatedPiModelRuntime,
  createPiModelingRunner,
  PI_AGENT_DIR_ENV,
  type HarnessTelemetry,
  type PiModelingRunner,
} from '@evidence/agent';
import {
  createModelingTask,
  type ModelingTaskObservation,
} from '@evidence/runtime/modeling';
import {
  ModelingExecuteResponseSchema,
  type ModelingBase,
  type ModelingExecuteResponse,
} from '@evidence/protocol/modeling';
import type { DomainModelDocument } from '@evidence/schema';
import type { SensorOutcome } from '@evidence/sensors';
import type {
  ApiProvider,
  CallApiContextParams,
  CallApiOptionsParams,
  ProviderResponse,
} from 'promptfoo';
import { caseChecks } from '../graders/caseChecks.js';
import { runReviewEvaluation } from './reviewEvaluation.js';
import { revisionId, runBusinessRevision } from './businessRevision.js';
import {
  createInMemoryMcpClient,
  type EvalModelingHost,
  type FixtureOptions,
} from '../harness/inMemoryMcpClient.js';
import {
  evalTraceEnv,
  experimentTrial,
  hasLangfuseKeys,
} from './langfuseReporter.js';

// Persisted eval receipts are consumed by graders and release review scripts.
type ToolUpdate = { toolCallId: string; name?: string } & (
  | {
      sessionUpdate: 'tool_call';
      title: string;
      status?: 'in_progress';
      rawInput?: unknown;
      rawOutput?: never;
    }
  | {
      sessionUpdate: 'tool_call_update';
      rawInput?: never;
      status: 'completed' | 'failed';
      rawOutput?: unknown;
    }
);

export interface EvidenceMetadata {
  modeling?: true;
  /** Read only when replaying archived evaluation results. */
  protocolVersion?: 2 | 3;
  directSave?: {
    before: ModelingBase;
    after: ModelingBase;
    executeReceipts: ModelingExecuteResponse[];
    settlementReceipts: ModelingExecuteResponse[];
    storedReceipt?: ModelingExecuteResponse;
  };
  toolCalls: ToolUpdate[];
  turnEnds: number[];
  /** Final assistant reply from each completed user turn, in order. */
  turnOutputs?: string[];
  turnSnapshots: {
    turn: number;
    document: DomainModelDocument;
    blockCount: number;
    blockerCodes: string[];
    llmTurns?: number;
    latencyMs: number;
  }[];
  draftMetrics?: {
    llmTurns?: number;
    firstInputTokens?: number;
    latencyMs: number;
    traceId?: string;
    observationId?: string;
    runId?: string;
  };
  writeTools: string[];
  beforeDocument: DomainModelDocument;
  finalDocument: DomainModelDocument;
  sensorOutcome: SensorOutcome;
}

interface ProviderConfig {
  mode?: 'echo';
  suite?: string;
  captureTrace?: boolean;
  providerId?: string;
  modelId?: string;
  thinkingLevel?: ModelThinkingLevel;
  /** Legacy prompt ablation is not available on the current modeling runtime. */
  omitPromptSections?: unknown;
}

/** Historical suite files remain readable, but are no longer model entrypoints. */
export default class RetiredSuiteProvider {
  constructor() {
    throw new Error(
      'This historical evaluation suite is read-only. Use pnpm evals:workbench for the current modeling campaign.',
    );
  }
}

export class EvidenceProvider implements ApiProvider {
  private readonly mode?: ProviderConfig['mode'];
  private readonly suite?: string;
  private readonly provider: string;
  private readonly captureTrace: boolean;
  private readonly modelId: string;
  private readonly thinkingLevel?: ModelThinkingLevel;

  constructor({ config = {} }: { config?: ProviderConfig } = {}) {
    if (config.omitPromptSections !== undefined)
      throw new Error(
        'omitPromptSections is unavailable: the modeling runtime owns one shipped instruction set.',
      );
    this.provider =
      config.providerId ?? process.env.EVIDENCE_EVAL_PROVIDER ?? 'openai';
    this.modelId =
      config.modelId ?? process.env.EVIDENCE_EVAL_MODEL ?? 'gpt-4.1-mini';
    this.mode = config.mode;
    this.suite = config.suite;
    this.captureTrace = config.captureTrace ?? hasLangfuseKeys();
    this.thinkingLevel = config.thinkingLevel;
  }

  id() {
    return `evidence:${this.provider}:${this.modelId}:${this.thinkingLevel ?? 'default'}`;
  }

  private launchConfig(directory: string) {
    const apiKey =
      this.provider === (process.env.EVIDENCE_EVAL_PROVIDER ?? 'openai')
        ? process.env.EVIDENCE_EVAL_API_KEY
        : undefined;
    return {
      agentDir: process.env[PI_AGENT_DIR_ENV] ?? directory,
      providerId: this.provider,
      modelId: this.modelId,
      ...(this.thinkingLevel && { thinkingLevel: this.thinkingLevel }),
      ...(apiKey && { apiKey }),
    };
  }

  private async modelOptions(directory: string) {
    const config = this.launchConfig(directory);
    const modelRuntime = await createIsolatedPiModelRuntime(
      config.agentDir,
      config.apiKey ? { [this.provider]: config.apiKey } : {},
    );
    const model = modelRuntime
      .getAvailableSnapshot()
      .find((m) => m.provider === this.provider && m.id === this.modelId);
    if (!model)
      throw new Error(
        `Model unavailable: ${this.id()}. Configure the Pi model and its API key.`,
      );
    if (
      this.thinkingLevel !== undefined &&
      !getSupportedThinkingLevels(model).includes(this.thinkingLevel)
    )
      throw new Error(`Unsupported thinking level: ${this.id()}`);
    return { modelRuntime, config };
  }

  async callApi(
    prompt: string,
    context?: CallApiContextParams,
    options?: CallApiOptionsParams,
  ): Promise<ProviderResponse> {
    const telemetry = this.captureTrace
      ? await createHarnessTelemetry(evalTraceEnv())
      : undefined;
    const trial = this.suite && experimentTrial(this.suite, prompt, context);
    const span = trial && telemetry?.startExperimentTrial?.(trial);
    const started = performance.now();
    let response: ProviderResponse | undefined;
    try {
      response =
        this.mode === 'echo'
          ? { output: prompt }
          : await this.model(prompt, context, options, telemetry);
      if (span && trial) {
        const metrics = response.metadata
          ?.draftMetrics as EvidenceMetadata['draftMetrics'];
        response.metadata = {
          ...response.metadata,
          draftMetrics: {
            latencyMs: Math.round(performance.now() - started),
            ...metrics,
            traceId: span.traceId,
            observationId: span.observationId,
            runId: trial.runId,
          },
        };
      }
      return response;
    } finally {
      if (span)
        span.finish(
          typeof response?.output === 'string' ? response.output : undefined,
          !response || Boolean(response.error),
        );
      await telemetry?.shutdown().catch(() => {
        console.warn(
          'Could not export this eval trace. See the local Promptfoo result.',
        );
      });
    }
  }

  private async model(
    prompt: string,
    context?: CallApiContextParams,
    options?: CallApiOptionsParams,
    telemetry?: HarnessTelemetry,
  ): Promise<ProviderResponse> {
    const vars = context?.vars ?? {};
    if (Object.hasOwn(vars, 'example'))
      throw new Error('Select an internal model using vars.fixture');
    if (this.suite === 'business-matrix') {
      if (
        !process.env.EVIDENCE_EVAL_PROVIDER?.trim() ||
        !process.env.EVIDENCE_EVAL_MODEL?.trim() ||
        !process.env.EVIDENCE_EVAL_GRADER?.trim()
      )
        throw Error(
          'Explicit modeling provider, model and independent grader required for business-matrix',
        );
      const revision = revisionId.safeParse(vars.businessCase);
      if (revision.success)
        return runBusinessRevision(
          revision.data,
          prompt,
          vars.turns,
          (root) => this.launchConfig(root),
          options?.abortSignal,
        );
    }
    if (vars.reviewCase !== undefined)
      return runReviewEvaluation(
        vars.reviewCase,
        prompt,
        (root) => this.launchConfig(root),
        options?.abortSignal,
      );
    const checks =
      this.suite || vars.checks !== undefined
        ? caseChecks.parse(vars.checks)
        : undefined;
    const turns = vars.turns ?? [];
    if (
      !Array.isArray(turns) ||
      !turns.every((t) => typeof t === 'string' && t.trim())
    )
      throw new Error('turns must contain non-empty follow-up messages');
    const signal = options?.abortSignal;
    signal?.throwIfAborted();
    const directory = await mkdtemp(path.join(tmpdir(), 'evidence-eval-'));
    let host: EvalModelingHost | undefined;
    let pi: PiModelingRunner | undefined;
    try {
      const fixture = vars.fixture as FixtureOptions['fixture'] | undefined;
      const document = vars.document as DomainModelDocument | undefined;
      const assumptions = vars.assumptions as
        | DomainModelDocument['assumptions']
        | undefined;
      host = await createInMemoryMcpClient({
        ...(fixture !== undefined && { fixture }),
        ...(document !== undefined && { document }),
        ...(assumptions !== undefined && { assumptions }),
        mode: checks?.noWriteToolsCalled ? 'R' : 'W',
      });
      const before = await host.snapshot();
      const beforeDocument = before.document;
      const evalHost = host;
      const executeReceipts: ModelingExecuteResponse[] = [];
      const settlementReceipts: ModelingExecuteResponse[] = [];
      // Record raw workspace outcomes before the Agent decorates them. The
      // host-only settlement is separate from the model's execute call.
      const port = {
        ...evalHost.port,
        beginTurn() {
          const turn = evalHost.port.beginTurn();
          return {
            ...turn,
            async finish(...args: Parameters<typeof turn.finish>) {
              const result = await turn.finish(...args);
              if (result) settlementReceipts.push(result);
              return result;
            },
          };
        },
        async call(name: string, args: unknown, signal?: AbortSignal) {
          const result = await evalHost.port.call(name, args, signal);
          if (name === 'execute')
            executeReceipts.push(ModelingExecuteResponseSchema.parse(result));
          return result;
        },
      };
      const writeTools = host.port
        .listTools()
        .filter((tool) => tool.annotations.readOnlyHint === false)
        .map(({ name }) => name);
      const toolCalls: ToolUpdate[] = [];
      const turnEnds: number[] = [];
      const turnOutputs: string[] = [];
      const turnSnapshots: EvidenceMetadata['turnSnapshots'] = [];
      let sensorOutcome: SensorOutcome | undefined;
      let errorMessage: string | undefined;
      let draftMetrics: EvidenceMetadata['draftMetrics'];
      const observations: ModelingTaskObservation[] = [];
      const { config, modelRuntime } = await this.modelOptions(directory);
      signal?.throwIfAborted();
      const baseRunner = createPiModelingRunner({
        cwd: host.root,
        config,
        modelRuntime,
        ...(telemetry && { telemetry }),
      });
      const recordingRunner: PiModelingRunner = {
        run(turn) {
          return baseRunner.run({
            ...turn,
            async call(name, args, callId, toolSignal) {
              const toolCallId = callId || randomUUID();
              toolCalls.push({
                sessionUpdate: 'tool_call',
                toolCallId,
                name,
                title: name,
                status: 'in_progress',
                rawInput: args,
              });
              try {
                const output = await turn.call(name, args, callId, toolSignal);
                toolCalls.push({
                  sessionUpdate: 'tool_call_update',
                  toolCallId,
                  name,
                  status: 'completed',
                  rawOutput: output,
                });
                return output;
              } catch (error) {
                toolCalls.push({
                  sessionUpdate: 'tool_call_update',
                  toolCallId,
                  name,
                  status: 'failed',
                  rawOutput:
                    error instanceof Error ? error.message : String(error),
                });
                throw error;
              }
            },
          });
        },
        dispose: () => baseRunner.dispose(),
      };
      pi = recordingRunner;
      const taskId = randomUUID();
      const task = createModelingTask({
        port,
        pi: recordingRunner,
        taskId,
        observe: (event) => observations.push(event),
      });
      const modelStart = performance.now();
      const material =
        typeof vars.material === 'string' ? vars.material : undefined;
      const request =
        material && typeof vars.request === 'string' ? vars.request : prompt;
      const messages = [request, ...turns];
      for (const [index, text] of messages.entries()) {
        signal?.throwIfAborted();
        const turnId = randomUUID();
        const started = performance.now();
        const result = await task.run({
          turnId,
          text,
          ...(index === 0 && material && { materials: [material] }),
          ...(signal && { signal }),
          discussionOnly: checks?.noWriteToolsCalled === true,
        });
        const latencyMs = Math.round(performance.now() - started);
        const turnObservations = observations.filter(
          (event) => event.turnId === turnId,
        );
        const generations = turnObservations.filter(
          (
            event,
          ): event is Extract<
            ModelingTaskObservation,
            { kind: 'generation' }
          > => event.kind === 'generation',
        );
        if (result.status === 'completed') {
          turnOutputs.push(result.answer.answer);
        } else if (result.status === 'cancelled') {
          errorMessage = 'Pi turn was cancelled';
          break;
        } else {
          turnOutputs.push('');
          errorMessage =
            result.status === 'failed'
              ? (result.message ?? `Modeling task failed: ${result.reason}`)
              : result.status === 'paused'
                ? `Modeling task paused: ${result.reason}`
                : `Modeling task invalid answer: ${result.reason}`;
        }
        const snapshot = await host.snapshot();
        sensorOutcome = await host.runSensors();
        const blockerCodes = sensorOutcome.report.issues.flatMap(
          ({ severity, code }) => (severity === 'block' ? [code] : []),
        );
        const llmTurns = generations.length;
        turnSnapshots.push({
          turn: index + 1,
          document: snapshot.document,
          blockCount: blockerCodes.length,
          blockerCodes,
          llmTurns,
          latencyMs,
        });
        turnEnds.push(toolCalls.length);
        if (!draftMetrics) {
          const firstUsage = generations.find((event) => event.usage)?.usage;
          draftMetrics = {
            llmTurns,
            ...(firstUsage && {
              firstInputTokens:
                (firstUsage.input ?? 0) +
                (firstUsage.cacheRead ?? 0) +
                (firstUsage.cacheWrite ?? 0),
            }),
            latencyMs,
          };
        }
        if (result.status !== 'completed') break;
      }
      if (!draftMetrics)
        draftMetrics = {
          llmTurns: 0,
          latencyMs: Math.round(performance.now() - modelStart),
        };
      const finalSnapshot = await host.snapshot();
      sensorOutcome ??= await host.runSensors();
      const generationUsage = observations
        .filter(
          (
            event,
          ): event is Extract<
            ModelingTaskObservation,
            { kind: 'generation' }
          > => event.kind === 'generation',
        )
        .map((event) => event.usage)
        .filter((usage) => usage !== undefined);
      const tokenUsage = generationUsage.length
        ? generationUsage.reduce(
            (total, usage) => ({
              input: total.input + (usage.input ?? 0),
              output: total.output + (usage.output ?? 0),
              cacheRead: total.cacheRead + (usage.cacheRead ?? 0),
              cacheWrite: total.cacheWrite + (usage.cacheWrite ?? 0),
            }),
            { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          )
        : undefined;
      const promptTokens = tokenUsage
        ? tokenUsage.input + tokenUsage.cacheRead + tokenUsage.cacheWrite
        : undefined;
      let directSave: EvidenceMetadata['directSave'];
      if (checks?.directSave || executeReceipts.length) {
        const committed =
          checks?.directSave &&
          settlementReceipts.find(({ status }) => status === 'committed');
        const stored =
          committed &&
          (await host.inspect({
            view: 'operation',
            ref: { kind: 'operation', id: committed.operationId },
          }));
        directSave = {
          before: { revision: before.revision, digest: before.digest },
          after: {
            revision: finalSnapshot.revision,
            digest: finalSnapshot.digest,
          },
          executeReceipts,
          settlementReceipts,
          ...(stored?.status === 'ok' &&
            stored.data.view === 'operation' && {
              storedReceipt: stored.data.receipt,
            }),
        };
      }
      const metadata: EvidenceMetadata = {
        modeling: true,
        ...(directSave && { directSave }),
        toolCalls,
        turnEnds,
        turnOutputs,
        turnSnapshots,
        draftMetrics,
        writeTools,
        beforeDocument: structuredClone(beforeDocument),
        finalDocument: structuredClone(finalSnapshot.document),
        sensorOutcome,
      };
      return {
        output: turns.length
          ? turnOutputs
              .map((reply, index) => `[第 ${index + 1} 轮回复]\n${reply}`)
              .join('\n\n')
          : (turnOutputs[0] ?? ''),
        error: errorMessage,
        tokenUsage:
          tokenUsage && promptTokens !== undefined
            ? {
                prompt: promptTokens,
                completion: tokenUsage.output,
                cached: tokenUsage.cacheRead,
                total: promptTokens + tokenUsage.output,
              }
            : undefined,
        metadata,
      };
    } finally {
      try {
        await pi?.dispose();
      } finally {
        try {
          await host?.close();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    }
  }
}
