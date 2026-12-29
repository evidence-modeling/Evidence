import path from 'node:path';
import {
  createAssistantMessageEventStream,
  getCurrentTools,
  type Api,
  type AssistantMessage,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  SessionManager,
  SettingsManager,
  type ModelRuntime,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import {
  createHarnessTelemetry,
  type HarnessTelemetry,
  type TurnSpan,
  type TurnTrace,
} from '../telemetry/otelHarnessTracer.js';
import {
  modelingOutputCapacity,
  modelingOutputOptions,
} from './piModelingCapacity.js';
import {
  estimateModelingContext,
  ModelingContextProjection,
} from './piModelingContext.js';
import {
  isModelingContextOverflow,
  validModelingUsage,
  withoutModelingUsage,
} from './piModelingUsage.js';
import {
  generationErrorInfo,
  modelFailureMessage,
  openPiModelRuntime,
  selectPiModel,
  type BuiltinPiLaunchConfig,
} from './piModelRuntime.js';

export interface PiModelingRunnerOptions {
  cwd: string;
  config: BuiltinPiLaunchConfig;
  modelRuntime?: ModelRuntime;
  telemetry?: HarnessTelemetry;
  /** Optional exact tokenizer for the configured provider/model; no remote request. */
  estimateInput?: (
    model: Model<Api>,
    context: TranscriptContext,
  ) => PiInputEstimate;
  onTurnTrace?: (trace: TurnTrace) => void;
  requestHeaders?: (input: {
    taskId: string;
    turnId: string;
    generation: number;
  }) => Record<string, string>;
}

export interface PiInputEstimate {
  instructions: number;
  tools: number;
  user: number;
  state: number;
  generation: number;
  model: number;
  guide: number;
}

export interface PiModelingGeneration {
  attempt: number;
  modelId: string;
  provider: string;
  tools: string[];
  input: PiInputEstimate;
  contextWindow: number;
  minOutput: number;
  /** Context- and provider-clamped output capacity; zero if no legal request fits. */
  maxOutput: number;
}

export type PiModelingGenerationResult = PiModelingGeneration & {
  durationMs: number;
  outputLimit: number;
  status: string;
  usage?: Pick<
    AssistantMessage['usage'],
    'input' | 'output' | 'cacheRead' | 'cacheWrite'
  >;
};

export type PiModelingStreamEvent =
  | { kind: 'answer_start' }
  | { kind: 'answer_delta'; text: string; verified: false }
  | { kind: 'tool_started' | 'tool_finished'; name: string; callId: string };

export interface PiModelingTurn {
  taskId: string;
  turnId: string;
  instructions: string;
  input: Record<string, unknown>;
  signal: AbortSignal;
  onStream?: (event: PiModelingStreamEvent) => void;
  onTraceSpan?: (span: TurnSpan) => void;
  traceSpan?: TurnSpan;
  tools: readonly {
    name: string;
    description: string;
    inputSchema: object;
    annotations: { readOnlyHint: boolean };
  }[];
  // Returning less than minOutput blocks the provider request.
  beforeGeneration(generation: PiModelingGeneration): number;
  generationFinished(generation: PiModelingGenerationResult): void;
  /** Releases deduplication for read results no longer visible to the model. */
  forgetReadResults?(callIds: readonly string[]): void;
  /** Optional business validation before the generation's parent trace ends. */
  settle?(
    result: PiModelingTurnResult,
  ): Promise<{ status: string; reason?: string }>;
  toolAttempt(name: string, callId: string): void;
  /** An offered tool was rejected before the custom call could execute. */
  toolRejected?(name: string, args: unknown, callId: string): void;
  call(
    name: string,
    args: unknown,
    callId: string,
    signal: AbortSignal,
  ): Promise<object>;
}

export type PiModelingTurnResult =
  | { stopReason: 'end_turn'; text: string }
  | { stopReason: 'blocked' | 'cancelled' | 'context_overflow' | 'max_tokens' }
  | { stopReason: 'provider_error'; message: string };

export interface PiModelingRunner {
  run(turn: PiModelingTurn): Promise<PiModelingTurnResult>;
  dispose(): Promise<void>;
}

/** Provider services can be reused; every run gets a fresh, nonpersisted Pi session. */
export function createPiModelingRunner({
  cwd,
  config,
  modelRuntime: provided,
  telemetry: providedTelemetry,
  estimateInput,
  onTurnTrace,
  requestHeaders,
}: PiModelingRunnerOptions): PiModelingRunner {
  if (![cwd, config.agentDir].every(path.isAbsolute))
    throw Error('Pi requires absolute workspace and agent paths.');
  let models: Promise<ModelRuntime> | undefined;
  let telemetry: Promise<HarnessTelemetry> | undefined;
  let disposed = false;
  const active = new Set<Promise<PiModelingTurnResult>>();
  const closing = new AbortController();

  async function run(turn: PiModelingTurn): Promise<PiModelingTurnResult> {
    const signal = AbortSignal.any([turn.signal, closing.signal]);
    try {
      signal.throwIfAborted();
      const modelRuntime = await (models ??= openPiModelRuntime(
        config,
        provided,
      ).catch((error) => {
        models = undefined;
        throw error;
      }));
      signal.throwIfAborted();
      const model = selectPiModel(config, modelRuntime);
      const names = new Set(turn.tools.map(({ name }) => name));
      const customTools: ToolDefinition<{
        '~unsafe': Record<string, unknown>;
      }>[] = turn.tools.map((tool) => ({
        name: tool.name,
        label: tool.name,
        description: tool.description,
        parameters: tool.inputSchema as unknown as {
          '~unsafe': Record<string, unknown>;
        },
        annotations: tool.annotations,
        executionMode: 'sequential',
        async execute(callId, input, toolSignal) {
          const callSignal = toolSignal
            ? AbortSignal.any([signal, toolSignal])
            : signal;
          callSignal.throwIfAborted();
          const result = await turn.call(tool.name, input, callId, callSignal);
          // Pending approval permits an explanation, not another tool call.
          if (
            tool.name === 'execute' &&
            'status' in result &&
            result.status === 'needs_approval'
          ) {
            session.setActiveToolsByName([]);
          }
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            details: result,
          };
        },
      }));
      const runtime = await createAgentSessionRuntime(
        async ({ sessionManager }) => {
          const services = await createAgentSessionServices({
            cwd,
            agentDir: config.agentDir,
            modelRuntime,
            settingsManager: SettingsManager.inMemory({ cacheWarming: 'off' }),
            resourceLoaderOptions: {
              noSkills: true,
              noExtensions: true,
              noPromptTemplates: true,
              noThemes: true,
              noContextFiles: true,
              systemPromptOverride: () => turn.instructions,
              appendSystemPromptOverride: () => [],
            },
          });
          return {
            ...(await createAgentSessionFromServices({
              services,
              sessionManager,
              model,
              thinkingLevel: config.thinkingLevel,
              noTools: 'builtin',
              customTools,
              tools: [...names],
            })),
            services,
            diagnostics: services.diagnostics,
          };
        },
        {
          cwd,
          agentDir: config.agentDir,
          sessionManager: SessionManager.inMemory(cwd),
        },
      );
      const { session } = runtime;
      const cancel = () => {
        void session.abort().catch(() => undefined);
      };
      try {
        session.setAutoCompactionEnabled(false);
        session.setAutoRetryEnabled(false);
        await session.bindExtensions({});
        signal.throwIfAborted();
        signal.addEventListener('abort', cancel, { once: true });
        const identity = {
          taskId: turn.taskId,
          turnId: turn.turnId,
          sessionId: session.sessionManager.getSessionId(),
          requestAttempt: 1,
        };
        async function traceTurn(
          span?: TurnSpan,
        ): Promise<PiModelingTurnResult> {
          if (span) {
            onTurnTrace?.({ ...identity, parent: span.parent });
            turn.onTraceSpan?.(span);
          }
          let attempts = 0;
          let preflightStop: 'blocked' | 'context_overflow' | undefined;
          let activeContextWindow = model.contextWindow;
          let final: AssistantMessage | undefined;
          let activeToolArguments: unknown;
          const projection = new ModelingContextProjection(
            new Set(
              turn.tools
                .filter((tool) => tool.annotations.readOnlyHint)
                .map((tool) => tool.name),
            ),
            turn.forgetReadResults?.bind(turn),
          );
          const unsubscribe = session.subscribe((event) => {
            if (
              event.type === 'message_start' &&
              event.message.role === 'assistant'
            ) {
              turn.onStream?.({ kind: 'answer_start' });
            } else if (
              event.type === 'message_end' &&
              event.message.role === 'assistant'
            ) {
              final = event.message;
              if (
                (final.stopReason === 'stop' ||
                  final.stopReason === 'toolUse') &&
                !isModelingContextOverflow(final, activeContextWindow)
              ) {
                for (const content of final.content) {
                  if (content.type === 'toolCall')
                    turn.toolAttempt(content.name, content.id);
                }
              }
            } else if (
              event.type === 'message_update' &&
              event.assistantMessageEvent.type === 'text_delta'
            ) {
              turn.onStream?.({
                kind: 'answer_delta',
                text: event.assistantMessageEvent.delta,
                verified: false,
              });
            } else if (event.type === 'tool_execution_start') {
              // Modeling tools run sequentially, so track this occurrence
              // rather than looking up potentially reused IDs in the response.
              activeToolArguments = event.args;
              span?.startTool(event.toolName, event.toolCallId, event.args);
              turn.onStream?.({
                kind: 'tool_started',
                name: event.toolName,
                callId: event.toolCallId,
              });
            } else if (event.type === 'tool_execution_end') {
              if (
                turn.toolRejected &&
                event.isError &&
                event.durationMs === undefined &&
                names.has(event.toolName) &&
                !signal.aborted &&
                final &&
                (final.stopReason === 'stop' ||
                  final.stopReason === 'toolUse') &&
                !isModelingContextOverflow(final, activeContextWindow)
              ) {
                turn.toolRejected(
                  event.toolName,
                  activeToolArguments,
                  event.toolCallId,
                );
              }
              activeToolArguments = undefined;
              span?.endTool(
                event.toolName,
                event.toolCallId,
                event.isError,
                undefined,
                event.result?.details,
              );
              turn.onStream?.({
                kind: 'tool_finished',
                name: event.toolName,
                callId: event.toolCallId,
              });
            }
          });
          const stream = session.agent.streamFunction;
          const beforeToolCall = session.agent.beforeToolCall;
          const finishTurn = session.agent.finishTurn;
          session.agent.beforeToolCall = async (call, abortSignal) =>
            isModelingContextOverflow(
              call.assistantMessage,
              activeContextWindow,
            )
              ? {
                  block: true,
                  reason: 'modeling.context_overflow',
                  terminate: true,
                }
              : beforeToolCall?.(call, abortSignal);
          // Pi can normally continue after rejecting truncated tool calls. Here
          // the caller must see the truncation rather than a silent extra turn.
          session.agent.finishTurn = (completed, abortSignal) =>
            completed.message.stopReason === 'length' ||
            isModelingContextOverflow(completed.message, activeContextWindow)
              ? { action: 'end' }
              : finishTurn?.(completed, abortSignal);
          async function openStream(
            current: Model<Api>,
            originalContext: TranscriptContext,
            options?: SimpleStreamOptions,
          ) {
            signal.throwIfAborted();
            let context: TranscriptContext;
            let input: PiInputEstimate;
            let capacity: Pick<PiModelingGeneration, 'minOutput' | 'maxOutput'>;
            do {
              context = projection.apply(originalContext);
              const exact = estimateInput?.(current, context);
              input = exact ?? estimateModelingContext(context, turn.input);
              const sum = Object.values(input).reduce(
                (total, n) => total + n,
                0,
              );
              capacity = modelingOutputCapacity(
                current,
                context,
                exact
                  ? sum
                  : Math.max(sum, estimateContextTokens(context).tokens),
                options,
                config.subscription,
              );
            } while (
              !capacity.maxOutput &&
              projection.evictOldRead(originalContext)
            );
            activeContextWindow = current.contextWindow;
            const generation: PiModelingGeneration = {
              attempt: ++attempts,
              modelId: current.id,
              provider: current.provider,
              input,
              tools: getCurrentTools(context.messages).map((tool) => tool.name),
              contextWindow: current.contextWindow,
              ...capacity,
            };
            const maxTokens = Math.min(
              generation.maxOutput,
              Math.floor(turn.beforeGeneration(generation)),
            );
            if (!(maxTokens >= generation.minOutput)) {
              preflightStop =
                generation.maxOutput === 0 ? 'context_overflow' : 'blocked';
              throw Error(`modeling.${preflightStop}`);
            }
            const started = performance.now();
            let chunks = 0;
            const generationTrace = span?.startGeneration(current, context, {
              ...generation,
              input: { ...generation.input },
              maxOutput: maxTokens,
            });
            const finished = (
              status: string,
              usage?: PiModelingGenerationResult['usage'],
            ) =>
              turn.generationFinished({
                ...generation,
                status,
                durationMs: performance.now() - started,
                usage,
                outputLimit: maxTokens,
              });
            const interrupt = (error: unknown) => {
              const aborted =
                signal.aborted || options?.signal?.aborted === true;
              generationTrace?.interrupt(
                aborted,
                generationErrorInfo(error, current.provider, started, chunks),
              );
              finished(aborted ? 'aborted' : 'error');
            };
            try {
              // Some adapters use the model's maxTokens in addition to the
              // request ceiling, so enforce the authorized limit on both.
              const bounded =
                maxTokens < current.maxTokens
                  ? { ...current, maxTokens }
                  : current;
              const events = await stream(bounded, context, {
                ...options,
                ...modelingOutputOptions(current, maxTokens, options),
                ...(projection.changed && { disableContinuation: true }),
                ...(requestHeaders && {
                  headers: {
                    ...options?.headers,
                    ...requestHeaders({
                      taskId: turn.taskId,
                      turnId: turn.turnId,
                      generation: generation.attempt,
                    }),
                  },
                }),
                onProviderStreamEvent(data, eventModel) {
                  chunks++;
                  return options?.onProviderStreamEvent?.(data, eventModel);
                },
              });
              // The result promise observes usage without consuming the iterator.
              void events.result().then((response) => {
                const validUsage = validModelingUsage(response.usage);
                const measured = validUsage
                  ? response
                  : withoutModelingUsage(response);
                const { input, output, cacheRead, cacheWrite } = measured.usage;
                const error =
                  response.stopReason === 'error'
                    ? generationErrorInfo(
                        response.errorMessage,
                        response.provider,
                        started,
                        chunks,
                      )
                    : undefined;
                generationTrace?.finish(measured, error);
                finished(
                  isModelingContextOverflow(response, current.contextWindow)
                    ? 'context_overflow'
                    : response.stopReason,
                  input || output || cacheRead || cacheWrite
                    ? { input, output, cacheRead, cacheWrite }
                    : undefined,
                );
              }, interrupt);
              return events;
            } catch (error) {
              interrupt(error);
              throw error;
            }
          }
          session.agent.streamFunction = async (current, context, options) => {
            for (;;) {
              const events = await openStream(current, context, options);
              const eviction = projection.findOlderExchange(context);
              if (!eviction) return events;
              const iterator = events[Symbol.asyncIterator]();
              const first = await iterator.next();
              const second =
                !first.done && first.value.type === 'start'
                  ? await iterator.next()
                  : undefined;
              const next = second ?? first;
              const terminal = next.done ? undefined : next.value;
              const response =
                terminal?.type === 'error'
                  ? terminal.error
                  : terminal?.type === 'done'
                    ? terminal.message
                    : undefined;
              // Retry a provider-confirmed overflow only if this generation
              // has not emitted output and we can make the request smaller.
              if (
                !signal.aborted &&
                response &&
                isModelingContextOverflow(response, current.contextWindow)
              ) {
                await iterator.return?.();
                projection.evictExchange(context, eviction);
                continue;
              }
              // Forward at the consumer's pace without a second event queue.
              const forwarded = createAssistantMessageEventStream();
              forwarded.result = () => events.result();
              forwarded[Symbol.asyncIterator] = async function* () {
                if (!first.done) yield first.value;
                if (second && !second.done) yield second.value;
                if (!next.done)
                  yield* { [Symbol.asyncIterator]: () => iterator };
              };
              return forwarded;
            }
          };
          async function generate(): Promise<PiModelingTurnResult> {
            try {
              signal.throwIfAborted();
              await session.prompt(JSON.stringify(turn.input), {
                expandPromptTemplates: false,
                preflightResult(status) {
                  if (status === 'started' && signal.aborted)
                    queueMicrotask(cancel);
                },
              });
              if (signal.aborted) return { stopReason: 'cancelled' };
              if (preflightStop) return { stopReason: preflightStop };
              if (
                final &&
                isModelingContextOverflow(final, activeContextWindow)
              )
                return { stopReason: 'context_overflow' };
              switch (final?.stopReason) {
                case 'length':
                  return { stopReason: 'max_tokens' };
                case 'aborted':
                  return { stopReason: 'cancelled' };
                case 'stop':
                  return {
                    stopReason: 'end_turn',
                    text: final.content
                      .flatMap((part) =>
                        part.type === 'text' ? [part.text] : [],
                      )
                      .join('\n'),
                  };
                default:
                  return {
                    stopReason: 'provider_error',
                    message: modelFailureMessage(
                      final?.errorMessage,
                      config.subscription,
                    ),
                  };
              }
            } catch (error) {
              if (signal.aborted) return { stopReason: 'cancelled' };
              if (preflightStop) return { stopReason: preflightStop };
              return {
                stopReason: 'provider_error',
                message: modelFailureMessage(error, config.subscription),
              };
            } finally {
              session.agent.streamFunction = stream;
              session.agent.beforeToolCall = beforeToolCall;
              session.agent.finishTurn = finishTurn;
              unsubscribe();
            }
          }
          const result = await generate();
          if (turn.settle) {
            const outcome = await turn.settle(result);
            span?.recordModelingOutcome?.(outcome);
          }
          return result;
        }
        if (turn.traceSpan) return await traceTurn(turn.traceSpan);
        const trace = await (telemetry ??= Promise.resolve(
          providedTelemetry ?? createHarnessTelemetry(),
        ));
        return await trace.withTurnSpan(
          {
            ...identity,
            modelId: model.id,
            systemPrompt: turn.instructions,
            userText: '',
            modeling: true,
            writeTools: new Set(
              turn.tools
                .filter((tool) => !tool.annotations.readOnlyHint)
                .map((tool) => tool.name),
            ),
          },
          traceTurn,
        );
      } finally {
        signal.removeEventListener('abort', cancel);
        await runtime.dispose();
      }
    } catch (error) {
      return signal.aborted
        ? { stopReason: 'cancelled' }
        : {
            stopReason: 'provider_error',
            message: modelFailureMessage(error, config.subscription),
          };
    }
  }
  return {
    run(turn) {
      if (disposed) throw Error('modeling.runner_closed');
      const result = run(turn).finally(() => active.delete(result));
      active.add(result);
      return result;
    },
    async dispose() {
      disposed = true;
      closing.abort();
      await Promise.allSettled(active);
      if (!providedTelemetry) await (await telemetry)?.shutdown();
    },
  };
}
