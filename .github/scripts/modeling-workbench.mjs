import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { createWorkspace, readWorkspaceSnapshot } from '@evidence/runtime';
import {
  createModelingTask,
  openModelingWorkspace,
} from '@evidence/runtime/modeling';
import {
  createHarnessTelemetry,
  createIsolatedPiModelRuntime,
  createPiModelingRunner,
} from '@evidence/agent';
import { workspacePaths } from '@evidence/model-io';
import { createEmptyDomainModel } from '@evidence/schema';
import {
  MODELING_PROTOCOL_VERSION,
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  ModelingReadGuideResponseSchema,
  ModelingRehearseRequestSchema,
  ModelingRehearseResponseSchema,
  negotiateModelingProtocol,
} from '@evidence/protocol/modeling';
import {
  GATEWAY_EVIDENCE_SCHEMA,
  MODELING_RUN_CONFIG_SCHEMA,
  loadColumnCase,
  localColumn,
  runWorkbenchCampaign,
} from '@evidence/evals/modeling-workbench';

// Composition root only: the eval library does not depend on the Runtime or protocol layer.
const negotiated = negotiateModelingProtocol(MODELING_PROTOCOL_VERSION);
if (!negotiated.ok) throw Error('modeling.protocol_unavailable');
const activeTurnSpan = new AsyncLocalStorage();
const workspace = {
  codec: {
    version: MODELING_PROTOCOL_VERSION,
    tools: negotiated.protocol.listTools,
    state: (value) => ModelingGetStateResponseSchema.parse(value),
    guide: (value) => ModelingReadGuideResponseSchema.safeParse(value).data,
    execute: (value) => ModelingExecuteResponseSchema.parse(value),
    inspect(value) {
      const result = ModelingInspectResponseSchema.parse(value);
      if (
        result.status === 'ok' &&
        ['search', 'operation', 'detail'].includes(result.data.view)
      )
        return result.data;
    },
    rehearsalRequest: (value) =>
      ModelingRehearseRequestSchema.safeParse(value).data,
    rehearsal(value) {
      const result = ModelingRehearseResponseSchema.safeParse(value).data;
      if (result?.status === 'ok') return result;
    },
  },
  create: (root) =>
    createWorkspace(root, createEmptyDomainModel({ name: '专栏验收' }), {
      githubWorkflows: false,
    }),
  mount: (root, version, authorize, now) =>
    openModelingWorkspace(
      root,
      version,
      () => {
        const grant = authorize();
        if (!grant) return;
        return {
          ...grant,
          contexts: 'all',
          createContexts: grant.mode !== 'R',
        };
      },
      now,
      {
        observe: (stage) =>
          activeTurnSpan.getStore()?.recordModelingStage?.(stage),
      },
    ),
  async snapshot(root) {
    const { document, sourceDigest } = await readWorkspaceSnapshot(root);
    let history;
    try {
      history = await readFile(
        join(workspacePaths(root).cache, 'modeling-operations.json'),
      );
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const historyDigest = history
      ? createHash('sha256').update(history).digest('hex')
      : 'empty';
    return { document, sourceDigest, historyDigest };
  },
};

async function offlineDomainReport(outputDirectory) {
  const output = join(outputDirectory, 'offline-vitest.json');
  const cwd = fileURLToPath(
    new URL('../../libs/evidence-runtime/', import.meta.url),
  );
  const files = [
    'src/modeling/columnCase.spec.ts',
    'src/modeling/index.spec.ts',
    'src/modeling/rehearse.spec.ts',
  ];
  const child = spawn(
    'pnpm',
    [
      'exec',
      'vitest',
      'run',
      ...files,
      '--reporter=json',
      `--outputFile=${output}`,
    ],
    { cwd, stdio: 'ignore', timeout: 60_000 },
  );
  const status = await new Promise((finish) => {
    child.once('error', () => finish(null));
    child.once('exit', (code) => finish(code));
  });
  if (status === null) return { passed: false, total: null, failed: null };
  try {
    const {
      success,
      numTotalTests,
      numFailedTests,
      numPassedTests,
      testResults,
    } = JSON.parse(await readFile(output, 'utf8'));
    const suites = new Map(testResults.map((suite) => [suite.name, suite]));
    const required = files.every((file) => {
      const suite = suites.get(join(cwd, file));
      if (
        !suite?.assertionResults.length ||
        suite.status !== 'passed' ||
        !suite.assertionResults.every(({ status }) => status === 'passed')
      )
        return false;
      if (file !== files[0]) return true;
      return Array.from({ length: 9 }, (_, index) => `C0${index + 1} `).every(
        (prefix) =>
          suite.assertionResults.some(({ title }) => title.startsWith(prefix)),
      );
    });
    const valid = [numTotalTests, numFailedTests, numPassedTests].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    );
    return {
      passed:
        valid &&
        status === 0 &&
        success === true &&
        required &&
        numTotalTests > 0 &&
        numPassedTests === numTotalTests,
      total: valid ? numTotalTests : null,
      failed: valid ? numFailedTests : null,
    };
  } catch {
    return { passed: false, total: null, failed: null };
  }
}

