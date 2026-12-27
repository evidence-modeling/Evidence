import { z } from 'zod';
import { digestCanonicalJson } from '@evidence/schema';

const id = z.uuid();
const count = z.int().nonnegative();
const milliseconds = z.number().finite().nonnegative();
export const GATEWAY_EVIDENCE_SCHEMA = z.strictObject({
  runId: id,
  connection: z.enum(['cold', 'reused', 'unknown']),
  unassignedRootCount: count,
  // Totals come from the target request collector, not from the application
  // generation count: retries and SDK-only compaction also traverse the gateway.
  turns: z.array(z.strictObject({ turnId: id, rootCount: count })),
  roots: z.array(
    z.strictObject({
      requestId: z.string().min(1),
      turnId: id,
      generation: z.int().positive().optional(),
      kind: z.enum(['business', 'compaction']),
      durationMs: milliseconds,
      inputTokens: count.optional(),
      failed: z.boolean(),
    }),
  ),
});
export type GatewayEvidence = z.infer<typeof GATEWAY_EVIDENCE_SCHEMA>;

export const MODELING_RUN_CONFIG_SCHEMA = z.strictObject({
  model: z.string().min(1),
  provider: z.string().min(1),
  route: z.string().min(1),
  reasoning: z.string().min(1),
  pricing: z.string().min(1),
  cachePolicy: z.enum(['disabled', 'provider-default', 'explicit']),
  artifact: z.string().min(1),
});
export type ModelingRunConfig = z.infer<typeof MODELING_RUN_CONFIG_SCHEMA>;

export interface ObservedGeneration {
  /** 1-based position in this turn, not an SDK retry ordinal. */
  ordinal: number;
  tools: readonly string[];
}
const REQUIRED_PHASES = [
  'inspect',
  'compile',
  'preflight',
  'commit',
  'rehearse',
] as const;
export type ApplicationPhase =
  | (typeof REQUIRED_PHASES)[number]
  | 'approval_wait';
export interface ObservedTurn {
  id: string;
  readOnly: boolean;
  /** 0-based index of the last three questions, absent on all other turns. */
  question?: number;
  endToEndMs: number;
  approvalWaitMs: number;
  redactedApplicationSpans: boolean;
  phases: Partial<Record<ApplicationPhase, number>>;
  generation: readonly ObservedGeneration[];
}
export interface RunMeasurements {
  runId: string;
  workspaceId: string;
  scenarioFingerprint: string;
  config: ModelingRunConfig;
  turns: readonly ObservedTurn[];
  gateway?: GatewayEvidence;
  relationCommits: number;
  equivalentInvalidRetries: number;
  manualInterventions: number;
  cancellations: number;
  failures: number;
}

const ALL_TOOLS = [
  'execute',
  'get_state',
  'inspect',
  'read_guide',
  'rehearse',
  'review',
];
const READ_TOOLS = ['get_state', 'inspect', 'read_guide', 'rehearse'];
const readSurface = [...READ_TOOLS].sort().join(',');
const writeSurface = [...ALL_TOOLS].sort().join(',');
const median = (values: readonly number[]) => {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const i = Math.floor(ordered.length / 2);
  const upper = ordered[i];
  if (upper === undefined) return null;
  const lower = ordered[i - 1];
  return ordered.length % 2 || lower === undefined
    ? upper
    : (lower + upper) / 2;
};

