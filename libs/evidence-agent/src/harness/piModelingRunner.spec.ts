import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import {
  createAssistantMessageEventStream,
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
  getCurrentTools,
  normalizeContext,
  type AssistantMessage,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace';
import { expect, it, vi } from 'vitest';
import { createIsolatedPiModelRuntime } from '../completion/modelOptions.js';
import {
  createHarnessTelemetry,
  TURN_TRACE_NAME,
} from '../telemetry/otelHarnessTracer.js';
import {
  createPiModelingRunner,
  type PiInputEstimate,
  type PiModelingGeneration,
  type PiModelingRunnerOptions,
  type PiModelingStreamEvent,
  type PiModelingTurn,
} from './piModelingRunner.js';

it('honors provider output floors without raising the host cap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'evidence-pi-cap-'));
  const payloads: unknown[] = [];
  const server = createServer(async (req, res) => {
    payloads.push(JSON.parse((await buffer(req)).toString()));
    // Only the outgoing provider payload is under test.
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Local fixture stopped' } }));
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, '127.0.0.1', listening.resolve);
  await listening.promise;
  vi.stubEnv('AWS_BEDROCK_FORCE_HTTP1', '1');
  try {
    const { port } = server.address() as AddressInfo;
    const model = {
      id: 'local',
      reasoning: true,
      contextWindow: 128_000,
      maxTokens: 16_384,
    };
    const endpoint = {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      models: [model],
    };
    const bedrockModel = 'anthropic.claude-sonnet-4-5-v1:0';
    await writeFile(
      join(dir, 'models.json'),
      JSON.stringify({
        providers: {
          manual: { ...endpoint, api: 'anthropic-messages' },
          responses: { ...endpoint, api: 'openai-responses' },
          bedrock: {
            api: 'bedrock-converse-stream',
            baseUrl: `http://127.0.0.1:${port}`,
            models: [{ ...model, id: bedrockModel }],
          },
        },
      }),
    );
    for (const [providerId, limit] of [
      ['manual', 1500],
      ['responses', 15],
      ['bedrock', 1500],
    ] as const) {
      const pi = createPiModelingRunner({
        cwd: dir,
        config: {
          agentDir: dir,
          providerId,
          modelId: providerId === 'bedrock' ? bedrockModel : 'local',
          apiKey: 'fixture-key',
          thinkingLevel: 'low',
        },
      });
      try {
        const generationFinished = vi.fn();
        const toolAttempt = vi.fn();
        const result = await pi.run({
          taskId: 'provider-floor',
          turnId: providerId,
          instructions: 'Reply briefly.',
          input: { question: 'Hello' },
          signal: new AbortController().signal,
          tools: [],
          beforeGeneration: () => limit,
          generationFinished,
          toolAttempt,
          async call() {
            throw Error('No tools offered');
          },
        });
        expect(result.stopReason).toBe(
          providerId === 'responses' ? 'blocked' : 'provider_error',
        );
        if (providerId !== 'responses')
          expect(generationFinished).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ outputLimit: limit }),
          );
        else expect(generationFinished).not.toHaveBeenCalled();
        expect(toolAttempt).not.toHaveBeenCalled();
      } finally {
        await pi.dispose();
      }
    }
    expect(payloads).toEqual([
      expect.objectContaining({
        max_tokens: 1500,
        thinking: expect.objectContaining({
          type: 'enabled',
          budget_tokens: 1024,
        }),
      }),
      expect.objectContaining({
        inferenceConfig: { maxTokens: 1500 },
        additionalModelRequestFields: expect.objectContaining({
          thinking: expect.objectContaining({
            type: 'enabled',
            budget_tokens: 1024,
          }),
        }),
      }),
    ]);
  } finally {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    const closed = Promise.withResolvers<void>();
    server.close(() => closed.resolve());
    await closed.promise;
    await rm(dir, { recursive: true, force: true });
  }
});

