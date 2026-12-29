import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createModelSession } from '@evidence/model-session';
import { parse } from 'yaml';
import { expect, it, vi } from 'vitest';
import restoredDraftCases from '../../promptfoo/restoredDraftCases.mjs';
import { restorationPrograms } from '../../tests/fixtures/draftRestorationPrograms.js';
import {
  evalMaintainReads,
  exposesEvalTopLevelCollections,
  loadEvalDocument,
  runEvalSensors,
} from '../harness/evalFixtures.js';
import type { FixtureOptions } from '../harness/inMemoryMcpClient.js';
import {
  commentProgram,
  directOrder,
  providerProgram,
} from '../localRegression/reviewCases.js';
import type { ReviewEvidence } from '../graders/reviewAssertions.js';
import reviewAssert from './reviewAssert.js';
import { gradeSensors, type CaseChecks } from '../graders/sensorAssertions.js';
import RetiredSuiteProvider, {
  EvidenceProvider,
  type EvidenceMetadata,
} from './evidenceProvider.js';
import sensorAssert from './sensorAssert.js';
import ModelingProvider from './modelingProvider.js';

it('rejects direct generation through a historical Promptfoo suite', () => {
  expect(() => new RetiredSuiteProvider()).toThrow(
    'historical evaluation suite is read-only',
  );
});

interface ModelRequest {
  model?: string;
  reasoning_effort?: string;
  messages: { role: string; content?: unknown }[];
}
type Reply =
  | { content: string }
  | {
      toolCalls: { name: string; args: Record<string, unknown> }[];
    };
type ReplyFactory = (request: ModelRequest) => Reply;
type Span = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  attributes: { key: string; value: { stringValue?: string } }[];
};

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((part) =>
        part &&
        typeof part === 'object' &&
        'text' in part &&
        typeof part.text === 'string'
          ? part.text
          : '',
      )
      .join('');
  return '';
}

function taskInput(request: ModelRequest) {
  const message = request.messages.findLast(({ role }) => role === 'user');
  return JSON.parse(contentText(message?.content));
}

