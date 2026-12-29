import path from 'node:path';
import {
  getCurrentSystemPrompt,
  getCurrentTools,
  type Api,
  type AssistantMessage,
  type Model,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import {
  clampMaxTokensToContext,
  MIN_ANSWER_TOKENS,
} from '@earendil-works/pi-ai/api/simple-options';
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
  minOutput?: number;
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
  // Returning zero blocks the provider request, not just its eventual output.
  beforeGeneration(generation: PiModelingGeneration): number;
  generationFinished(generation: PiModelingGenerationResult): void;
  /** Optional business validation before the generation's parent trace ends. */
  settle?(
    result: PiModelingTurnResult,
  ): Promise<{ status: string; reason?: string }>;
  toolAttempt(name: string, callId: string): void;
  /** The argument schema rejected a call before it could reach `call`. */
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
  | { stopReason: 'blocked' | 'cancelled' | 'max_tokens' }
  | { stopReason: 'provider_error'; message: string };

export interface PiModelingRunner {
  run(turn: PiModelingTurn): Promise<PiModelingTurnResult>;
  dispose(): Promise<void>;
}

// Count non-ASCII bytes conservatively for multilingual Evidence inputs; the
// task calibrates this estimate against cache-inclusive provider usage.
function estimate(value: unknown) {
  return Math.ceil(Buffer.byteLength(JSON.stringify(value) ?? '') / 3) + 8;
}
function estimateContext(
  context: TranscriptContext,
  input: PiModelingTurn['input'],
): PiInputEstimate {
  const parts = {
    instructions: estimate(getCurrentSystemPrompt(context.messages)),
    tools: estimate(getCurrentTools(context.messages)),
    user: 0,
    state: 0,
    generation: 0,
    model: 0,
    guide: 0,
  };
  for (const message of context.messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      const { state, currentSlice, carriedSources, ...user } = input;
      parts.state += estimate(state);
      parts.model += estimate(currentSlice) + estimate(carriedSources);
      parts.user += estimate(user);
      continue;
    }
    // Write receipts and diagnostics describe this turn's generated candidate,
    // not additional source material selected by a read.
    const part =
      message.role === 'assistant' || message.toolName === 'execute'
        ? 'generation'
        : message.toolName === 'read_guide'
          ? 'guide'
          : 'model';
    parts[part] += estimate(message.content);
  }
  return parts;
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
          // Pending approval permits only an explanation. Drop tool schemas
          // from that generation rather than spending its context on them.
          if (
            tool.name === 'execute' &&
            typeof result === 'object' &&
            result !== null &&
            'status' in result &&
            result.status === 'needs_approval'
          )
            session.setActiveToolsByName([]);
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
            settingsManager: SettingsManager.inMemory(),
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
          let blocked = false;
          let final: AssistantMessage | undefined;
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
              for (const content of final.content) {
                if (content.type === 'toolCall')
                  turn.toolAttempt(content.name, content.id);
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
              span?.startTool(event.toolName, event.toolCallId, event.args);
              turn.onStream?.({
                kind: 'tool_started',
                name: event.toolName,
                callId: event.toolCallId,
              });
            } else if (event.type === 'tool_execution_end') {
              // Pi omits the execution duration for errors during preparation.
              // Do not count errors from turn.call a second time.
              if (
                event.isError &&
                event.durationMs === undefined &&
                !signal.aborted
              ) {
                const call = final?.content.find(
                  (part) =>
                    part.type === 'toolCall' && part.id === event.toolCallId,
                );
                turn.toolRejected?.(
                  event.toolName,
                  call?.type === 'toolCall' ? call.arguments : undefined,
                  event.toolCallId,
                );
              }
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
          session.agent.streamFunction = async (current, context, options) => {
            signal.throwIfAborted();
            // Responses adapters round caps below 16 up to the wire minimum.
            const responses =
              current.api === 'openai-responses' ||
              current.api === 'openai-codex-responses' ||
              current.api === 'azure-openai-responses';
            // Bedrock negotiates thinking by model name internally and does not
            // expose that check. Skip optional thinking on either adapter when
            // the cap cannot fit a manual thinking budget and an answer.
            const thinkingMayNeedBudget =
              !!options?.reasoning &&
              (current.api === 'bedrock-converse-stream' ||
                (current.api === 'anthropic-messages' &&
                  !(current as Model<'anthropic-messages'>).compat
                    ?.forceAdaptiveThinking));
            const maxOutput =
              responses || thinkingMayNeedBudget
                ? clampMaxTokensToContext(current, context, current.maxTokens)
                : current.maxTokens;
            const minOutput = responses ? 16 : 1;
            const generation: PiModelingGeneration = {
              attempt: ++attempts,
              modelId: current.id,
              provider: current.provider,
              input:
                estimateInput?.(current, context) ??
                estimateContext(context, turn.input),
              tools: getCurrentTools(context.messages).map((tool) => tool.name),
              contextWindow: current.contextWindow,
              minOutput,
              maxOutput,
            };
            const maxTokens = Math.min(
              turn.beforeGeneration(generation),
              maxOutput,
            );
            if (maxTokens < minOutput) {
              blocked = true;
              throw Error('modeling.generation_blocked');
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
              // Some adapters (such as Anthropic thinking) expand maxTokens up
              // to the model limit. Apply the approved ceiling to both inputs.
              const bounded =
                maxTokens < current.maxTokens
                  ? { ...current, maxTokens }
                  : current;
              const events = await stream(bounded, context, {
                ...options,
                maxTokens,
                // The manual Anthropic mode needs 1024 tokens in addition to
                // Pi's answer room. Prefer an answer without optional thinking.
                ...(thinkingMayNeedBudget &&
                  maxTokens < 1024 + MIN_ANSWER_TOKENS && {
                    reasoning: undefined,
                  }),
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
                const { input, output, cacheRead, cacheWrite } = response.usage;
                const error =
                  response.stopReason === 'error'
                    ? generationErrorInfo(
                        response.errorMessage,
                        response.provider,
                        started,
                        chunks,
                      )
                    : undefined;
                generationTrace?.finish(response, error);
                finished(
                  response.stopReason,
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
              if (blocked) return { stopReason: 'blocked' };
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
              if (blocked) return { stopReason: 'blocked' };
              return {
                stopReason: 'provider_error',
                message: modelFailureMessage(error, config.subscription),
              };
            } finally {
              session.agent.streamFunction = stream;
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
            modelingProtocol: 2,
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
