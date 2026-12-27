import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import type { CaseChecks } from './caseChecks.js';
import type { SensorEvidence } from './sensorEvidence.js';
import { fulfillmentTopologyIssues } from './sensorFulfillmentRules.js';
import { pendingDecision, storyIssues } from './sensorStoryRules.js';
import { toolIssues } from './sensorToolRules.js';
import type { IsWrite } from './sensorToolTrace.js';
import { evidenceTraceIssues } from './sensorTraceRules.js';
import { stagedIssues } from './stagedAssertions.js';

export function gradeTurnSnapshots(
  metadata: Pick<
    EvidenceMetadata,
    'beforeDocument' | 'turnSnapshots' | 'toolCalls' | 'turnEnds'
  >,
  isWrite: IsWrite,
  checks: Pick<CaseChecks, 'perTurnChecks'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  const {
    beforeDocument,
    turnSnapshots,
    toolCalls: events,
    turnEnds,
  } = metadata;
  for (const check of checks.perTurnChecks ?? []) {
    const {
      turn,
      maxUnexpectedBlockers,
      allowedBlockerCodes,
      fulfillmentTopology,
    } = check;
    const snapshot = turnSnapshots?.find((item) => item.turn === turn);
    const end = turnEnds[turn - 1];
    const start = turn === 1 ? 0 : turnEnds[turn - 2];
    const prefix = `perTurnChecks turn ${turn}: `;
    if (!snapshot || end === undefined || start === undefined) {
      failures.push(`${prefix}missing snapshot or tool boundary`);
      continue;
    }
    const trace = events.slice(start, end);
    const calls = trace.filter((event) => event.sessionUpdate === 'tool_call');
    const issues = toolIssues(trace, check, calls);
    const prior =
      turn === 1
        ? beforeDocument
        : turnSnapshots.find((item) => item.turn === turn - 1)?.document;
    if (!prior) {
      failures.push(`${prefix}missing previous snapshot`);
      continue;
    }
    issues.push(...storyIssues(prior, snapshot.document, check));
    if (
      check.openAssumptionId &&
      !pendingDecision(snapshot.document, { id: check.openAssumptionId })
    )
      issues.push(`openAssumptionId: ${check.openAssumptionId}`);
    if (
      check.decisionReview &&
      !pendingDecision(snapshot.document, check.decisionReview)
    )
      issues.push('decisionReview: missing the required pending choice');
    if (check.staged)
      issues.push(...stagedIssues(prior, snapshot.document, check.staged));
    if (check.evidenceTrace)
      issues.push(
        ...evidenceTraceIssues(
          {
            beforeDocument: prior,
            finalDocument: snapshot.document,
            toolCalls: trace,
            turnCount: 1,
          },
          calls.filter(isWrite),
          check.evidenceTrace,
        ).map((issue) => `evidenceTrace: ${issue}`),
      );
    if (maxUnexpectedBlockers !== undefined) {
      const unexpected = snapshot.blockerCodes.filter(
        (code) => !allowedBlockerCodes?.includes(code),
      );
      if (unexpected.length > maxUnexpectedBlockers)
        issues.push(
          `maxUnexpectedBlockers: ${unexpected.length} > ${maxUnexpectedBlockers} (${unexpected.join(', ')})`,
        );
    }
    if (fulfillmentTopology)
      issues.push(
        ...fulfillmentTopologyIssues(
          snapshot.document,
          fulfillmentTopology,
        ).map((issue) => `fulfillmentTopology: ${issue}`),
      );
    failures.push(...issues.map((issue) => prefix + issue));
  }
  if (checks.perTurnChecks) record('perTurnChecks', 'turnSnapshots');
}