it('exports real Pi generations and tool spans to a local collector without business content even when capture is enabled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'evidence-m4-trace-'));
  const exporter = new InMemorySpanExporter();
  const telemetry = await createHarnessTelemetry(
    { EVIDENCE_OTEL_CAPTURE_CONTENT: '1' },
    new SimpleSpanProcessor({ exporter }),
  );
  const models = await createIsolatedPiModelRuntime(dir, {
    openai: 'local-fixture-key',
  });
  const provider = createFauxCore({});
  const streamModel = vi
    .spyOn(models, 'streamSimple')
    .mockImplementation((model, context, options) =>
      provider.streamSimple(model, normalizeContext(context), options),
    );
  provider.setResponses([
    fauxAssistantMessage(fauxToolCall('read_guide', { path: 'private-query' })),
    fauxAssistantMessage('private-model-answer'),
  ]);
  const pi = createPiModelingRunner({
    cwd: dir,
    config: { agentDir: dir, providerId: 'openai', modelId: 'gpt-4o' },
    modelRuntime: models,
    telemetry,
  });
  try {
    const stream: PiModelingStreamEvent[] = [];
    const turn: PiModelingTurn = {
      taskId: 'fixture-task',
      turnId: 'fixture-turn',
      instructions: 'private-instructions',
      input: { question: 'private-question', materials: ['private-contract'] },
      signal: new AbortController().signal,
      onStream: (event) => stream.push(event),
      tools: [
        {
          name: 'read_guide',
          description: 'Read the selected guide',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
          annotations: { readOnlyHint: true },
        },
      ],
      beforeGeneration: () => 128,
      generationFinished() {
        /* exporter is the observer under test */
      },
      toolAttempt() {
        /* only the genuine tool span is asserted here */
      },
      async settle() {
        return { status: 'invalid_answer', reason: 'citation' };
      },
      async call() {
        return { status: 'ok', value: 'private-original-receipt' };
      },
    };
    const result = await pi.run(turn);
    expect(result).toEqual({
      stopReason: 'end_turn',
      text: 'private-model-answer',
    });
    for (const [model, , options] of streamModel.mock.calls) {
      expect(model.maxTokens).toBe(128);
      expect(options?.maxTokens).toBe(128);
    }
    const toolStarted = stream.find(({ kind }) => kind === 'tool_started');
    if (!toolStarted || !('callId' in toolStarted))
      throw Error('missing tool start');
    expect(stream.slice(0, 4)).toEqual([
      { kind: 'answer_start' },
      { kind: 'tool_started', name: 'read_guide', callId: expect.any(String) },
      {
        kind: 'tool_finished',
        name: 'read_guide',
        callId: toolStarted?.callId,
      },
      { kind: 'answer_start' },
    ]);
    let streamedAnswer = '';
    for (const event of stream.slice(4)) {
      expect(event).toMatchObject({ kind: 'answer_delta', verified: false });
      if (event.kind === 'answer_delta') streamedAnswer += event.text;
    }
    expect(streamedAnswer).toBe('private-model-answer');
    const spans = exporter.getFinishedSpans();
    const [root] = spans.filter(({ name }) => name === TURN_TRACE_NAME);
    expect(root.attributes).toMatchObject({
      'evidence.task.id': 'fixture-task',
      'evidence.turn.id': 'fixture-turn',
      'evidence.stop_reason': 'end_turn',
      'evidence.task.status': 'invalid_answer',
      'evidence.task.pause_reason': 'citation',
    });
    const generations = spans.filter(
      ({ name }) => name === 'generate-model-response',
    );
    expect(generations).toHaveLength(2);
    expect(
      generations.map(
        ({ attributes }) => attributes['evidence.generation.attempt'],
      ),
    ).toEqual([1, 2]);
    for (const generation of generations) {
      expect(generation.parentSpanContext?.spanId).toBe(
        root.spanContext().spanId,
      );
      expect(generation.attributes).toMatchObject({
        'evidence.generation.tools': ['read_guide'],
        'evidence.generation.output_limit': 128,
        'gen_ai.usage.input_tokens': expect.any(Number),
        'gen_ai.usage.output_tokens': expect.any(Number),
      });
    }
    expect(
      generations[0].attributes['evidence.generation.estimate.guide'],
    ).toBe(0);
    expect(
      generations[1].attributes['evidence.generation.estimate.guide'],
    ).toBeGreaterThan(0);
    const tool = spans.find(({ name }) => name === 'execute_tool read_guide');
    expect(tool?.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(tool?.attributes).toMatchObject({
      'evidence.tool.result_kind': 'completed',
    });
    expect(
      spans.map(({ attributes }) => JSON.stringify(attributes)).join(''),
    ).not.toMatch(/private-|local-fixture-key/);
    expect(spans.map(({ name }) => name)).not.toContain('compaction');

    exporter.reset();
    const providerFailure = fauxAssistantMessage('', {
      stopReason: 'error',
      errorMessage: 'private-network-error',
    });
    provider.setResponses([providerFailure]);
    await telemetry.withTurnSpan(
      {
        taskId: turn.taskId,
        turnId: 'host-root',
        sessionId: 'fixture-session',
        modelId: 'gpt-4o',
        modeling: true,
        systemPrompt: turn.instructions,
        userText: 'private-user-text',
      },
      async (traceSpan) =>
        pi.run({
          ...turn,
          turnId: 'host-root',
          traceSpan,
          async settle() {
            return { status: 'failed', reason: 'provider_error' };
          },
        }),
    );
    const hosted = exporter.getFinishedSpans();
    const roots = hosted.filter(({ name }) => name === TURN_TRACE_NAME);
    expect(roots).toHaveLength(1);
    const externalGeneration = hosted.find(
      ({ name }) => name === 'generate-model-response',
    );
    expect(externalGeneration?.parentSpanContext?.spanId).toBe(
      roots[0].spanContext().spanId,
    );
    expect(roots[0].attributes).toMatchObject({
      'evidence.turn.id': 'host-root',
      'evidence.task.status': 'failed',
    });
    expect(
      hosted.map(({ attributes }) => JSON.stringify(attributes)).join(''),
    ).not.toContain('private-');
  } finally {
    await pi.dispose();
    await telemetry.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

async function runFixture(
  config: Omit<PiModelingRunnerOptions['config'], 'agentDir'>,
  run: (
    config: PiModelingRunnerOptions['config'],
    models: NonNullable<PiModelingRunnerOptions['modelRuntime']>,
    turn: PiModelingTurn,
    telemetry: NonNullable<PiModelingRunnerOptions['telemetry']>,
  ) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'evidence-model-capacity-'));
  const telemetry = await createHarnessTelemetry({});
  try {
    const models = await createIsolatedPiModelRuntime(dir, {
      openai: 'sk-test',
      anthropic: 'sk-ant-test',
    });
    await run(
      { ...config, agentDir: dir },
      models,
      {
        taskId: 'capacity-task',
        turnId: 'capacity-turn',
        instructions: 'Use only authorized modeling tools.',
        input: { facts: ['User facts must remain.'] },
        signal: new AbortController().signal,
        tools: [],
        beforeGeneration: vi.fn(
          ({ maxOutput }: PiModelingGeneration) => maxOutput,
        ),
        generationFinished: vi.fn(),
        toolAttempt: vi.fn(),
        async call() {
          throw Error('Unexpected tool call');
        },
      },
      telemetry,
    );
  } finally {
    await telemetry.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
}

const inputTokens = (tokens: number): PiInputEstimate => ({
  instructions: 0,
  tools: 0,
  user: tokens,
  state: 0,
  generation: 0,
  model: 0,
  guide: 0,
});

it.each([
  ['openai', 'gpt-4o', 15, 16, 0, undefined],
  ['openai', 'gpt-4o', 16, 16, 16, undefined],
  ['openai', 'gpt-4o', 120_000, 16, 16_384, undefined],
  ['anthropic', 'claude-haiku-4-5', 1024, 1025, 0, undefined],
  ['anthropic', 'claude-haiku-4-5', 1025, 1025, 1025, 1024],
  ['anthropic', 'claude-haiku-4-5', 3000, 1025, 3000, 1976],
  ['anthropic', 'claude-sonnet-4-6', 900, 1, 900, undefined],
] as const)(
  'fits %s %s output (including reasoning) into %i tokens of context',
  async (providerId, modelId, room, min, limit, thinkingTokens) => {
    await runFixture(
      { providerId, modelId, thinkingLevel: 'medium' },
      async (config, models, turn, telemetry) => {
        const request = models.streamSimple.bind(models);
        const bodies: unknown[] = [];
        vi.spyOn(models, 'streamSimple').mockImplementation(
          (model, context, options) =>
            request(model, context, {
              ...options,
              maxRetries: 0,
              async fetch(input, init) {
                bodies.push(await new Request(input, init).json());
                return Response.json(
                  {
                    error: {
                      type: 'invalid_request_error',
                      message: 'Fixture response',
                    },
                  },
                  { status: 400 },
                );
              },
            }),
        );
        const pi = createPiModelingRunner({
          cwd: config.agentDir,
          config,
          modelRuntime: models,
          telemetry,
          estimateInput: (model) => inputTokens(model.contextWindow - room),
        });
        try {
          const authorize = vi.fn(() => Infinity);
          const result = await pi.run({ ...turn, beforeGeneration: authorize });
          expect(authorize).toHaveBeenCalledWith(
            expect.objectContaining({ minOutput: min, maxOutput: limit }),
          );
          if (!limit) {
            expect(result).toEqual({ stopReason: 'context_overflow' });
            expect(bodies).toEqual([]);
            return;
          }
          expect(bodies).toEqual([
            expect.objectContaining(
              providerId === 'openai'
                ? { max_output_tokens: limit }
                : {
                    max_tokens: limit,
                    thinking: expect.objectContaining(
                      thinkingTokens === undefined
                        ? { type: 'adaptive' }
                        : { type: 'enabled', budget_tokens: thinkingTokens },
                    ),
                  },
            ),
          ]);
          expect(turn.generationFinished).toHaveBeenCalledWith(
            expect.objectContaining({ outputLimit: limit }),
          );
        } finally {
          await pi.dispose();
        }
      },
    );
  },
);

it.each(['preflight', 'provider', 'reused', 'empty'] as const)(
  'keeps protected exchanges intact under %s context pressure',
  async (overflow) => {
    await runFixture(
      { providerId: 'openai', modelId: 'gpt-4o' },
      async (config, models, turn, telemetry) => {
        const provider = createFauxCore({});
        const oldGuideId = overflow === 'empty' ? '' : 'old';
        const draftId = overflow === 'reused' ? oldGuideId : 'preview';
        const canEvict = overflow === 'preflight' || overflow === 'provider';
        const callIds = (context: TranscriptContext) =>
          context.messages.flatMap((message) =>
            message.role === 'toolResult' ? [message.toolCallId] : [],
          );
        const guide = (id: string) =>
          fauxToolCall('read_guide', { path: 'example' }, { id });
        vi.spyOn(models, 'streamSimple').mockImplementation(
          (model, context, options) =>
            provider.streamSimple(model, normalizeContext(context), options),
        );
        const refetch = vi.fn((context: TranscriptContext) => {
          expect(callIds(context)).toEqual([
            'permission',
            'receipt',
            'preview',
            'fresh',
          ]);
          const calls = context.messages.flatMap((message) =>
            message.role === 'assistant'
              ? message.content.flatMap((part) =>
                  part.type === 'toolCall' ? [part.id] : [],
                )
              : [],
          );
          expect(calls).toEqual(callIds(context));
          const user = context.messages.find(({ role }) => role === 'user');
          expect(JSON.stringify(user?.content)).toContain(
            'User facts must remain.',
          );
          // A provider can reuse an evicted call ID in a later response.
          return fauxAssistantMessage(
            guide(overflow === 'provider' ? 'old' : 'refetched'),
          );
        });
        provider.setResponses([
          fauxAssistantMessage(
            fauxToolCall('get_state', {}, { id: 'permission' }),
          ),
          fauxAssistantMessage(
            fauxToolCall('inspect', { view: 'operation' }, { id: 'receipt' }),
          ),
          fauxAssistantMessage(guide(oldGuideId), { stopReason: 'toolUse' }),
          fauxAssistantMessage([
            fauxToolCall('execute', { draft: 'active' }, { id: draftId }),
            fauxToolCall('inspect', { view: 'sources' }, { id: 'fresh' }),
          ]),
          ...(overflow === 'provider'
            ? [
                fauxAssistantMessage([], {
                  stopReason: 'error',
                  errorMessage: 'context_length_exceeded',
                }),
              ]
            : []),
          refetch,
          (context) => {
            expect(callIds(context)).toEqual([
              'permission',
              'receipt',
              'preview',
              'fresh',
              overflow === 'provider' ? 'old' : 'refetched',
            ]);
            return fauxAssistantMessage('Done');
          },
        ]);
        const pi = createPiModelingRunner({
          cwd: config.agentDir,
          config,
          modelRuntime: models,
          telemetry,
          estimateInput: (model, context) =>
            inputTokens(
              overflow !== 'provider' &&
                callIds(context).includes(oldGuideId) &&
                callIds(context).includes('fresh')
                ? model.contextWindow - 15
                : 150,
            ),
        });
        const visibleReads = new Set<string>();
        const forgetReadResults = vi.fn((ids: readonly string[]) =>
          ids.forEach((id) => visibleReads.delete(id)),
        );
        const call = vi.fn(async (name: string, args: unknown, id: string) => {
          if (name === 'read_guide') {
            if (visibleReads.size) return { status: 'duplicate_read' };
            visibleReads.add(id);
            return {
              status: 'ok',
              data: { path: 'example', text: 'Original guide data' },
            };
          }
          if (name === 'inspect') return { status: 'ok', data: args };
          if (name === 'execute')
            return { status: 'previewed', draft: 'active revision' };
          return { status: 'ok', data: { permission: 'write approved' } };
        });
        try {
          expect(
            await pi.run({
              ...turn,
              tools: ['get_state', 'inspect', 'read_guide', 'execute'].map(
                (name) => ({
                  name,
                  description: `Fixture ${name}`,
                  inputSchema: { type: 'object', additionalProperties: true },
                  annotations: { readOnlyHint: name !== 'execute' },
                }),
              ),
              call,
              forgetReadResults,
            }),
          ).toEqual(
            canEvict
              ? { stopReason: 'end_turn', text: 'Done' }
              : { stopReason: 'context_overflow' },
          );
          if (canEvict) {
            expect(forgetReadResults.mock.calls).toEqual([[['old']]]);
            expect(visibleReads).toEqual(
              new Set([overflow === 'provider' ? 'old' : 'refetched']),
            );
            expect(refetch).toHaveBeenCalledOnce();
          } else {
            expect(forgetReadResults).not.toHaveBeenCalled();
            expect(refetch).not.toHaveBeenCalled();
          }
          expect(
            call.mock.calls.filter(([name]) => name === 'execute'),
          ).toHaveLength(1);
          if (overflow === 'provider') {
            expect(turn.generationFinished).toHaveBeenCalledWith(
              expect.objectContaining({ status: 'context_overflow' }),
            );
          }
        } finally {
          await pi.dispose();
        }
      },
    );
  },
);

it.each([
  ['context_length_exceeded', 'context_overflow'],
  ['429: rate limit triggered by too many tokens', 'provider_error'],
] as const)(
  'reports %s without retrying an unchanged request',
  async (errorMessage, stopReason) => {
    await runFixture(
      { providerId: 'openai', modelId: 'gpt-4o' },
      async (config, models, turn, telemetry) => {
        const provider = createFauxCore({});
        provider.setResponses([
          fauxAssistantMessage([], { stopReason: 'error', errorMessage }),
        ]);
        vi.spyOn(models, 'streamSimple').mockImplementation(
          (model, context, options) =>
            provider.streamSimple(model, normalizeContext(context), options),
        );
        const pi = createPiModelingRunner({
          cwd: config.agentDir,
          config,
          modelRuntime: models,
          telemetry,
        });
        try {
          expect(await pi.run(turn)).toMatchObject({ stopReason });
          expect(provider.state.callCount).toBe(1);
        } finally {
          await pi.dispose();
        }
      },
    );
  },
);

it('blocks tool use when cache-inclusive provider input exceeds the context window', async () => {
  await runFixture(
    { providerId: 'openai', modelId: 'gpt-4o' },
    async (config, models, turn, telemetry) => {
      const stream = vi
        .spyOn(models, 'streamSimple')
        .mockImplementation((model) => {
          const events = createAssistantMessageEventStream();
          const message = fauxAssistantMessage(fauxToolCall('execute', {}), {
            stopReason: 'toolUse',
          });
          message.usage = {
            ...message.usage,
            input: model.contextWindow / 2,
            cacheRead: model.contextWindow / 4,
            cacheWrite: model.contextWindow / 4 + 1,
            output: 100,
            totalTokens: model.contextWindow + 101,
          };
          events.push({ type: 'done', reason: 'toolUse', message });
          return events;
        });
      const pi = createPiModelingRunner({
        cwd: config.agentDir,
        config,
        modelRuntime: models,
        telemetry,
      });
      const call = vi.fn(async () => ({ status: 'committed' }));
      const toolRejected = vi.fn();
      try {
        expect(
          await pi.run({
            ...turn,
            call,
            toolRejected,
            tools: [
              {
                name: 'execute',
                description: 'Apply an authorized change',
                inputSchema: { type: 'object' },
                annotations: { readOnlyHint: false },
              },
            ],
          }),
        ).toEqual({ stopReason: 'context_overflow' });
        expect(stream).toHaveBeenCalledOnce();
        expect(call).not.toHaveBeenCalled();
        expect(toolRejected).not.toHaveBeenCalled();
        expect(turn.generationFinished).toHaveBeenCalledWith(
          expect.objectContaining({ status: 'context_overflow' }),
        );
      } finally {
        await pi.dispose();
      }
    },
  );
});

it('ignores malformed provider usage for the next context estimate and usage telemetry', async () => {
  await runFixture(
    { providerId: 'openai', modelId: 'gpt-4o' },
    async (config, models, turn, telemetry) => {
      const provider = createFauxCore({});
      provider.setResponses([fauxAssistantMessage('Done')]);
      const stream = vi
        .spyOn(models, 'streamSimple')
        .mockImplementationOnce((model) => {
          const events = createAssistantMessageEventStream();
          const message = fauxAssistantMessage(
            fauxToolCall('read_guide', { path: 'index' }),
            {
              stopReason: 'toolUse',
            },
          );
          // A provider can pass through an incorrectly typed number. The large
          // total accompanying it would otherwise also block the second request.
          message.usage = {
            ...message.usage,
            output: '100' as unknown as AssistantMessage['usage']['output'],
            totalTokens: model.contextWindow * 2,
          };
          events.push({ type: 'done', reason: 'toolUse', message });
          return events;
        })
        .mockImplementation((model, context, options) =>
          provider.streamSimple(model, normalizeContext(context), options),
        );
      const pi = createPiModelingRunner({
        cwd: config.agentDir,
        config,
        modelRuntime: models,
        telemetry,
      });
      try {
        expect(
          await pi.run({
            ...turn,
            tools: [
              {
                name: 'read_guide',
                description: 'Read an authorized guide',
                inputSchema: { type: 'object', additionalProperties: true },
                annotations: { readOnlyHint: true },
              },
            ],
            async call() {
              return { status: 'ok', data: { path: 'index' } };
            },
          }),
        ).toEqual({ stopReason: 'end_turn', text: 'Done' });
        expect(stream).toHaveBeenCalledTimes(2);
        expect(turn.generationFinished).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({ usage: undefined, status: 'toolUse' }),
        );
        expect(turn.generationFinished).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            usage: expect.objectContaining({ output: expect.any(Number) }),
          }),
        );
      } finally {
        await pi.dispose();
      }
    },
  );
});