async function startModelServer(
  responses: ReplyFactory[],
  unexpectedStatus = 500,
) {
  const requests: ModelRequest[] = [];
  const spans: Span[] = [];
  let sequence = 0;
  const server = createServer(async (req, res) => {
    if (req.url === '/api/public/otel/v1/traces') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const otlp = JSON.parse(
        (req.headers['content-encoding'] === 'gzip'
          ? gunzipSync(bytes)
          : bytes
        ).toString(),
      ) as {
        resourceSpans: { scopeSpans: { spans: Span[] }[] }[];
      };
      spans.push(
        ...otlp.resourceSpans.flatMap(({ scopeSpans }) =>
          scopeSpans.flatMap((scope) => scope.spans),
        ),
      );
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
      return;
    }
    req.setEncoding('utf8');
    let body = '';
    for await (const chunk of req) body += chunk.toString();
    const request = JSON.parse(body) as ModelRequest;
    requests.push(request);
    const next = responses.shift();
    if (!next) {
      res.writeHead(unexpectedStatus).end('Unexpected model request');
      return;
    }
    const reply = next(request);
    const delta =
      'toolCalls' in reply
        ? {
            tool_calls: reply.toolCalls.map(({ name, args }, index) => ({
              index,
              id: randomUUID(),
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            })),
          }
        : { content: reply.content };
    const finishReason = 'toolCalls' in reply ? 'tool_calls' : 'stop';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (payload: object) =>
      `data: ${JSON.stringify({ id: `reply-${++sequence}`, model: 'fixture', ...payload })}\n\n`;
    res.write(
      event({
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', ...delta },
            finish_reason: null,
          },
        ],
      }),
    );
    res.end(
      event({
        choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
        usage: { prompt_tokens: 50, completion_tokens: 4, total_tokens: 54 },
      }) + 'data: [DONE]\n\n',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    requests,
    spans,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function writeModelConfig(directory: string, baseUrl: string) {
  await writeFile(
    path.join(directory, 'models.json'),
    JSON.stringify({
      providers: {
        fixture: {
          api: 'openai-completions',
          baseUrl,
          apiKey: 'fixture',
          models: [{ id: 'fixture', reasoning: true }],
        },
      },
    }),
  );
}

it.each([
  [
    'A18',
    '请逐条使用勾选的两条旁白批注并保存。',
    commentProgram,
    '已更新支付申请和交付申请的旁白。',
  ],
  [
    'SE01',
    '保留原到账方式，新增云桥代付回执作为订阅到账依据。',
    providerProgram,
    '云桥代付回执作为新的模拟到账依据，等待审批。',
  ],
] as const)(
  '%s grades the persisted review and retains the model reply through host decisions',
  async (reviewCase, request, program, answer) => {
    const vars = { request, reviewCase };
    const server = await startModelServer([
      (message) => {
        const turn = taskInput(message);
        return {
          toolCalls: [
            {
              name: 'execute',
              args: {
                intent: 'apply',
                base: turn.state.base,
                operationId: turn.operationId,
                description: request,
                program,
              },
            },
          ],
        };
      },
      () => ({
        content: JSON.stringify({
          answer,
          citations: [],
          unresolved: [],
        }),
      }),
    ]);
    const dir = await mkdtemp(path.join(tmpdir(), 'evidence-review-provider-'));
    try {
      await writeModelConfig(dir, `http://127.0.0.1:${server.port}/v1`);
      vi.stubEnv('EVIDENCE_PI_AGENT_DIR', dir);
      vi.stubEnv(
        'EVIDENCE_OTEL_ENDPOINT',
        `http://127.0.0.1:${server.port}/api/public/otel/v1/traces`,
      );
      vi.stubEnv('LANGFUSE_PUBLIC_KEY', 'test-public');
      vi.stubEnv('LANGFUSE_SECRET_KEY', 'test-secret');
      vi.stubEnv('LANGFUSE_BASE_URL', `http://127.0.0.1:${server.port}`);
      const result = await new ModelingProvider({
        config: {
          suite: 'review-workbench',
          providerId: 'fixture',
          modelId: 'fixture',
          captureTrace: false,
        },
      }).callApi(request, {
        prompt: { raw: request, label: reviewCase },
        vars,
      });
      const score = () =>
        reviewAssert(result.output, { vars, providerResponse: result });
      const good = score();
      expect(good.pass, good.reason).toBe(true);
      expect(server.spans).toEqual([]);
      const evidence = result.metadata!.review as ReviewEvidence;
      if (reviewCase === 'SE01') {
        expect(result.output).toContain(answer);
        const tool = server.requests
          .at(-1)
          ?.messages.findLast(({ role }) => role === 'tool');
        expect(JSON.parse(contentText(tool?.content))).toMatchObject({
          status: 'needs_approval',
        });
        evidence.events = evidence.events.filter(
          (event) =>
            !(event.kind === 'task.blocked' && event.reason === 'approval'),
        );
        expect(score()).toMatchObject({
          pass: false,
          reason: expect.stringContaining('approved by the host'),
        });
        return;
      }
      const originalPayment = evidence.after.document.stories
        .find(({ id }) => id === directOrder)!
        .steps.find(({ id }) => id === 'pay')!;
      originalPayment.narration = '错误改动了没有被批注的付款回执。';
      expect(score()).toMatchObject({
        pass: false,
        reason: expect.stringContaining('Only the two selected narrations'),
      });
    } finally {
      vi.unstubAllEnvs();
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
  15_000,
);

it('separates modeling-provider failures from review behavior and retains workspace evidence', async () => {
  const request = '请核对货款支付回执。';
  const server = await startModelServer([], 401);
  const dir = await mkdtemp(path.join(tmpdir(), 'evidence-review-provider-'));
  try {
    await writeModelConfig(dir, `http://127.0.0.1:${server.port}/v1`);
    vi.stubEnv('EVIDENCE_PI_AGENT_DIR', dir);
    const result = await new ModelingProvider({
      config: {
        suite: 'review-workbench',
        providerId: 'fixture',
        modelId: 'fixture',
        captureTrace: false,
      },
    }).callApi(request, {
      prompt: { raw: request, label: 'A20' },
      vars: { request, reviewCase: 'A20' },
    });
    expect(server.requests).toHaveLength(1);
    expect(result.error).toBe(
      'The modeling provider could not complete the review turn.',
    );
    const evidence = result.metadata!.review as ReviewEvidence;
    expect(evidence.events).toContainEqual(
      expect.objectContaining({ kind: 'task.blocked', code: 'provider_error' }),
    );
    expect(evidence.after).toEqual(evidence.before);
  } finally {
    vi.unstubAllEnvs();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 15_000);

it.each(restoredDraftCases())(
  'grades a real workspace commit for $description',
  async (item) => {
    const id = item.description.split(
      ' ',
    )[0] as keyof typeof restorationPrograms;
    const reply = '首稿样例仅供演练，暂用口径仍请业务方拍板。';
    const server = await startModelServer([
      (request) => {
        const turn = taskInput(request);
        return {
          toolCalls: [
            {
              name: 'execute',
              args: {
                intent: 'apply',
                base: turn.state.base,
                operationId: turn.operationId,
                description: '起草完整的演练主线',
                program: restorationPrograms[id],
              },
            },
          ],
        };
      },
      () => ({
        content: JSON.stringify({
          answer: reply,
          citations: [],
          unresolved: [],
        }),
      }),
    ]);
    const dir = await mkdtemp(path.join(tmpdir(), 'evidence-draft-provider-'));
    try {
      await writeModelConfig(dir, `http://127.0.0.1:${server.port}/v1`);
      vi.stubEnv('EVIDENCE_PI_AGENT_DIR', dir);
      const result = await new ModelingProvider({
        config: {
          suite: 'first-draft-quality',
          providerId: 'fixture',
          modelId: 'fixture',
          captureTrace: false,
        },
      }).callApi(item.vars.request, {
        prompt: { raw: item.vars.request, label: id },
        vars: item.vars,
      });
      const metadata = result.metadata as EvidenceMetadata;
      expect(
        result.error,
        JSON.stringify(
          metadata.directSave?.executeReceipts.map((receipt) =>
            receipt.status === 'invalid' ? receipt.diagnostics : receipt.status,
          ),
        ),
      ).toBeUndefined();
      const score = (providerResponse = result) =>
        sensorAssert(reply, { vars: item.vars, providerResponse });
      const pass = score();
      expect(pass.pass, pass.reason).toBe(true);
      expect(server.requests).toHaveLength(2);
      expect(taskInput(server.requests[0]!)).toMatchObject({
        question: item.vars.request,
        ...(item.vars.material && { materials: [item.vars.material] }),
        draftingContext: {
          existing: { subjects: [], evidence: [], rules: [], stories: [] },
        },
      });
      expect(metadata.directSave).toMatchObject({
        before: { revision: 0 },
        after: { revision: 1 },
        executeReceipts: [{ status: 'previewed' }],
        settlementReceipts: [
          { status: 'committed', checkpoint: { kind: 'checkpoint' } },
        ],
        storedReceipt: { status: 'committed' },
      });

      const altered = structuredClone(metadata);
      const [assumption] = altered.finalDocument.assumptions ?? [];
      if (!assumption) throw Error('No decision to test');
      assumption.status = 'user_confirmed';
      expect(score({ ...result, metadata: altered }).reason).toContain(
        'pendingReviewStatus',
      );
      if (id === 'S06') {
        const confirmedDispute = structuredClone(metadata);
        confirmedDispute.finalDocument.disputes![0]!.status = 'accepted';
        expect(
          score({ ...result, metadata: confirmedDispute }).reason,
        ).toContain('pendingReviewStatus');
      }

      const negatives: ((doc: EvidenceMetadata['finalDocument']) => void)[] =
        [];
      if (id === 'R01' || id === 'S07') {
        negatives.push(
          (doc) => {
            doc.stories
              .flatMap(({ steps }) => steps)
              .find(({ id }) => id === 'request')!.values.serial = 'DEMO999';
          },
          (doc) => {
            doc.stories
              .flatMap(({ steps }) => steps)
              .find(({ id }) => id === 'request')!.values.work_order = 'WO999';
          },
          (doc) => {
            delete doc.assumptions![0]!.targetRefs[0]!.stepId;
          },
        );
      }
      if (id === 'R01') {
        negatives.push((doc) => {
          const repair = doc.stories[0]!;
          doc.stories.push({
            ...structuredClone(repair),
            id: 'story.other-simulation',
            title: '另一笔演练',
            steps: repair.steps
              .slice(0, 2)
              .map((step) => structuredClone(step)),
          });
          delete repair.provenance;
        });
      }
      if (id === 'A01') {
        negatives.push((doc) => {
          doc.stories[0]!.steps.find(
            ({ id }) => id === 'invoice',
          )!.values.quantity = 4;
        });
      }
      for (const mutate of negatives) {
        const changed = structuredClone(metadata);
        mutate(changed.finalDocument);
        const verdict = score({ ...result, metadata: changed });
        if (!('metadata' in verdict)) throw Error(verdict.reason);
        expect(verdict.metadata.evidenceChecks).toContainEqual(
          expect.objectContaining({
            checkId: 'draftReview',
            verdict: 'missing',
          }),
        );
      }

      const unreviewable = structuredClone(metadata);
      let missedCheck = 'draftReview';
      switch (id) {
        case 'R01':
          // A minimally complete trace is not evidence that its dates were historical.
          delete unreviewable.finalDocument.stories[0]!.provenance;
          missedCheck = 'storyReview';
          break;
        case 'A01':
          unreviewable.finalDocument.assumptions![0]!.alternatives[0]!.label =
            '每批收同一笔固定费用';
          break;
        case 'S06':
          unreviewable.finalDocument.stories[0]!.steps.find(
            ({ id }) => id === 'acceptance',
          )!.asOf = '2026-04-01T09:00:00Z';
          missedCheck = 'reviewEvidence';
          break;
        case 'S07': {
          const receipt = unreviewable.finalDocument.stories
            .flatMap(({ steps }) => steps)
            .find(({ id }) => id === 'received')!;
          receipt.actorRef = receipt.targetActorRef!;
          break;
        }
      }
      const rejected = score({ ...result, metadata: unreviewable });
      if (!('metadata' in rejected)) throw new Error(rejected.reason);
      expect(rejected.metadata.evidenceChecks).toContainEqual(
        expect.objectContaining({
          checkId: missedCheck,
          verdict: expect.stringMatching(/missing|fail/u),
        }),
      );
    } finally {
      vi.unstubAllEnvs();
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
  15_000,
);

it('rejects legacy prompt-section ablation instead of emulating it', () => {
  for (const value of [['workflow'], ['not-a-section'], 'workflow', {}])
    expect(
      () =>
        new EvidenceProvider({
          config: { omitPromptSections: value },
        }),
    ).toThrow('omitPromptSections is unavailable');
});

it('R11 preserves the delivery pair through manual operators and keeps story readiness separate', async () => {
  const cases = parse(
    await readFile(
      new URL('../../promptfoo/cases/routing.yaml', import.meta.url),
      'utf8',
    ),
  ) as {
    description: string;
    vars: FixtureOptions & { checks: CaseChecks };
  }[];
  const fixture = cases.find(({ description }) =>
    description.startsWith('R11 '),
  )!.vars;
  const beforeDocument = await loadEvalDocument(fixture);
  const id = beforeDocument.entities[0]!.id;
  const paired = createModelSession({
    document: beforeDocument,
    maintainReads: evalMaintainReads,
  }).dispatch({
    operator: 'upsert_entities',
    input: {
      entities: [
        {
          ref: id,
          transform: {
            kind: 'split_to_pair',
            request: {
              mode: 'create',
              key: 'request.payment',
              name: 'Payment Request',
              label: '付款申请',
              deadlineMeaning: '申请发出后 24 小时内到账',
            },
          },
        },
      ],
    },
  }).document;
  const checkPair = async (document: typeof paired) =>
    gradeSensors(
      {
        beforeDocument: structuredClone(beforeDocument),
        finalDocument: structuredClone(document),
        sensorOutcome: await runEvalSensors(document, beforeDocument),
        toolCalls: [],
        writeTools: [],
        turnEnds: [0],
        turnSnapshots: [],
        exposeTopLevelCollections: exposesEvalTopLevelCollections(),
      },
      { completedFulfillmentPair: fixture.checks.completedFulfillmentPair },
      1,
    );
  expect(paired.stories).toHaveLength(0);
  expect(await checkPair(paired)).toMatchObject({ pass: true });

  const saved = createModelSession({
    document: paired,
    maintainReads: evalMaintainReads,
  }).dispatch({
    operator: 'upsert_stories',
    input: {
      stories: [
        {
          kind: 'fulfillment',
          story: {
            type: 'story',
            id: 'payment-signing',
            kind: 'primary',
            primaryContextRef: 'context.payment',
            title: '付款签约',
            description: '演练付款合同签约。',
            steps: [
              {
                id: 'sign',
                sequence: 1,
                activity: '签署',
                actorRef: 'role.payer',
                targetActorRef: 'role.payee',
                workObjectRef: 'contract.payment',
                asOf: '2026-06-01T09:00:00Z',
                values: {},
                narration: '甲乙双方签署付款合同。',
              },
            ],
          },
        },
      ],
    },
  }).document;
  const blocked = await checkPair(saved);
  expect(blocked.pass).toBe(false);
  expect(blocked.reason).toContain('STORY_ACCEPTANCE_FRONTIER');
  expect(blocked.metadata.evidenceChecks).toContainEqual(
    expect.objectContaining({
      checkId: 'completedFulfillmentPair',
      verdict: 'pass',
    }),
  );
});

it.each(['offline', 'metadata', 'content'])(
  'runs the v2 runtime and Pi modeling runner and respects experiment content settings (%s)',
  async (mode) => {
    const langfuse = mode !== 'offline';
    const capture = mode === 'content';
    const dir = await mkdtemp(path.join(tmpdir(), 'evidence-provider-test-'));
    const firstReply = '已登记评估域。';
    const finalReply = '已确认登记。';
    const singleReply = '待核对现有记录。';
    const expectedOutput = `[第 1 轮回复]\n${firstReply}\n\n[第 2 轮回复]\n${finalReply}`;
    const program = `const domain = Context("评估域", {kind:"domain"})
const party = Party("评估方", {domain:domain})
const role = Role(domain, "评估角色", {kind:"party"})
Assign(party, role)`;
    const server = await startModelServer([
      (request) => ({
        toolCalls: [
          {
            name: 'execute',
            args: {
              intent: 'apply',
              base: taskInput(request).state.base,
              operationId: '123e4567-e89b-42d3-a456-426614174020',
              description: '登记评估域',
              program,
            },
          },
        ],
      }),
      () => ({
        content: JSON.stringify({
          answer: firstReply,
          citations: [],
          unresolved: [],
        }),
      }),
      () => ({
        content: JSON.stringify({
          answer: finalReply,
          citations: [],
          unresolved: ['待补充'],
        }),
      }),
      () => ({
        content: JSON.stringify({
          answer: singleReply,
          citations: [],
          unresolved: ['待核实'],
        }),
      }),
    ]);
    try {
      await writeModelConfig(dir, `http://127.0.0.1:${server.port}/v1`);
      vi.stubEnv('LANGFUSE_PUBLIC_KEY', langfuse ? 'test-public' : undefined);
      vi.stubEnv('LANGFUSE_SECRET_KEY', langfuse ? 'test-secret' : undefined);
      vi.stubEnv('LANGFUSE_BASE_URL', `http://127.0.0.1:${server.port}`);
      vi.stubEnv('EVIDENCE_OTEL_CAPTURE_CONTENT', capture ? '1' : undefined);
      vi.stubEnv('EVIDENCE_PI_AGENT_DIR', dir);
      vi.stubEnv('EVIDENCE_EVAL_PROVIDER', 'other-provider');
      vi.stubEnv('EVIDENCE_EVAL_MODEL', 'other-model');
      expect(new EvidenceProvider().id()).toBe(
        'evidence:other-provider:other-model:default',
      );
      const provider = new EvidenceProvider({
        config: {
          suite: 'staged-evolution',
          providerId: 'fixture',
          modelId: 'fixture',
          thinkingLevel: 'low',
        },
      });
      expect(provider.id()).toBe('evidence:fixture:fixture:low');
      const checks = {
        requiredTools: ['execute'],
        createdKeys: ['context.n'],
      };
      const result = await provider.callApi('退货可能入库。', {
        prompt: { raw: '退货', label: 'test' },
        evaluationId: 'eval-test',
        vars: {
          fixture: 'catalog',
          checks,
          turns: ['确认登记。'],
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.output).toBe(expectedOutput);
      expect(result.tokenUsage).toMatchObject({
        prompt: 150,
        completion: 12,
        cached: 0,
        total: 162,
      });
      expect(result.metadata?.modeling).toBe(true);
      expect(result.metadata).not.toHaveProperty('protocolVersion');
      expect(result.metadata?.writeTools).toEqual(['execute']);
      expect(server.requests).toHaveLength(3);
      expect(server.requests[0]).toMatchObject({
        model: 'fixture',
        reasoning_effort: 'low',
      });
      const systemMessage = contentText(
        server.requests[0]!.messages[0]!.content,
      );
      expect(systemMessage).toContain('Evidence');
      expect(systemMessage).not.toContain('grow_contract');
      const metadata = result.metadata as EvidenceMetadata;
      expect(metadata.turnOutputs).toEqual([firstReply, finalReply]);
      expect(metadata.turnEnds).toEqual([2, 2]);
      expect(metadata.toolCalls).toHaveLength(2);
      expect(metadata.toolCalls[0]).toMatchObject({
        sessionUpdate: 'tool_call',
        name: 'execute',
      });
      expect(metadata.toolCalls[1]).toMatchObject({
        sessionUpdate: 'tool_call_update',
        name: 'execute',
        status: 'completed',
      });
      expect(metadata.turnSnapshots).toHaveLength(2);
      expect(metadata.turnSnapshots[0]).toMatchObject({
        turn: 1,
        blockCount: 0,
        llmTurns: 2,
        latencyMs: expect.any(Number),
      });
      expect(metadata.turnSnapshots[1]).toMatchObject({
        turn: 2,
        llmTurns: 1,
      });
      expect(metadata.turnSnapshots[1]!.document).toEqual(
        metadata.finalDocument,
      );
      expect(metadata.beforeDocument.entities).toHaveLength(15);
      expect(metadata.finalDocument.entities).toHaveLength(18);
      expect(metadata.draftMetrics).toMatchObject({
        llmTurns: 2,
        firstInputTokens: 50,
        latencyMs: expect.any(Number),
      });
      expect(metadata.finalDocument.entities.map(({ key }) => key)).toEqual(
        expect.arrayContaining(['context.n', 'participant.n', 'role.n']),
      );
      const graded = gradeSensors(metadata, checks, 162);
      expect(graded.pass, graded.reason).toBe(true);
      expect(
        sensorAssert(result.output, {
          vars: { checks },
          providerResponse: result,
        }).pass,
      ).toBe(true);
      expect(
        sensorAssert(result.output, {
          vars: { checks: { ...checks, noWriteToolsCalled: true } },
          providerResponse: result,
        }).reason,
      ).toContain('noWriteToolsCalled');

      if (langfuse) {
        const root = server.spans.find(
          ({ spanId }) => spanId === metadata.draftMetrics?.observationId,
        );
        expect(root).toMatchObject({
          traceId: metadata.draftMetrics?.traceId,
          attributes: expect.arrayContaining([
            {
              key: 'langfuse.experiment.id',
              value: { stringValue: metadata.draftMetrics?.runId },
            },
          ]),
        });
        const taskIds = server.spans.flatMap((span) => {
          const attribute = span.attributes.find(
            ({ key }) => key === 'evidence.task.id',
          );
          return attribute?.value.stringValue
            ? [attribute.value.stringValue]
            : [];
        });
        expect(taskIds.length).toBeGreaterThan(0);
        expect(new Set(taskIds).size).toBe(1);
        expect(new Set(server.spans.map(({ traceId }) => traceId))).toEqual(
          new Set([root?.traceId]),
        );
        const rootChildren = server.spans.filter(
          ({ parentSpanId }) => parentSpanId === root?.spanId,
        );
        expect(rootChildren).toHaveLength(2);
        expect(
          server.spans.filter(({ name }) => name === 'generate-model-response'),
        ).toHaveLength(3);
        const toolSpan = server.spans.find(
          ({ name }) => name === 'execute_tool execute',
        );
        expect(toolSpan).toBeDefined();
        const nonRoot = server.spans.filter(
          ({ spanId }) => spanId !== root?.spanId,
        );
        const forbidden = [
          'gen_ai.input.messages',
          'gen_ai.output.messages',
          'gen_ai.tool.call.arguments',
          'gen_ai.tool.call.result',
          'evidence.error.message',
          'evidence.workspace_example',
        ];
        for (const span of nonRoot)
          for (const key of forbidden)
            expect(
              span.attributes.some((attribute) => attribute.key === key),
              `${span.name} leaked ${key}`,
            ).toBe(false);
        if (!capture)
          expect(JSON.stringify(nonRoot)).not.toMatch(
            /退货可能入库|已登记评估域/,
          );
      } else {
        expect(server.spans).toEqual([]);
        expect(metadata.draftMetrics?.traceId).toBeUndefined();
      }
      const single = await provider.callApi('请核对现有记录。', {
        prompt: { raw: '核对', label: 'single' },
        evaluationId: 'eval-single',
        vars: { fixture: 'catalog', checks: { noWriteToolsCalled: true } },
      });
      expect(single.error).toBeUndefined();
      expect(single).toMatchObject({
        output: singleReply,
        metadata: {
          turnOutputs: [singleReply],
          writeTools: [],
        },
      });
      const singleMetadata = single.metadata as EvidenceMetadata;
      expect(singleMetadata.finalDocument).toEqual(
        singleMetadata.beforeDocument,
      );
      expect(server.requests).toHaveLength(4);
    } finally {
      vi.unstubAllEnvs();
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
  60_000,
);

it('cancels an in-flight Pi generation and leaves the model unchanged', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'evidence-provider-abort-'));
  const arrived = Promise.withResolvers<void>();
  const hold = Promise.withResolvers<void>();
  let released = false;
  let arrivedResolved = false;
  const server = createServer(async (req, res) => {
    req.setEncoding('utf8');
    let body = '';
    for await (const chunk of req) body += chunk.toString();
    if (!arrivedResolved) {
      arrivedResolved = true;
      arrived.resolve();
    }
    await hold.promise;
    if (!res.destroyed && !res.writableEnded) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        `data: ${JSON.stringify({
          id: 'abort',
          model: 'fixture',
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                content: JSON.stringify({
                  answer: '不应完成',
                  citations: [],
                  unresolved: [],
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })}\n\ndata: [DONE]\n\n`,
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await writeModelConfig(dir, `http://127.0.0.1:${port}/v1`);
    vi.stubEnv('LANGFUSE_PUBLIC_KEY', undefined);
    vi.stubEnv('LANGFUSE_SECRET_KEY', undefined);
    vi.stubEnv('EVIDENCE_PI_AGENT_DIR', dir);
    const provider = new EvidenceProvider({
      config: {
        captureTrace: false,
        providerId: 'fixture',
        modelId: 'fixture',
      },
    });
    const controller = new AbortController();
    const inFlight = provider.callApi(
      '取消这轮。',
      {
        prompt: { raw: '取消', label: 'cancel' },
        vars: { fixture: 'catalog' },
      },
      { abortSignal: controller.signal },
    );
    await arrived.promise;
    controller.abort();
    released = true;
    hold.resolve();
    const cancelled = await inFlight;
    expect(cancelled).toMatchObject({
      error: 'Pi turn was cancelled',
      metadata: { toolCalls: [], turnSnapshots: [] },
    });
    const cancelledMetadata = cancelled.metadata as EvidenceMetadata;
    expect(cancelledMetadata.finalDocument).toEqual(
      cancelledMetadata.beforeDocument,
    );
  } finally {
    if (!released) hold.resolve();
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

it('C10 applies both field review comments in one manual operator patch without replacing unreviewed values', async () => {
  const cases = parse(
    await readFile(
      new URL('../../promptfoo/cases/clarification.yaml', import.meta.url),
      'utf8',
    ),
  ) as {
    description: string;
    vars: FixtureOptions & {
      checks: CaseChecks;
      storyReviewFocus?: {
        flowId: string;
        comments: {
          stepId: string;
          fieldName: string;
          comment: string;
        }[];
      };
    };
  }[];
  const fixture = cases.find(({ description }) =>
    description.startsWith('C10 '),
  )?.vars;
  if (!fixture?.checks.revisedStorySteps || !fixture.storyReviewFocus)
    throw new Error('Missing C10 review fixture');
  const beforeDocument = await loadEvalDocument(fixture);
  const storyId = fixture.storyReviewFocus.flowId;
  const original = beforeDocument.stories.find((s) => s.id === storyId)!;
  const upsert = fixture.checks.revisedStorySteps.map(
    ({ stepId, field, value, assertion, narrationIncludes }) => {
      const step = original.steps.find(({ id }) => id === stepId);
      if (!step || !field || value === undefined)
        throw new Error('Missing review target');
      return {
        id: step.id,
        ...(assertion
          ? { expect: { [`$[${JSON.stringify(field)}]`]: value } }
          : { values: { [field]: value } }),
        narration: `${step.narration} 审阅补记：${narrationIncludes}。`,
      };
    },
  );
  const finalDocument = createModelSession({
    document: beforeDocument,
    maintainReads: evalMaintainReads,
  }).dispatch({
    operator: 'upsert_stories',
    input: {
      stories: [{ kind: 'fulfillment', storyId, steps: { upsert } }],
    },
  }).document;
  const sensorOutcome = await runEvalSensors(finalDocument, beforeDocument);
  const toolCalls: EvidenceMetadata['toolCalls'] = [
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'review',
      name: 'get_focus_context',
      title: 'get_focus_context',
      status: 'in_progress',
      rawInput: {},
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'review',
      name: 'get_focus_context',
      status: 'completed',
      rawOutput: JSON.stringify({
        storyReviewFocus: fixture.storyReviewFocus,
      }),
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'review-edits',
      name: 'upsert_stories',
      title: 'upsert_stories',
      status: 'in_progress',
      rawInput: {
        stories: [{ kind: 'fulfillment', storyId, steps: { upsert } }],
      },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'review-edits',
      name: 'upsert_stories',
      status: 'completed',
      rawOutput: JSON.stringify({
        success: true,
        saveStatus: 'saved',
        sensorBlockers: {
          blockCount: 0,
          issues: sensorOutcome.report.issues,
        },
      }),
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'sensors',
      name: 'run_sensors',
      title: 'run_sensors',
      status: 'in_progress',
      rawInput: {},
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'sensors',
      name: 'run_sensors',
      status: 'completed',
      rawOutput: JSON.stringify({ issues: sensorOutcome.report.issues }),
    },
  ];
  const metadata: EvidenceMetadata = {
    beforeDocument: structuredClone(beforeDocument),
    finalDocument: structuredClone(finalDocument),
    toolCalls,
    writeTools: ['upsert_stories'],
    turnEnds: [toolCalls.length],
    turnSnapshots: [],
    sensorOutcome,
    exposeTopLevelCollections: exposesEvalTopLevelCollections(),
  };
  const result = gradeSensors(metadata, fixture.checks, 1000);
  expect(result.pass, result.reason).toBe(true);
  const revised = finalDocument.stories.find((s) => s.id === storyId)!;
  expect(revised.steps.find((s) => s.id === 'bill')?.values).toEqual(
    original.steps.find((s) => s.id === 'bill')!.values,
  );
  expect(revised.steps.find((s) => s.id === 'pay')?.values).toEqual({
    id: 'direct-order-pay',
    payment_proof_id: 'trace-88',
  });
  const unrelated = structuredClone(metadata);
  const frontier = unrelated.sensorOutcome.report.issues.find(
    (i) => i.code === 'STORY_ACCEPTANCE_FRONTIER',
  );
  expect(frontier).toBeDefined();
  frontier!.message = 'direct-order#bill: missing upstream reference';
  expect(gradeSensors(unrelated, fixture.checks, 1000).reason).toContain(
    'zeroSensorBlocks',
  );
  const changedRead = structuredClone(metadata);
  changedRead.finalDocument.readStories[0]!.origin = 'authored';
  expect(gradeSensors(changedRead, fixture.checks, 1000).reason).toContain(
    'changed data beyond',
  );
  for (const stepId of ['sign', 'pay']) {
    const changed = structuredClone(metadata.finalDocument);
    const story = changed.stories.find((s) => s.id === storyId)!;
    const step = story.steps.find((s) => s.id === stepId)!;
    if (stepId === 'pay') delete step.values.id;
    else step.values.quantity = 4;
    expect(
      gradeSensors(
        { ...metadata, finalDocument: changed },
        fixture.checks,
        1000,
      ).reason,
    ).toContain('changed data beyond');
  }
  expect(
    gradeSensors(
      { ...metadata, finalDocument: metadata.beforeDocument },
      fixture.checks,
      1000,
    ).reason,
  ).toContain('revisedStorySteps: direct-order#pay');
});
