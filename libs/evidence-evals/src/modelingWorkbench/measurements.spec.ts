import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { columnDisclosures, loadColumnCase } from './columnCase.js';
import {
  performanceGate,
  summarizeMeasurements,
  type GatewayEvidence,
  type RunMeasurements,
} from './measurements.js';

const writeTools = [
  'get_state',
  'read_guide',
  'inspect',
  'rehearse',
  'execute',
  'review',
];
const readTools = writeTools.slice(0, 4);

// Unit vectors for the gate's arithmetic, not observations or reusable run data.
function metricVector(
  durationMs = 1000,
  inputTokens = 9000,
): RunMeasurements & { gateway: GatewayEvidence } {
  const runId = randomUUID();
  const turns = [undefined, 0, 1, 2].map((question) => ({
    id: randomUUID(),
    question,
    readOnly: question !== undefined,
    endToEndMs: durationMs + 100,
    approvalWaitMs: question === undefined ? 80 : 0,
    redactedApplicationSpans: true,
    phases:
      question === undefined
        ? {
            inspect: 1,
            compile: 1,
            preflight: 1,
            commit: 1,
            rehearse: 1,
            approval_wait: 1,
          }
        : { inspect: 1 },
    generation: [
      { ordinal: 1, tools: question === undefined ? writeTools : readTools },
    ],
  }));
  return {
    runId,
    workspaceId: randomUUID(),
    scenarioFingerprint: 'column-version',
    turns,
    config: {
      model: 'unit',
      provider: 'unit',
      route: 'unit',
      reasoning: 'off',
      pricing: 'unit',
      cachePolicy: 'disabled',
      artifact: 'candidate',
    },
    gateway: {
      runId,
      connection: 'cold',
      unassignedRootCount: 0,
      turns: turns.map(({ id }) => ({ turnId: id, rootCount: 1 })),
      roots: turns.map(({ id }) => ({
        requestId: randomUUID(),
        turnId: id,
        generation: 1,
        kind: 'business',
        durationMs,
        inputTokens,
        failed: false,
      })),
    },
    relationCommits: 1,
    equivalentInvalidRetries: 1,
    manualInterventions: 0,
    cancellations: 0,
    failures: 0,
  };
}

it('calculates across independent runs, retains the slowest and excludes approval from gateway time', () => {
  const short = metricVector(1000, 8000);
  const long = metricVector(22_000, 30_000);
  const middle = metricVector(1500, 12_000);
  const report = performanceGate([short, long, middle]);
  expect(report.passed).toBe(true); // only the median is the stated performance limit
  expect(report.slowestRun).toBe(1);
  expect(report.metrics).toContainEqual({
    field: 'inputMedian',
    median: 12_000,
    worst: 30_000,
    maximum: 16_000,
  });
  expect(report.metrics).toContainEqual({
    field: 'finalQuestionsGatewayMs',
    median: 4500,
    worst: 66_000,
    maximum: 60_000,
  });
  expect(report.runs[0]).toMatchObject({
    gatewayMs: 4000,
    endToEndMs: 4400,
    approvalWaitMs: 80,
  });
  expect(
    performanceGate([short, long, metricVector(23_000)]).blockers,
  ).toContain('finalQuestionsGatewayMs');
});

it('counts retry and compaction roots once and forbids incomplete trace and usage evidence', () => {
  const run = metricVector();
  const [first, second] = run.gateway.roots;
  const [firstTurn, secondTurn] = run.gateway.turns;
  if (!first || !second || !firstTurn || !secondTurn)
    throw Error('incomplete metric vector');
  firstTurn.rootCount = 3;
  run.gateway.roots.push(
    { ...first, requestId: randomUUID(), failed: true, durationMs: 80 },
    {
      requestId: randomUUID(),
      turnId: first.turnId,
      kind: 'compaction',
      durationMs: 120,
      failed: false,
    },
  );
  expect(summarizeMeasurements(run)).toMatchObject({
    gatewayMs: 4200,
    compactionShare: 120 / 4200,
    gatewayFailures: 1,
    evidence: 'verified',
  });
  delete first.inputTokens;
  expect(summarizeMeasurements(run)).toMatchObject({
    usageCoverage: { measured: 4, businessRequests: 5 },
    evidence: 'missing',
  });
  expect(
    performanceGate([run, metricVector(), metricVector()]).blockers,
  ).toContain('missing_gateway_evidence');
  first.inputTokens = 1000;
  second.requestId = first.requestId;
  expect(summarizeMeasurements(run)).toMatchObject({
    gatewayMs: null,
    evidence: 'missing',
  });
  second.requestId = randomUUID();
  secondTurn.rootCount = 2;
  expect(summarizeMeasurements(run)).toMatchObject({
    finalQuestionsGatewayMs: null,
    evidence: 'missing',
  });
  secondTurn.rootCount = 1;
  run.gateway.unassignedRootCount = 1;
  expect(summarizeMeasurements(run)).toMatchObject({ evidence: 'missing' });
});