it.each(['schema', 'json'] as const)(
  'reports Pi pre-validation rejecting %s tool arguments before continuation',
  async (kind) => {
    await runFixture(
      { providerId: 'openai', modelId: 'gpt-4o' },
      async (config, models, turn, telemetry) => {
        const provider = createFauxCore({});
        const malformed = fauxToolCall(
          'read_guide',
          { cursor: 'not-allowed' },
          { id: 'bad-guide' },
        );
        if (kind === 'json') malformed.argumentsError = 'Malformed JSON';
        provider.setResponses([
          fauxAssistantMessage(malformed, { stopReason: 'toolUse' }),
        ]);
        vi.spyOn(models, 'streamSimple').mockImplementation(
          (model, context, options) =>
            provider.streamSimple(model, normalizeContext(context), options),
        );
        const pi = createPiModelingRunner({
          cwd: config.agentDir,
          config,
          modelRuntime: models,
          telemetry,
        });
        const call = vi.fn(async () => ({ status: 'ok' }));
        const toolRejected = vi.fn();
        try {
          expect(
            await pi.run({
              ...turn,
              call,
              toolRejected,
              beforeGeneration: ({ maxOutput }) =>
                toolRejected.mock.calls.length ? 0 : maxOutput,
              tools: [
                {
                  name: 'read_guide',
                  description: 'Read an authorized guide',
                  inputSchema: {
                    type: 'object',
                    properties: { path: { type: 'string' } },
                    additionalProperties: false,
                  },
                  annotations: { readOnlyHint: true },
                },
              ],
            }),
          ).toEqual({ stopReason: 'blocked' });
          expect(turn.toolAttempt).toHaveBeenCalledWith(
            'read_guide',
            'bad-guide',
          );
          expect(toolRejected.mock.calls).toEqual([
            ['read_guide', { cursor: 'not-allowed' }, 'bad-guide'],
          ]);
          expect(call).not.toHaveBeenCalled();
          expect(provider.state.callCount).toBe(1);
        } finally {
          await pi.dispose();
        }
      },
    );
  },
);

