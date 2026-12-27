import { isEvidenceEntity } from '@evidence/schema';
import type { DomainModelDocument } from '@evidence/schema';
import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import type { CaseChecks } from './caseChecks.js';
import { receiptConversionIssues } from './receiptConversion.js';
import { receiptRecovery, receiptScopeMatches } from './receiptRecovery.js';
import type { SensorEvidence } from './sensorEvidence.js';
import {
  object,
  parseResult,
  type IsWrite,
  type ToolCall,
  type ToolEvents,
} from './sensorToolTrace.js';

type EvidenceTraceInput = {
  beforeDocument: DomainModelDocument;
  finalDocument: DomainModelDocument;
  toolCalls: ToolEvents;
  turnCount: number;
};

export function evidenceTraceIssues(
  { beforeDocument, finalDocument, toolCalls, turnCount }: EvidenceTraceInput,
  writes: readonly ToolCall[],
  expected: NonNullable<CaseChecks['evidenceTrace']>,
): string[] {
  const graphWrites = expected.allowStoryRehearsalRepair
    ? writes.filter(({ name }) => name !== 'upsert_stories')
    : writes;
  const [call] = graphWrites;
  if (
    graphWrites.length !== 1 ||
    call?.name !== 'trace_evidence' ||
    turnCount !== 1
  )
    return ['expected one trace_evidence write in one turn'];
  const result = toolCalls.find(
    (event) =>
      event.sessionUpdate === 'tool_call_update' &&
      event.toolCallId === call.toolCallId &&
      event.status === 'completed',
  );
  const output = parseResult(result?.rawOutput);
  if (
    !object(output) ||
    output.success !== true ||
    !Array.isArray(output.createdIds)
  )
    return ['trace_evidence did not commit'];

  const created = new Set(output.createdIds);
  const find = (key: string) =>
    finalDocument.entities.find((entity) => entity.key === key);
  const anchor = find(expected.anchorKey);
  const role = find(expected.roleKey);
  const supporting = find(expected.supportingKey);
  const original = beforeDocument.entities.find(
    ({ key }) => key === expected.anchorKey,
  );
  if (
    !isEvidenceEntity(anchor) ||
    anchor.id !== original?.id ||
    !object(call.rawInput) ||
    (call.rawInput.anchorEvidenceRef !== anchor.key &&
      call.rawInput.anchorEvidenceRef !== anchor.id)
  )
    return [`expected existing anchor ${expected.anchorKey}`];
  if (
    role?.category !== 'role' ||
    role.kind !== 'third_party' ||
    !created.has(role.id) ||
    supporting?.category !== 'evidence' ||
    supporting.kind !== 'other_evidence' ||
    !created.has(supporting.id)
  )
    return [
      'boundary role and supporting evidence must be created in the trace',
    ];

  const references = (from: string, to: string) =>
    finalDocument.relationships.some(
      (edge) =>
        edge.kind === 'references' &&
        edge.sourceRef === from &&
        edge.targetRef === to &&
        created.has(edge.id),
    );
  const source = (entity: typeof anchor, field: string) =>
    entity.attributes?.find(({ name }) => name === field)?.source;
  const capability = source(supporting, expected.supportingField);
  const reference = source(anchor, expected.referenceField);
  const derived = anchor.attributes?.find(
    ({ name }) => name === expected.derivedField,
  );
  const rule = finalDocument.rules.find(
    ({ id }) => id === derived?.derivedByRuleRef,
  );
  const issues: string[] = [];
  if (
    !references(anchor.id, supporting.id) ||
    !references(supporting.id, role.id)
  )
    issues.push(
      'expected references from anchor to supporting evidence and from supporting evidence to the boundary role',
    );
  if (
    capability?.kind !== 'capability-output' ||
    capability.roleRef !== role.id
  )
    issues.push(
      'expected the supporting field to come from the boundary capability',
    );
  if (
    reference?.kind !== 'reference' ||
    reference.entityRef !== supporting.id ||
    reference.attribute !== expected.supportingField
  )
    issues.push('expected the anchor field to reference the supporting field');
  if (
    rule?.kind !== 'derivation' ||
    !created.has(rule.id) ||
    rule.target?.entityRef !== anchor.id ||
    rule.target.attribute !== expected.derivedField
  )
    issues.push(
      'expected a derivation for the anchor field created in the trace',
    );
  return issues;
}

export function gradeReceiptRecovery(
  metadata: EvidenceMetadata,
  checks: Pick<CaseChecks, 'receiptRecovery'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  const recovery = checks.receiptRecovery
    ? receiptRecovery(metadata)
    : undefined;
  if (recovery) {
    failures.push(
      ...recovery.issues.map((issue) => 'receiptRecovery: ' + issue),
    );
    record('receiptRecovery', 'toolCalls');
  }
  return recovery;
}

export function gradeEvidenceTrace(
  metadata: EvidenceMetadata,
  calls: readonly ToolCall[],
  isWrite: IsWrite,
  checks: Pick<CaseChecks, 'evidenceTrace'>,
  recovery: { rejected: ReadonlySet<string> } | undefined,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  const { beforeDocument, finalDocument, toolCalls, turnEnds } = metadata;
  if (checks.evidenceTrace) {
    failures.push(
      ...evidenceTraceIssues(
        {
          beforeDocument,
          finalDocument,
          toolCalls,
          turnCount: turnEnds.length,
        },
        calls.filter(
          (call) => isWrite(call) && !recovery?.rejected.has(call.toolCallId),
        ),
        checks.evidenceTrace,
      ).map((issue) => `evidenceTrace: ${issue}`),
    );
    if (recovery) {
      if (!receiptScopeMatches(metadata, checks.evidenceTrace))
        failures.push(
          'evidenceTrace: changes outside the requested reconciliation',
        );
      failures.push(
        ...receiptConversionIssues(finalDocument, checks.evidenceTrace).map(
          (issue) => 'evidenceTrace: ' + issue,
        ),
      );
    }
    record('evidenceTrace', 'toolCalls');
  }
}