async function liveCampaign() {
  const wiring = {
    provider: process.env.EVIDENCE_WORKBENCH_PROVIDER,
    model: process.env.EVIDENCE_WORKBENCH_MODEL,
    route: process.env.EVIDENCE_WORKBENCH_ROUTE,
    reasoning: process.env.EVIDENCE_WORKBENCH_REASONING,
    pricing: process.env.EVIDENCE_WORKBENCH_PRICING,
    cachePolicy: process.env.EVIDENCE_WORKBENCH_CACHE_POLICY,
    artifact: process.env.EVIDENCE_WORKBENCH_ARTIFACT,
  };
  const endpoint = process.env.EVIDENCE_WORKBENCH_GATEWAY;
  const apiKey = process.env.EVIDENCE_WORKBENCH_API_KEY;
  const evidenceDirectory = process.env.EVIDENCE_WORKBENCH_GATEWAY_EVIDENCE;
  if (
    !endpoint ||
    !apiKey ||
    !evidenceDirectory ||
    !isAbsolute(evidenceDirectory) ||
    !process.stdin.isTTY ||
    !process.stderr.isTTY
  ) {
    console.error(
      'Real gateway evaluation requires an explicit URL, key, absolute collector directory, and trusted interactive review terminal. No requests were made.',
    );
    return 2;
  }
  const url = new URL(endpoint);
  if (
    (url.protocol !== 'https:' &&
      !(
        url.protocol === 'http:' &&
        ['127.0.0.1', '[::1]'].includes(url.hostname)
      )) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error('gateway.invalid');
  const config = MODELING_RUN_CONFIG_SCHEMA.parse(wiring);
  if (
    !['off', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(
      config.reasoning,
    )
  )
    throw Error('thinking.invalid');
  const { data, fingerprint } = await loadColumnCase();
  const modelsRoot = await mkdtemp(join(tmpdir(), 'evidence-column-pi-'));
  let input;
  let output;
  let terminal;
  try {
    const offlineDomain = await offlineDomainReport(modelsRoot);
    if (!offlineDomain.passed) {
      console.log(
        JSON.stringify(
          {
            kind: 'model',
            passed: false,
            offlineDomain,
            runs: [],
            blockers: ['offline_domain_regression'],
          },
          null,
          2,
        ),
      );
      return 1;
    }
    input = createReadStream('/dev/tty');
    output = createWriteStream('/dev/tty');
    terminal = createInterface({ input, output, terminal: true });
    // Only this process-specific model configuration is seen by Pi. No developer
    // agent directory, user sessions, product prompts or trace exporter is loaded.
    await writeFile(
      join(modelsRoot, 'models.json'),
      JSON.stringify({
        providers: {
          [config.provider]: {
            baseUrl: url.href.replace(/\/$/, ''),
            api: 'openai-completions',
            apiKey: 'EVIDENCE_WORKBENCH_API_KEY',
            models: [
              {
                id: config.model,
                name: config.model,
                reasoning: config.reasoning !== 'off',
              },
            ],
          },
        },
      }),
      { mode: 0o600 },
    );
    const modelRuntime = await createIsolatedPiModelRuntime(modelsRoot, {
      [config.provider]: apiKey,
    });
    const selected = modelRuntime
      .getAvailableSnapshot()
      .find(
        ({ provider, id }) =>
          provider === config.provider && id === config.model,
      );
    if (!selected || new URL(selected.baseUrl).href !== url.href)
      throw Error('gateway.route_mismatch');
    // Request capture to verify that the modeling path refuses sensitive content.
    // A local processor disables all exporters and keeps only correlation,
    // hierarchy and a redaction boolean; no input/output is written anywhere.
    const traces = new Map();
    const telemetry = await createHarnessTelemetry(
      { EVIDENCE_OTEL_CAPTURE_CONTENT: '1' },
      {
        onStart() {
          /* Record only completed spans. */
        },
        onEnd(span) {
          const turn = span.attributes['evidence.turn.id'];
          const group = traces.get(turn);
          if (!group) return;
          const forbidden = [
            'gen_ai.input.messages',
            'gen_ai.output.messages',
            'gen_ai.tool.call.arguments',
            'gen_ai.tool.call.result',
            'evidence.error.message',
            'evidence.workspace_example',
          ];
          const operation = span.attributes['gen_ai.operation.name'];
          const spanId = span.spanContext().spanId;
          group.push({
            operation,
            phase: span.name,
            spanId,
            parent: span.parentSpanContext?.spanId,
            clean: forbidden.every((key) => span.attributes[key] === undefined),
          });
        },
        forceFlush: () => Promise.resolve(),
        async shutdown() {
          traces.clear();
        },
      },
    );
    const model = {
      async start({ root, runId, taskId, port, host }) {
        let logicalTurn;
        let generationOffset = 0;
        let observations = [];
        let drafting = [];
        const pi = createPiModelingRunner({
          cwd: root,
          modelRuntime,
          telemetry,
          config: {
            agentDir: modelsRoot,
            providerId: config.provider,
            modelId: config.model,
            thinkingLevel: config.reasoning,
          },
          requestHeaders: ({ generation }) => ({
            'x-evidence-eval-run': runId,
            'x-evidence-eval-turn': logicalTurn,
            'x-evidence-eval-generation': String(generationOffset + generation),
          }),
        });
        const task = createModelingTask({
          port,
          pi: {
            ...pi,
            run(turn) {
              let generation = 0;
              return pi.run({
                ...turn,
                beforeGeneration(request) {
                  generation = generationOffset + request.attempt;
                  return turn.beforeGeneration(request);
                },
                toolAttempt(name, callId) {
                  // In the initial task the first execute submits a new draft.
                  // Count the attempt even if Pi rejects it before execution.
                  if (name === 'execute')
                    drafting.push({ kind: 'draft', generation });
                  turn.toolAttempt(name, callId);
                },
                call(name, input, callId, signal) {
                  const ordinal = generation;
                  const outcome = turn.call(name, input, callId, signal);
                  if (name !== 'read_guide') return outcome;
                  return outcome.then((result) => {
                    const guide = workspace.codec.guide(result);
                    if (guide?.status === 'ok')
                      drafting.push({
                        kind: 'guide',
                        generation: ordinal,
                        path: guide.data.path,
                      });
                    return result;
                  });
                },
              });
            },
          },
          taskId,
          observe: (event) => observations.push(event),
        });
        async function performTurn({ id, text, signal }, traceSpan) {
          logicalTurn = id;
          generationOffset = 0;
          observations = [];
          drafting = [];
          let approvalWaitMs = 0;
          const approvedWrites = [];
          const runTask = (turnId, message) =>
            task.run({ turnId, text: message, signal, traceSpan });
          let result = await runTask(id, text);
          while (
            result.status === 'paused' &&
            result.reason === 'needs_approval'
          ) {
            signal.throwIfAborted();
            const proposal = host.proposal();
            if (!proposal || approvedWrites.includes(proposal.operationId))
              break;
            const started = performance.now();
            // A person sees the exact proposal, never a model-generated summary.
            // Write only to the controlling terminal, not stdout/report files.
            output.write(
              JSON.stringify(
                { diff: proposal.diff, impact: proposal.impact },
                null,
                2,
              ) + '\n',
            );
            const reply = await terminal.question(
              'Approve this exact proposal? Type yes to approve: ',
              { signal },
            );
            const durationMs = performance.now() - started;
            approvalWaitMs += durationMs;
            traceSpan?.recordModelingStage?.({
              phase: 'approval_wait',
              startedAt: started,
              durationMs,
              status: reply === 'yes' ? 'approved' : 'rejected',
              operationId: proposal.operationId,
            });
            const decided = await host.decide(
              {
                ...proposal,
                approver: 'column-reviewer',
                approved: reply === 'yes',
              },
              signal,
            );
            if (decided.status !== 'committed') break;
            approvedWrites.push(decided.operationId);
            generationOffset = observations.filter(
              ({ kind }) => kind === 'generation',
            ).length;
            result = await runTask(
              randomUUID(),
              '请继续处理刚才已由宿主处理的建模请求，不要重新提交同一修改。\n' +
                text,
            );
          }
          const citations = [];
          if (result.status === 'completed') {
            for (const citation of result.answer.citations) {
              const resolved = await task.resolveCitation(citation, signal);
              if (
                resolved.status !== 'ok' ||
                !resolved.citation.origin?.instancePath.length
              )
                continue;
              const page = ModelingInspectResponseSchema.parse(
                await port.call(
                  'inspect',
                  {
                    view: 'sources',
                    ref: citation.ref,
                    fields: [resolved.citation.field],
                    limit: 30,
                  },
                  signal,
                ),
              );
              if (page.status === 'ok' && page.data.view === 'sources') {
                const item = page.data.items.find(
                  ({ ref, field, value, origin }) =>
                    isDeepStrictEqual(ref, resolved.citation.ref) &&
                    field === resolved.citation.field &&
                    isDeepStrictEqual(value, resolved.citation.value) &&
                    origin &&
                    isDeepStrictEqual(origin, resolved.citation.origin),
                );
                if (item?.origin)
                  citations.push({ ...item, origin: item.origin });
              }
            }
          }
          const generations = observations.filter(
            ({ kind }) => kind === 'generation',
          );
          traceSpan?.recordModelingOutcome?.({
            status: result.status,
            reason: result.reason,
          });
          return {
            status:
              result.status === 'paused'
                ? 'blocked'
                : result.status === 'invalid_answer'
                  ? 'failed'
                  : result.status,
            answer:
              result.status === 'completed' ? result.answer.answer : undefined,
            unresolved:
              result.status === 'completed'
                ? result.answer.unresolved.length
                : +(result.reason === 'needs_facts'),
            citations,
            generations: generations.map((event, index) => ({
              ordinal: index + 1,
              tools: event.tools,
            })),
            attemptedTools: observations
              .filter(({ kind }) => kind === 'tool')
              .map(({ name }) => name),
            drafting,
            approvedWrites,
            approvalWaitMs,
          };
        }
        return {
          async turn(input) {
            const spans = [];
            traces.set(input.id, spans);
            try {
              const { result } = await telemetry.withTurnSpan(
                {
                  sessionId: runId,
                  taskId,
                  turnId: input.id,
                  requestAttempt: 1,
                  modelId: config.model,
                  modelingProtocol: MODELING_PROTOCOL_VERSION,
                  systemPrompt: '',
                  userText: '',
                  writeTools: new Set(['execute']),
                },
                async (span) => {
                  const result = await activeTurnSpan.run(span, () =>
                    performTurn(input, span),
                  );
                  return { stopReason: result.status, result };
                },
              );
              const roots = spans.filter(
                ({ operation }) => operation === 'invoke_agent',
              );
              const [root] = roots;
              const phases = Object.fromEntries(
                [
                  'inspect',
                  'compile',
                  'preflight',
                  'commit',
                  'rehearse',
                  'approval_wait',
                ].map((phase) => [
                  phase,
                  spans.filter((span) => span.phase === phase).length,
                ]),
              );
              const redactedApplicationSpans =
                roots.length === 1 &&
                root.parent === undefined &&
                spans.filter(({ operation }) => operation === 'chat').length ===
                  result.generations.length &&
                spans.every(
                  (span) =>
                    span.clean &&
                    (span === root || span.parent === root.spanId),
                ) &&
                (!result.approvalWaitMs || phases.approval_wait > 0) &&
                (!result.approvedWrites.length || phases.commit > 0);
              return { ...result, phases, redactedApplicationSpans };
            } finally {
              traces.delete(input.id);
            }
          },
          close: () => pi.dispose(),
        };
      },
      async gateway(runId) {
        try {
          const text = await readFile(
            join(evidenceDirectory, `${runId}.json`),
            'utf8',
          );
          return GATEWAY_EVIDENCE_SCHEMA.safeParse(JSON.parse(text)).data;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      },
    };
    try {
      const report = await runWorkbenchCampaign({
        workspace,
        model,
        fixture: data,
        fingerprint,
        config,
      });
      console.log(JSON.stringify({ ...report, offlineDomain }, null, 2));
      return report.passed ? 0 : 1;
    } finally {
      await telemetry.shutdown();
    }
  } finally {
    terminal?.close();
    input?.destroy();
    output?.end();
    await rm(modelsRoot, { recursive: true, force: true });
  }
}

async function main() {
  const [mode = '--local', ...rest] = process.argv.slice(2);
  if (mode === '--local' && !rest.length) {
    const { data, fingerprint } = await loadColumnCase();
    const outputDirectory = await mkdtemp(
      join(tmpdir(), 'evidence-column-offline-'),
    );
    try {
      const [findings, offlineDomain] = await Promise.all([
        localColumn(workspace, data),
        offlineDomainReport(outputDirectory),
      ]);
      const passed =
        offlineDomain.passed &&
        findings.every(({ status }) => status === 'passed');
      console.log(
        JSON.stringify(
          {
            kind: 'local',
            passed,
            scenario: fingerprint,
            findings,
            offlineDomain,
          },
          null,
          2,
        ),
      );
      return passed ? 0 : 1;
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  }
  if (mode === '--real-gateway' && !rest.length) return liveCampaign();
  console.error(
    'Usage: node --import tsx --conditions=@evidence/source .github/scripts/modeling-workbench.mjs --local|--real-gateway',
  );
  return 2;
}

try {
  process.exitCode = await main();
} catch {
  console.error(
    'Modeling workbench acceptance could not complete. No run evidence was certified.',
  );
  process.exitCode = 2;
}