it('removes active tools when the next generation may only explain a pending approval', async () => {
  await runFixture(
    { providerId: 'openai', modelId: 'gpt-4o' },
    async (config, models, turn, telemetry) => {
      const provider = createFauxCore({});
      provider.setResponses([
        fauxAssistantMessage(fauxToolCall('execute', {})),
        (context) => {
          expect(getCurrentTools(context.messages)).toEqual([]);
          return fauxAssistantMessage('Approval is pending.');
        },
      ]);
      vi.spyOn(models, 'streamSimple').mockImplementation(
        (model, context, options) =>
          provider.streamSimple(model, normalizeContext(context), options),
      );
      const pi = createPiModelingRunner({
        cwd: config.agentDir,
        config,
        modelRuntime: models,
        telemetry,
      });
      try {
        expect(
          await pi.run({
            ...turn,
            tools: [
              {
                name: 'execute',
                description: 'Request approval for a modeling change',
                inputSchema: { type: 'object' },
                annotations: { readOnlyHint: false },
              },
            ],
            async call() {
              return { status: 'needs_approval' };
            },
          }),
        ).toEqual({ stopReason: 'end_turn', text: 'Approval is pending.' });
      } finally {
        await pi.dispose();
      }
    },
  );
});

it('stops on truncated output without executing partial tools or silently regenerating', async () => {
  await runFixture(
    { providerId: 'openai', modelId: 'gpt-4o' },
    async (config, models, turn, telemetry) => {
      const provider = createFauxCore({});
      provider.setResponses([
        fauxAssistantMessage(fauxToolCall('execute', {}), {
          stopReason: 'length',
        }),
        fauxAssistantMessage('A hidden regeneration must not run.'),
      ]);
      vi.spyOn(models, 'streamSimple').mockImplementation(
        (model, context, options) =>
          provider.streamSimple(model, normalizeContext(context), options),
      );
      const pi = createPiModelingRunner({
        cwd: config.agentDir,
        config,
        modelRuntime: models,
        telemetry,
      });
      const call = vi.fn(async () => ({ status: 'committed' }));
      try {
        expect(
          await pi.run({
            ...turn,
            call,
            tools: [
              {
                name: 'execute',
                description: 'Apply an authorized change',
                inputSchema: { type: 'object' },
                annotations: { readOnlyHint: false },
              },
            ],
          }),
        ).toEqual({ stopReason: 'max_tokens' });
        expect(call).not.toHaveBeenCalled();
        expect(provider.state.callCount).toBe(1);
      } finally {
        await pi.dispose();
      }
    },
  );
});
