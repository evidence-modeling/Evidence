import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import { defaultMaxToolCalls, type CaseChecks } from './caseChecks.js';
import type { SensorEvidence } from './sensorEvidence.js';

export function gradeTurnBudgets(
  metrics: EvidenceMetadata['draftMetrics'],
  checks: Pick<
    CaseChecks,
    'maxLlmTurns' | 'maxLatencyMs' | 'maxFirstInputTokens'
  >,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  for (const [name, actual, limit] of [
    ['llm_turns', metrics?.llmTurns, checks.maxLlmTurns],
    ['latency_ms', metrics?.latencyMs, checks.maxLatencyMs],
    [
      'first_input_tokens',
      metrics?.firstInputTokens,
      checks.maxFirstInputTokens,
    ],
  ] as const) {
    if (limit !== undefined && (actual === undefined || actual > limit))
      failures.push(`${name}: ${actual ?? 'missing'} > ${limit}`);
  }
  record('turnBudgets', 'draftMetrics');
}

export function gradeRunBudgets(
  callCount: number,
  uncachedTokens: number | undefined,
  checks: Pick<CaseChecks, 'maxToolCalls' | 'maxTotalTokens'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  if (callCount > (checks.maxToolCalls ?? defaultMaxToolCalls))
    failures.push(`maxToolCalls: ${callCount}`);
  record('maxToolCalls', 'toolCalls');
  const missingTokenUsage =
    uncachedTokens === undefined ||
    !Number.isFinite(uncachedTokens) ||
    uncachedTokens < 0;
  if (missingTokenUsage) failures.push('maxTotalTokens: missing');
  else if (uncachedTokens > (checks.maxTotalTokens ?? 200000))
    failures.push(`maxTotalTokens: ${uncachedTokens} uncached`);
  record(
    'maxTotalTokens',
    '../tokenUsage',
    missingTokenUsage ? 'missing' : 'fail',
  );
}
