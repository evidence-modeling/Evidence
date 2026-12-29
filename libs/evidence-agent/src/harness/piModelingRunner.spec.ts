import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
  normalizeContext,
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
        thinking: { type: 'disabled' },
      }),
      expect.objectContaining({ inferenceConfig: { maxTokens: 1500 } }),
    ]);
    expect(payloads[1]).not.toHaveProperty(
      'additionalModelRequestFields.thinking',
    );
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
    fauxAssistantMessage(fauxToolCall('inspect', { query: 'private-query' })),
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
          name: 'inspect',
          description: 'Read the selected item',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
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
      { kind: 'tool_started', name: 'inspect', callId: expect.any(String) },
      { kind: 'tool_finished', name: 'inspect', callId: toolStarted?.callId },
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
        'evidence.generation.tools': ['inspect'],
        'evidence.generation.output_limit': 128,
        'gen_ai.usage.input_tokens': expect.any(Number),
        'gen_ai.usage.output_tokens': expect.any(Number),
      });
    }
    const tool = spans.find(({ name }) => name === 'execute_tool inspect');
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
        modelingProtocol: 2,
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
