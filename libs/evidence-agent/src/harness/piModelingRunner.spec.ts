import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  vi.spyOn(models, 'streamSimple').mockImplementation(
    (model, context, options) =>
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
