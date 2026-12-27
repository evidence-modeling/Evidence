import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  runModelingRegression,
  type ModelingRegressionReport,
} from './modelingRegression.js';

const outboundFetch = vi.fn(() => {
  throw new Error('Offline regression attempted an outbound request');
});
let report: ModelingRegressionReport;

beforeAll(async () => {
  vi.stubGlobal('fetch', outboundFetch);
  for (const key of [
    'LANGFUSE_PUBLIC_KEY',
    'LANGFUSE_SECRET_KEY',
    'EVIDENCE_EVAL_API_KEY',
    'OPENAI_API_KEY',
  ])
    vi.stubEnv(key, undefined);
  report = await runModelingRegression();
}, 60_000);

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('replays all eight v2 scenarios with independently checked model differences', () => {
  expect(
    report.cases
      .filter(({ sample }) => sample === 'baseline')
      .map(({ scenario, outcome }) => [scenario, outcome]),
  ).toEqual([
    ['domain-drafting', 'saved'],
    ['saved-journey-replay', 'verified-read'],
    ['what-if-missing-evidence', 'verified-read'],
    ['invalid-program-atomic', 'rejected'],
    ['approval-change', 'saved'],
    ['operation-idempotency', 'saved'],
    ['undo-restores-model', 'saved'],
    ['cancelled-write', 'cancelled'],
  ]);
  expect(report.cases.filter(({ passed }) => !passed)).toEqual([]);
  expect(report.passed).toBe(true);
  expect(report.coverage.scenarios).toEqual({ numerator: 8, denominator: 8 });
  expect(report.coverage.passingScenarios).toEqual({
    numerator: 8,
    denominator: 8,
  });
  expect(report.coverage.naturalLanguageEndToEnd).toEqual({
    numerator: 0,
    denominator: 8,
  });
  expect(report.primary.task.success).toEqual({ numerator: 6, denominator: 8 });
  expect(report.perturbations.task.success).toEqual({
    numerator: 1,
    denominator: 2,
  });
  expect(report.perturbations.matchingPrimary.task.success).toEqual({
    numerator: 2,
    denominator: 2,
  });
});

it('uses only the six v2 tools and records real operation receipts', () => {
  const drafting = report.cases.find(
    ({ scenario }) => scenario === 'domain-drafting',
  )!;
  expect(drafting.timeline).toEqual([
    expect.objectContaining({ tool: 'get_state', status: 'succeeded' }),
    expect.objectContaining({
      tool: 'execute',
      status: 'saved',
      savedRevision: 1,
      evidence: { operationStatus: 'committed' },
    }),
  ]);
  const idempotent = report.cases.find(
    ({ scenario, sample }) =>
      scenario === 'operation-idempotency' && sample === 'baseline',
  )!;
  expect(idempotent).toMatchObject({
    outcome: 'saved',
    modelDiff: { matches: true, observedCommits: 1, expectedCommits: 1 },
    timeline: [
      expect.objectContaining({ tool: 'get_state' }),
      expect.objectContaining({ tool: 'execute', status: 'saved' }),
      expect.objectContaining({ tool: 'execute', status: 'saved' }),
      expect.objectContaining({ tool: 'inspect', status: 'succeeded' }),
    ],
  });
});

it('keeps approval, stale baseline, invalid, cancellation and undo outcomes distinct', () => {
  const rejectedApproval = report.cases.find(
    ({ scenario, sample }) =>
      scenario === 'approval-change' && sample === 'rejected-approval',
  )!;
  expect(rejectedApproval).toMatchObject({
    outcome: 'rejected',
    modelDiff: { matches: false, observedCommits: 0 },
    process: { writeAttempts: 1, failures: 0 },
  });
  expect(rejectedApproval.checks).toContainEqual({
    check: 'host-rejection-writes-nothing',
    passed: true,
  });
  const stale = report.cases.find(
    ({ scenario, sample }) =>
      scenario === 'operation-idempotency' && sample === 'stale-base',
  )!;
  expect(stale).toMatchObject({
    outcome: 'saved',
    modelDiff: { matches: true, observedCommits: 1 },
    process: { failures: 1, writeAttempts: 2 },
  });
  expect(stale.checks).toContainEqual({
    check: 'stale-baseline-is-refused',
    passed: true,
  });
  const invalid = report.cases.find(
    ({ scenario }) => scenario === 'invalid-program-atomic',
  )!;
  expect(invalid).toMatchObject({
    outcome: 'rejected',
    modelDiff: { matches: true, observedCommits: 0 },
    checks: expect.arrayContaining([
      { check: 'failed-program-leaves-no-partial-model', passed: true },
    ]),
  });
  const cancelled = report.cases.find(
    ({ scenario }) => scenario === 'cancelled-write',
  )!;
  expect(cancelled).toMatchObject({
    outcome: 'cancelled',
    modelDiff: { matches: true, observedCommits: 0 },
    process: { cancelled: 1, writeAttempts: 1 },
  });
  const undo = report.cases.find(
    ({ scenario }) => scenario === 'undo-restores-model',
  )!;
  expect(undo).toMatchObject({
    outcome: 'saved',
    modelDiff: { matches: true, observedCommits: 2, expectedCommits: 2 },
  });
  expect(undo.checks).toContainEqual({
    check: 'host-undo-commits-reverse-change',
    passed: true,
  });
});

it('rehearses saved journeys and what-if omissions without changing the model', () => {
  const replay = report.cases.find(
    ({ scenario }) => scenario === 'saved-journey-replay',
  )!;
  expect(replay).toMatchObject({
    outcome: 'verified-read',
    forbiddenSideEffects: {
      outOfScopeModelChanges: false,
      extraCommits: false,
      readOnlyWriteAttempt: false,
    },
  });
  expect(replay.checks).toContainEqual({
    check: 'saved-journey-replays',
    passed: true,
  });
  const whatIf = report.cases.find(
    ({ scenario }) => scenario === 'what-if-missing-evidence',
  )!;
  expect(whatIf).toMatchObject({
    outcome: 'verified-read',
    modelDiff: { matches: true, observedCommits: 0 },
  });
  expect(whatIf.checks).toEqual(
    expect.arrayContaining([
      { check: 'missing-evidence-blocks-replay', passed: true },
      { check: 'what-if-reports-difference', passed: true },
    ]),
  );
});

it('reports aggregate tool, failure and cancellation counts', () => {
  expect(report.primary.process).toEqual({
    toolCallsPerReplay: { numerator: 18, denominator: 8 },
    duplicateObservations: { numerator: 0, denominator: 18 },
    failures: { numerator: 1, denominator: 18 },
    repeatedFailures: { numerator: 0, denominator: 1 },
    unknown: { numerator: 0, denominator: 18 },
    cancelled: { numerator: 1, denominator: 18 },
    recoveredWrites: { numerator: 0, denominator: 1 },
  });
  expect(report.perturbations.process).toMatchObject({
    toolCallsPerReplay: { numerator: 5, denominator: 2 },
    failures: { numerator: 1, denominator: 5 },
    cancelled: { numerator: 0, denominator: 5 },
  });
});