export function summarizeMeasurements(run: RunMeasurements) {
  const gateway = run.gateway && GATEWAY_EVIDENCE_SCHEMA.safeParse(run.gateway);
  const data =
    gateway?.success && gateway.data.runId === run.runId
      ? gateway.data
      : undefined;
  const roots = data?.roots ?? [];
  const turns = new Map(run.turns.map((turn) => [turn.id, turn]));
  const rootIds = new Set(roots.map((root) => root.requestId));
  const counts = new Map(
    data?.turns.map((turn) => [turn.turnId, turn.rootCount]),
  );
  const rootsByTurn = new Map<string, GatewayEvidence['roots']>();
  for (const root of roots) {
    const group = rootsByTurn.get(root.turnId);
    if (group) group.push(root);
    else rootsByTurn.set(root.turnId, [root]);
  }
  const questions = run.turns.filter((turn) => turn.question !== undefined);
  const toolSurface =
    run.turns.length > 0 &&
    questions.length === 3 &&
    questions.every(
      (turn, index) => turn.question === index && turn.readOnly,
    ) &&
    run.turns.every(
      (turn) =>
        turn.generation.length > 0 &&
        turn.generation.every(
          (g, index) =>
            g.ordinal === index + 1 &&
            [...g.tools].sort().join(',') ===
              (turn.readOnly ? readSurface : writeSurface),
        ),
    );
  const spansComplete = Boolean(
    data &&
      data.unassignedRootCount === 0 &&
      turns.size === run.turns.length &&
      turns.size > 0 &&
      roots.length > 0 &&
      rootIds.size === roots.length &&
      counts.size === data.turns.length &&
      counts.size === turns.size &&
      roots.every((r) => {
        const turn = turns.get(r.turnId);
        return (
          turn &&
          (r.kind === 'compaction'
            ? r.generation === undefined
            : turn.generation.some(({ ordinal }) => ordinal === r.generation))
        );
      }) &&
      run.turns.every((t) => {
        const group = rootsByTurn.get(t.id);
        return (
          group?.length === counts.get(t.id) &&
          t.generation.length > 0 &&
          t.generation.every((g) =>
            group?.some(
              (r) => r.kind === 'business' && r.generation === g.ordinal,
            ),
          )
        );
      }),
  );
  const business = roots.filter((root) => root.kind === 'business');
  const inputs = business.flatMap((root) =>
    root.inputTokens === undefined || root.inputTokens === 0
      ? []
      : [root.inputTokens],
  );
  const complete =
    spansComplete && business.length > 0 && inputs.length === business.length;
  const sumMs = (requests: typeof roots) =>
    requests.reduce((n, r) => n + r.durationMs, 0);
  const total = sumMs(roots);
  const finalQuestions = questions.map((turn) => ({
    gatewayMs: spansComplete ? sumMs(rootsByTurn.get(turn.id) ?? []) : null,
    endToEndMs: Math.round(turn.endToEndMs),
  }));
  const applicationPhases = Object.fromEntries(
    ([...REQUIRED_PHASES, 'approval_wait'] as const).map((phase) => [
      phase,
      run.turns.reduce((count, turn) => count + (turn.phases[phase] ?? 0), 0),
    ]),
  );
  return {
    scenario: run.scenarioFingerprint,
    configuration: digestCanonicalJson(run.config),
    connection: data?.connection ?? 'unknown',
    turns: run.turns.length,
    generations: run.turns.reduce((n, turn) => n + turn.generation.length, 0),
    toolSurface,
    applicationPhases,
    applicationSpansComplete:
      run.turns.length > 0 &&
      run.turns.every((turn) => turn.redactedApplicationSpans) &&
      REQUIRED_PHASES.every((phase) => applicationPhases[phase] > 0),
    evidence: complete && total > 0 ? 'verified' : 'missing',
    usageCoverage: {
      measured: inputs.length,
      businessRequests: business.length,
      totalRequests: roots.length,
    },
    inputMedian: inputs.length ? median(inputs) : null,
    compactionShare:
      spansComplete && total > 0
        ? sumMs(roots.filter((r) => r.kind === 'compaction')) / total
        : null,
    gatewayMs: spansComplete ? total : null,
    finalQuestions,
    finalQuestionsGatewayMs:
      spansComplete && questions.length === 3
        ? finalQuestions.reduce((n, q) => n + (q.gatewayMs ?? 0), 0)
        : null,
    endToEndMs: Math.round(run.turns.reduce((n, t) => n + t.endToEndMs, 0)),
    approvalWaitMs: Math.round(
      run.turns.reduce((n, t) => n + t.approvalWaitMs, 0),
    ),
    gatewayFailures: spansComplete
      ? roots.filter((r) => r.failed).length
      : null,
    relationCommits: run.relationCommits,
    equivalentInvalidRetries: run.equivalentInvalidRetries,
    manualInterventions: run.manualInterventions,
    cancellations: run.cancellations,
    failures: run.failures,
  } as const;
}

export function performanceGate(runs: readonly RunMeasurements[]) {
  const summaries = runs.map(summarizeMeasurements);
  const blockers: string[] = [];
  if (runs.length < 3) blockers.push('three_independent_runs_required');
  if (
    new Set(runs.map((r) => r.runId)).size !== runs.length ||
    new Set(runs.map((r) => r.workspaceId)).size !== runs.length
  )
    blockers.push('duplicate_run_or_workspace');
  if (
    new Set(summaries.map((s) => `${s.scenario}:${s.configuration}`)).size !== 1
  )
    blockers.push('inconsistent_scenario_or_configuration');
  const requestIds = runs.flatMap(
    (run) => run.gateway?.roots.map((root) => root.requestId) ?? [],
  );
  if (new Set(requestIds).size !== requestIds.length)
    blockers.push('duplicate_gateway_root');
  if (summaries.some((s) => !s.toolSurface)) blockers.push('tool_surface');
  if (summaries.some((s) => !s.applicationSpansComplete))
    blockers.push('application_span_or_redaction');
  if (
    summaries.some(
      (s) => s.evidence !== 'verified' || s.connection === 'unknown',
    )
  )
    blockers.push('missing_gateway_evidence');
  if (
    summaries.some(
      (s) =>
        s.relationCommits !== 1 ||
        s.equivalentInvalidRetries > 1 ||
        s.manualInterventions !== 0 ||
        s.failures !== 0,
    )
  )
    blockers.push('relation_write_or_run_failure');
  const thresholds = {
    inputMedian: 16_000,
    compactionShare: 0.05,
    finalQuestionsGatewayMs: 60_000,
    gatewayMs: 30 * 60_000,
  } as const;
  const metrics = Object.entries(thresholds).map(([field, maximum]) => {
    const values = summaries.map((s) => s[field as keyof typeof thresholds]);
    const numbers = values.filter((value): value is number => value !== null);
    const value =
      numbers.length === runs.length && runs.length ? median(numbers) : null;
    if (value !== null && value > maximum) blockers.push(field);
    return {
      field,
      median: value,
      worst: numbers.length ? Math.max(...numbers) : null,
      maximum,
    };
  });
  let slowestRun: number | null = null;
  let slowestTime = -1;
  for (const [index, row] of summaries.entries()) {
    if (row.gatewayMs === null || row.gatewayMs <= slowestTime) continue;
    slowestRun = index;
    slowestTime = row.gatewayMs;
  }
  return {
    passed: blockers.length === 0,
    blockers,
    metrics,
    slowestRun,
    runs: summaries,
  };
}
