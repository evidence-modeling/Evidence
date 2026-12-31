import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import type { CaseChecks } from './caseChecks.js';
import { firstDraftFindings } from './firstDraftQuality.js';
import { gradeDirectSave, gradeDraftReview } from './draftRestoration.js';
import { gradeRunBudgets, gradeTurnBudgets } from './sensorBudgetRules.js';
import {
  gradeContractNotice,
  gradeDocumentGuards,
  gradeEntityChanges,
  gradeEntityIdentity,
  gradeEntityNotes,
} from './sensorDocumentRules.js';
import { createSensorEvidence } from './sensorEvidence.js';
import {
  gradeCompletedFulfillmentPair,
  gradeFulfillment,
} from './sensorFulfillmentRules.js';
import {
  gradeNativeSensorReport,
  gradeStoryReviewEvidence,
  gradeStoryRevision,
} from './sensorStoryRules.js';
import {
  gradeApiStageGate,
  gradeFullSensorRun,
  gradeGrowthTools,
  gradeInitialReads,
  gradeToolContract,
  gradeToolHealth,
  gradeWriteTrajectory,
} from './sensorToolRules.js';
import type { ToolCall } from './sensorToolTrace.js';
import {
  gradeEvidenceTrace,
  gradeReceiptRecovery,
} from './sensorTraceRules.js';
import { gradeTurnSnapshots } from './sensorTurnRules.js';
import { stagedIssues } from './stagedAssertions.js';
import { draftExpectation, storyBoundaryFindings } from './storyBoundary.js';

export type { CaseChecks } from './caseChecks.js';

export function gradeSensors(
  metadata: EvidenceMetadata,
  checks: CaseChecks,
  uncachedTokens: number | undefined,
) {
  const evidence = createSensorEvidence();
  const { failures, evidenceChecks, record, recordFindings } = evidence;
  const {
    toolCalls: events,
    turnEnds,
    writeTools,
    beforeDocument,
    finalDocument,
    sensorOutcome,
  } = metadata;
  const historicalQuotas = !metadata.modeling && metadata.protocolVersion !== 3;
  const calls = events.filter((e) => e.sessionUpdate === 'tool_call');
  const writes = new Set(writeTools);
  const isWrite = (call: ToolCall) => writes.has(call.name ?? call.title);

  // Keep report entries and their failure reasons in the original grading order.
  const draft =
    checks.storyBoundary &&
    draftExpectation(beforeDocument, finalDocument, checks.storyBoundary);
  gradeNativeSensorReport(
    finalDocument,
    sensorOutcome,
    checks,
    evidence,
    draft?.frontier,
  );
  gradeInitialReads(events, isWrite, checks, evidence);
  if (checks.directSave) gradeDirectSave(metadata, evidence, draft?.code);
  if (checks.storyBoundary)
    recordFindings(
      'storyBoundary',
      'finalDocument',
      storyBoundaryFindings(
        beforeDocument,
        finalDocument,
        checks.storyBoundary,
      ),
    );
  if (checks.draftReview)
    gradeDraftReview(
      beforeDocument,
      finalDocument,
      checks.draftReview,
      checks.firstComposition?.minStories,
      evidence,
    );
  if (checks.firstDraftQuality) {
    for (const { checkId, path, findings } of firstDraftFindings(
      beforeDocument,
      finalDocument,
      checks.firstDraftQuality,
    ))
      recordFindings(checkId, path, findings);
  }
  gradeToolContract(events, calls, checks, evidence);
  gradeTurnSnapshots(metadata, isWrite, checks, evidence);
  if (checks.staged) {
    failures.push(
      ...stagedIssues(beforeDocument, finalDocument, checks.staged),
    );
    record('staged', 'finalDocument');
  }
  gradeApiStageGate(events, isWrite, checks, evidence);
  gradeWriteTrajectory(
    events,
    calls,
    turnEnds,
    isWrite,
    checks,
    evidence,
    metadata.directSave?.settlementReceipts,
  );
  gradeEntityIdentity(beforeDocument, finalDocument, checks, evidence);
  gradeContractNotice(metadata, isWrite, checks, evidence);
  gradeEntityChanges(beforeDocument, finalDocument, events, checks, evidence);
  gradeCompletedFulfillmentPair(
    beforeDocument,
    finalDocument,
    checks,
    evidence,
  );
  gradeDocumentGuards(beforeDocument, finalDocument, checks, evidence);
  gradeStoryReviewEvidence(beforeDocument, finalDocument, checks, evidence);
  gradeFullSensorRun(events, calls, checks, evidence);
  gradeStoryRevision(
    beforeDocument,
    finalDocument,
    checks,
    evidence,
    checks.directSave === true,
  );
  gradeFulfillment(finalDocument, checks, evidence);
  gradeEntityNotes(finalDocument, checks, evidence);
  if (historicalQuotas)
    gradeTurnBudgets(metadata.draftMetrics, checks, evidence);
  gradeToolHealth(events, checks, evidence);
  const recovery = gradeReceiptRecovery(metadata, checks, evidence);
  gradeGrowthTools(metadata, calls, checks, evidence);
  gradeEvidenceTrace(metadata, calls, isWrite, checks, recovery, evidence);
  if (historicalQuotas)
    gradeRunBudgets(calls.length, uncachedTokens, checks, evidence);

  return {
    pass: failures.length === 0,
    score: failures.length === 0 ? 1 : 0,
    metadata: {
      evidenceChecks,
      ...(recovery && {
        toolRecovery: {
          recoveredFailures: failures.length ? 0 : recovery.failures,
        },
      }),
    },
    reason:
      failures.join('; ') ||
      (draft
        ? 'Saved draft; rehearsal incomplete: ' + draft.code
        : historicalQuotas
          ? 'Native sensors, tool trajectory and budgets passed'
          : 'Native sensors and tool trajectory passed'),
  };
}
