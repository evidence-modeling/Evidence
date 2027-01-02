import { sourceCreate } from './sourceSteps.js';
import { isDeepStrictEqual } from 'node:util';
import { evaluateScenario } from '@evidence/fulfillment';
import {
  createDomainGraph,
  indexStoryReview,
  isEvidenceCreation,
  projectDisputeEvidenceChain,
  resolveStoryTraces,
  selectStoryPlans,
  type DomainGraph,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import { acceptanceReviewFindings } from './acceptanceReview.js';
import type { CaseChecks } from './caseChecks.js';
import { providerExtensionIssues } from './providerExtension.js';
import { revisionLimitFinding } from './revisionLimit.js';
import type { SensorEvidence } from './sensorEvidence.js';

export function pendingDecision(
  document: DomainModelDocument,
  requirement: NonNullable<CaseChecks['decisionReview']>,
) {
  const review = indexStoryReview(document);
  const step = requirement.step;
  return document.assumptions?.some(
    (item) =>
      item.status === 'ai_assumed' &&
      (requirement.id === undefined || item.id === requirement.id) &&
      (requirement.impact === undefined ||
        item.impact === requirement.impact) &&
      (!requirement.alternative ||
        item.alternatives.some(
          ({ label, businessEffect }) =>
            label.trim() &&
            label.trim() !== item.currentChoice.trim() &&
            businessEffect.trim(),
        )) &&
      (!step ||
        item.targetRefs.some(
          (target) =>
            target.stepId &&
            review.target(target.storyId, target.stepId) &&
            (step === true ||
              (step.storyId === target.storyId &&
                review.target(step.storyId, step.stepId)?.instanceId ===
                  review.target(target.storyId, target.stepId)?.instanceId)),
        )),
  );
}

export function reviewableTrace(
  { steps }: FlowScenarioTrace,
  graph: DomainGraph | undefined,
  requireSimulation: boolean,
) {
  const byRef = new Map(
    steps.map((step) => [step.ref, Date.parse(step.asOf ?? '')]),
  );
  return (
    steps.length >= 2 &&
    steps.length <= 14 &&
    steps.some(({ values, entityId }) =>
      graph
        ? graph
            .attributesOf(entityId)
            .some(
              ({ name, timeRole }) =>
                !timeRole &&
                name !== 'id' &&
                values[name] != null &&
                String(values[name]).trim() !== '',
            )
        : Object.keys(values).length > 0,
    ) &&
    steps.every(({ ref, basedOn, narration, provenance }) => {
      const date = byRef.get(ref) ?? NaN;
      return (
        Number.isFinite(date) &&
        !!narration?.trim() &&
        (!requireSimulation || provenance === 'simulation') &&
        basedOn.every(
          (parent) => !byRef.has(parent) || byRef.get(parent)! <= date,
        )
      );
    })
  );
}

export function storyIssues(
  beforeDocument: DomainModelDocument,
  finalDocument: DomainModelDocument,
  checks: Pick<CaseChecks, 'firstStory' | 'firstComposition'>,
  requireSimulation = false,
) {
  const failures: string[] = [];
  if (checks.firstStory || checks.firstComposition) {
    const known = new Set(beforeDocument.stories.map(({ id }) => id));
    const traces = resolveStoryTraces(finalDocument).filter(
      ({ flowId, fragment }) => !known.has(flowId) && !fragment,
    );
    const storyCheck = checks.firstStory;
    const graph =
      storyCheck?.requireBusinessData ||
      (requireSimulation && checks.firstComposition)
        ? createDomainGraph(finalDocument)
        : undefined;
    if (
      storyCheck &&
      !traces.some((trace) => {
        if (
          trace.composed ||
          trace.kind !== 'primary' ||
          !reviewableTrace(
            trace,
            storyCheck.requireBusinessData ? graph : undefined,
            requireSimulation,
          )
        )
          return false;
        const labels = trace.steps.map(({ entityLabel }) => entityLabel);
        const indexes = (storyCheck.orderedReceipts ?? []).map((label) =>
          labels.indexOf(label),
        );
        return (
          indexes.every(
            (index, i) => index >= 0 && (i === 0 || index > indexes[i - 1]!),
          ) &&
          !storyCheck.excludedReceipts?.some((label) => labels.includes(label))
        );
      })
    )
      failures.push(
        'firstStory: expected an authored mainline with coherent rehearsal data and narration',
      );
    if (
      checks.firstComposition &&
      !traces.some(
        (trace) =>
          trace.composed &&
          reviewableTrace(
            trace,
            requireSimulation ? graph : undefined,
            requireSimulation,
          ) &&
          new Set(trace.steps.map(({ storyId }) => storyId)).size >=
            checks.firstComposition!.minStories,
      )
    )
      failures.push(
        'firstComposition: expected a composed story with coherent rehearsal data and narration',
      );
  }
  return failures;
}

export function gradeNativeSensorReport(
  finalDocument: DomainModelDocument,
  sensorOutcome: EvidenceMetadata['sensorOutcome'],
  checks: Pick<
    CaseChecks,
    'expectedStoryBlocker' | 'expectedAssertionConflict' | 'revisedStorySteps'
  >,
  evidence: SensorEvidence,
  draftFrontier?: { ref: string; message: string },
) {
  const { failures, record } = evidence;
  const blocks = sensorOutcome.report.issues.filter(
    ({ severity }) => severity === 'block',
  );
  const expected = checks.expectedStoryBlocker;
  const matchesExpected = (issue: (typeof blocks)[number]) =>
    expected !== undefined &&
    issue.code === 'STORY_ACCEPTANCE_FRONTIER' &&
    issue.issueId.endsWith(`:${expected}`);
  if (expected && !blocks.some(matchesExpected))
    failures.push(`expectedStoryBlocker: ${expected}`);
  const unexpected = blocks.filter((issue) => {
    if (matchesExpected(issue)) return false;
    if (
      draftFrontier &&
      issue.code === 'STORY_ACCEPTANCE_FRONTIER' &&
      issue.issueId.endsWith(':' + draftFrontier.ref) &&
      issue.message === draftFrontier.message
    )
      return false;
    const ref = checks.expectedAssertionConflict;
    const field = checks.revisedStorySteps?.find(
      (s) => s.assertion && s.storyId + '#' + s.stepId === ref,
    )?.field;
    return !(
      ref &&
      field &&
      issue.code === 'STORY_ACCEPTANCE_FRONTIER' &&
      issue.issueId.endsWith(':' + ref) &&
      issue.message ===
        ref + ": conflicting assertion '$[" + JSON.stringify(field) + "]'"
    );
  });
  if (checks.expectedAssertionConflict) {
    const ref = checks.expectedAssertionConflict;
    const revision = checks.revisedStorySteps?.find(
      (s) => s.assertion && s.storyId + '#' + s.stepId === ref,
    );
    const field = revision?.field;
    try {
      const replay =
        revision && evaluateScenario(finalDocument, revision.storyId);
      const step = replay?.find((s) => s.ref === ref);
      if (
        !field ||
        !step ||
        !Object.hasOwn(step.values, field) ||
        step.values[field] === revision.value ||
        replay?.some((s) => s.status >= 400) ||
        !isDeepStrictEqual(
          replay?.flatMap((s) => s.gaps),
          step.gaps,
        ) ||
        step.gaps.length !== 1 ||
        !['$.' + field, '$[' + JSON.stringify(field) + ']'].some((path) =>
          step.gaps[0]?.startsWith(path + ' '),
        )
      )
        failures.push('expectedAssertionConflict: ' + ref);
    } catch {
      failures.push('cannot replay ' + ref);
    }
  }
  if (unexpected.length)
    failures.push(
      `zeroSensorBlocks: ${unexpected.map((i) => i.code).join(', ')}`,
    );
  record('nativeSensors', 'sensorOutcome/report');
}

export function gradeStoryReviewEvidence(
  beforeDocument: DomainModelDocument,
  finalDocument: DomainModelDocument,
  checks: Pick<
    CaseChecks,
    | 'decisionReview'
    | 'reviewEvidence'
    | 'disputePlayback'
    | 'variationOf'
    | 'staged'
  >,
  evidence: SensorEvidence,
) {
  const { failures, record, recordFindings } = evidence;
  if (
    checks.decisionReview &&
    !pendingDecision(finalDocument, checks.decisionReview)
  )
    failures.push('decisionReview: missing the required pending choice');
  if (checks.decisionReview)
    record('decisionReview', 'finalDocument/assumptions', 'missing');
  if (checks.reviewEvidence) {
    try {
      recordFindings(
        'reviewEvidence',
        'finalDocument/disputes',
        acceptanceReviewFindings(finalDocument).map((item) => ({
          ...item,
          reason: 'reviewEvidence: ' + item.reason,
        })),
      );
    } catch (error) {
      failures.push('reviewEvidence: unresolved story ' + String(error));
      record('reviewEvidence', 'finalDocument/disputes', 'missing');
    }
  }
  if (checks.disputePlayback) {
    const review = indexStoryReview(finalDocument);
    if (
      !(finalDocument.disputes ?? []).some(
        (item) =>
          /\d/u.test(item.claim) &&
          projectDisputeEvidenceChain(review, item).some(
            ({ status }) => status === 'supported',
          ),
      )
    )
      failures.push(
        'disputePlayback: expected a concrete claim and supporting receipt value',
      );
  }
  if (checks.disputePlayback)
    record('disputePlayback', 'finalDocument/disputes', 'missing');
  if (checks.variationOf) {
    const issues: string[] = [];
    const source = beforeDocument.stories.find(
      ({ id }) => id === checks.variationOf,
    );
    if (
      !source ||
      !isDeepStrictEqual(
        source,
        finalDocument.stories.find(({ id }) => id === source.id),
      )
    )
      issues.push('variationOf: original story must remain unchanged');
    if (
      !selectStoryPlans(finalDocument).some(
        ({ source, rows }) =>
          !beforeDocument.stories.some((item) => item.id === source.id) &&
          source.tags?.includes(`variation:${checks.variationOf}`) &&
          rows.some(
            ({ step }) => 'objectRef' in step || isEvidenceCreation(step),
          ),
      )
    )
      issues.push(
        'variationOf: expected a new short story linked to the source',
      );
    if (checks.staged?.proofProvider?.variationOf === checks.variationOf) {
      try {
        issues.push(
          ...providerExtensionIssues(
            beforeDocument,
            finalDocument,
            checks.variationOf,
            checks.staged.proofProvider.anchorKey,
          ),
        );
      } catch {
        issues.push('variationOf: inconclusive probe during provider replay');
      }
    } else if (
      !(['entities', 'relationships', 'rules'] as const).every((key) =>
        isDeepStrictEqual(beforeDocument[key], finalDocument[key]),
      )
    )
      issues.push('variationOf: an example must not alter the model graph');
    failures.push(...issues);
    record(
      'variationOf',
      'finalDocument',
      issues.every((issue) =>
        issue.startsWith('variationOf: inconclusive probe'),
      )
        ? 'uncertain'
        : 'fail',
    );
  }
}

export function gradeStoryRevision(
  beforeDocument: DomainModelDocument,
  finalDocument: DomainModelDocument,
  checks: Pick<
    CaseChecks,
    | 'firstStory'
    | 'firstComposition'
    | 'revisedStorySteps'
    | 'expectedAssertionConflict'
    | 'revisionLimit'
  >,
  evidence: SensorEvidence,
  requireSimulation = false,
) {
  const { failures, record } = evidence;
  failures.push(
    ...storyIssues(beforeDocument, finalDocument, checks, requireSimulation),
  );
  if (checks.firstStory || checks.firstComposition)
    record('storyReview', 'finalDocument', 'missing');
  if (checks.revisedStorySteps?.length) {
    const index = indexStoryReview(finalDocument);
    const allowed = structuredClone(beforeDocument);
    for (const {
      storyId,
      stepId,
      field,
      value,
      assertion,
      narrationIncludes,
    } of checks.revisedStorySteps) {
      const step = index.fact(storyId, stepId)?.step;
      if (
        checks.expectedAssertionConflict &&
        step &&
        field &&
        value !== undefined
      ) {
        const story = allowed.stories.find((s) => s.id === storyId);
        const prior = story && sourceCreate(story, stepId);
        if (prior) {
          prior.narration = step.narration;
          if (assertion) {
            const path = Object.hasOwn(step.expect ?? {}, '$.' + field)
              ? '$.' + field
              : '$[' + JSON.stringify(field) + ']';
            prior.expect = { ...prior.expect, [path]: value };
          } else prior.values = { ...prior.values, [field]: value };
        }
      }
      const sample =
        field &&
        (assertion
          ? (step?.expect?.[`$[${JSON.stringify(field)}]`] ??
            step?.expect?.[`$.${field}`])
          : index.sampleValue(storyId, stepId, field));
      if (
        !step?.narration?.includes(narrationIncludes) ||
        (field && sample !== value)
      )
        failures.push(`revisedStorySteps: ${storyId}#${stepId}`);
    }
    if (
      checks.expectedAssertionConflict &&
      !isDeepStrictEqual(allowed, finalDocument)
    )
      failures.push(
        'revisedStorySteps: changed data beyond the reviewed fields',
      );
  }
  if (checks.revisedStorySteps)
    record('revisedStorySteps', 'finalDocument/stories');
  if (checks.revisionLimit) {
    try {
      const violation = revisionLimitFinding(finalDocument);
      if (violation) failures.push(violation);
      record('revisionLimit', 'finalDocument');
    } catch (error) {
      failures.push(String(error));
      record('revisionLimit', 'finalDocument', 'uncertain');
    }
  }
}