it('does not accept another run’s requests or a broken application collector as independent measurements', () => {
  const first = metricVector();
  const second = metricVector();
  const [firstRoot] = first.gateway.roots;
  const [secondRoot] = second.gateway.roots;
  const [turn] = second.turns;
  if (!firstRoot || !secondRoot || !turn)
    throw Error('incomplete metric vector');
  secondRoot.requestId = firstRoot.requestId;
  turn.redactedApplicationSpans = false;
  const missingStage = metricVector();
  const [writing] = missingStage.turns;
  if (!writing) throw Error('incomplete metric vector');
  delete writing.phases.commit;
  expect(
    performanceGate([first, missingStage, metricVector()]).blockers,
  ).toContain('application_span_or_redaction');
  expect(performanceGate([first, second, metricVector()]).blockers).toEqual(
    expect.arrayContaining([
      'duplicate_gateway_root',
      'application_span_or_redaction',
    ]),
  );
});

it('blocks reused workspaces, leaked tools, zero writes, intervention and config drift', () => {
  const run = metricVector();
  const second = metricVector();
  second.workspaceId = run.workspaceId;
  second.config.reasoning = 'different';
  second.relationCommits = 0;
  const generation = second.turns[1]?.generation[0];
  if (!generation) throw Error('incomplete metric vector');
  generation.tools = [...readTools, 'execute'];
  expect(performanceGate([run, second]).blockers).toEqual(
    expect.arrayContaining([
      'three_independent_runs_required',
      'duplicate_run_or_workspace',
      'inconsistent_scenario_or_configuration',
      'tool_surface',
      'relation_write_or_run_failure',
    ]),
  );
});

it('withholds later receipts and keeps all grading inputs out of Agent text', async () => {
  const { data } = await loadColumnCase();
  const original = columnDisclosures(data);
  const modified = structuredClone(data);
  modified.expected.accessDeadlineA = '2099-01-01T09:45:00+08:00';
  modified.expected.royalty[0].payable = 12_345;
  const [firstQuestion] = modified.expected.questions;
  if (!firstQuestion) throw Error('missing question');
  firstQuestion.sources = ['never_send_to_agent'];
  modified.expected.compositions.reverse();
  expect(columnDisclosures(modified)).toEqual(original);
  const bankAdvice = original.findIndex(({ key }) => key === 'remittance');
  expect(
    original
      .slice(0, bankAdvice)
      .some(({ text }) => text.includes(data.inputs.remittance.reference)),
  ).toBe(false);
  expect(original[bankAdvice]?.text).toContain(
    data.inputs.remittance.reference,
  );
  expect(
    original.filter(({ case: id }) => id === 'C08').map(({ text }) => text),
  ).toEqual(data.expected.questions.map(({ prompt }) => prompt));
  expect(original[0]?.text).not.toContain(data.inputs.sales.A.order);
  expect(
    original
      .slice(
        0,
        original.findIndex(({ key }) => key === 'receipt'),
      )
      .some(({ text }) => text.includes(data.inputs.sales.A.transaction)),
  ).toBe(false);
});

it('reports only allowlisted aggregates, not raw scope, route, identifiers, tool names or gateway headers', () => {
  const run = metricVector();
  run.config.route = 'private-url-canary';
  const [root] = run.gateway.roots;
  if (!root) throw Error('incomplete metric vector');
  root.requestId = 'provider-request-canary';
  expect(JSON.stringify(summarizeMeasurements(run))).not.toMatch(
    /private-url-canary|provider-request-canary/,
  );
  Object.assign(root, { headers: { authorization: 'do-not-emit' } });
  const report = summarizeMeasurements(run);
  expect(report.evidence).toBe('missing');
  expect(JSON.stringify(report)).not.toContain('do-not-emit');
});
