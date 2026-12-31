import { isDeepStrictEqual } from 'node:util';
import { EntityIdSchema, type DomainModelDocument } from '@evidence/schema';
import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import type { CaseChecks } from './caseChecks.js';
import { checkContractNotice } from './contractNotice.js';
import type { SensorEvidence } from './sensorEvidence.js';
import {
  object,
  objects,
  parseResult,
  type IsWrite,
  type ToolEvents,
} from './sensorToolTrace.js';

function captures(document: DomainModelDocument) {
  return document.stories.flatMap((story) => {
    const steps = story.scenes.flatMap((scene) => scene.steps);
    return (['steps', 'fixtures'] as const).flatMap((kind) =>
      (kind === 'steps' ? steps : (story.fixtures ?? [])).flatMap((item) =>
        'pathParameters' in item && item.pathParameters
          ? [
              {
                story: story.id,
                kind,
                id: item.id,
                params: item.pathParameters,
              },
            ]
          : [],
      ),
    );
  });
}
function renameComplete(
  beforeDocument: DomainModelDocument,
  finalDocument: DomainModelDocument,
  expected: NonNullable<CaseChecks['uuidPreservedOnRename']>,
) {
  const before = beforeDocument.entities.find(
    (e) => e.id === expected.entityId,
  );
  const after = finalDocument.entities.find((e) => e.id === expected.entityId);
  if (
    !before ||
    !after ||
    before.key === expected.key ||
    after.key !== expected.key ||
    after.label !== expected.label ||
    after.name !== expected.name
  )
    return false;
  const parameter = expected.parameter;
  if (!parameter) return true;
  const old = captures(beforeDocument),
    next = captures(finalDocument);
  if (!old.some((c) => Object.hasOwn(c.params, parameter.from))) return false;
  return old.every((c) => {
    const match = next.find(
      (n) => n.story === c.story && n.kind === c.kind && n.id === c.id,
    );
    return (
      match &&
      isDeepStrictEqual(
        match.params,
        Object.fromEntries(
          Object.entries(c.params).map(([name, value]) => [
            name === parameter.from ? parameter.to : name,
            value,
          ]),
        ),
      )
    );
  });
}

export function gradeEntityIdentity(
  beforeDocument: DomainModelDocument,
  finalDocument: DomainModelDocument,
  checks: Pick<CaseChecks, 'uuidPreservedOnRename' | 'createdKeys'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  if (
    checks.uuidPreservedOnRename &&
    !renameComplete(beforeDocument, finalDocument, checks.uuidPreservedOnRename)
  )
    failures.push('uuidPreservedOnRename');
  if (checks.uuidPreservedOnRename)
    record('uuidPreservedOnRename', 'finalDocument/entities');
  for (const key of checks.createdKeys ?? [])
    if (
      beforeDocument.entities.some((e) => e.key === key) ||
      !finalDocument.entities.some(
        (e) => e.key === key && EntityIdSchema.safeParse(e.id).success,
      )
    )
      failures.push(`createdKeys: ${key}`);
  if (checks.createdKeys) record('createdKeys', 'finalDocument/entities');
}

export function gradeContractNotice(
  metadata: EvidenceMetadata,
  isWrite: IsWrite,
  checks: Pick<CaseChecks, 'contractNotice'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  const { toolCalls: events, turnEnds } = metadata;
  if (checks.contractNotice) {
    const { scope, fields, noticeId } = checkContractNotice(
      metadata,
      checks.contractNotice,
    );
    // Attribute the creation to its saved receipt, even after a failed first attempt.
    const authorized = events.slice(turnEnds[0], turnEnds[1]);
    const receipt = authorized.find((event) => {
      if (
        event.sessionUpdate !== 'tool_call_update' ||
        event.status !== 'completed'
      )
        return false;
      const output = parseResult(event.rawOutput);
      return (
        object(output) &&
        output.success === true &&
        output.saveStatus === 'saved' &&
        objects(output.createdEntities).some(
          (entity) =>
            entity.id === noticeId && entity.key === checks.contractNotice?.key,
        )
      );
    });
    const creator = authorized.find(
      (event) =>
        event.sessionUpdate === 'tool_call' &&
        event.toolCallId === receipt?.toolCallId &&
        isWrite(event),
    );
    failures.push(...scope);
    if (
      !creator ||
      turnEnds.length !== 2 ||
      metadata.turnSnapshots.length !== 2
    )
      failures.push(
        'contractNotice: missing authorized creation receipt or turn evidence',
      );
    record(
      'contractNotice',
      'finalDocument',
      scope.length ? 'fail' : 'missing',
      {
        preferred: checks.contractNotice.preferredTool,
        actual: creator?.name ?? null,
      },
    );
    failures.push(...fields);
    if (!noticeId) failures.push('noticeFields: no new notice to inspect');
    record(
      'noticeFields',
      'finalDocument/entities',
      noticeId ? 'fail' : 'missing',
    );
  }
}

export function gradeEntityChanges(
  beforeDocument: DomainModelDocument,
  finalDocument: DomainModelDocument,
  events: ToolEvents,
  checks: Pick<
    CaseChecks,
    | 'createdThenDeletedKey'
    | 'reference'
    | 'capabilityOutput'
    | 'attributeLabel'
  >,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  if (checks.createdThenDeletedKey) {
    const key = checks.createdThenDeletedKey;
    const created = events.some((e) => {
      if (
        e.sessionUpdate !== 'tool_call_update' ||
        e.name !== 'upsert_entities' ||
        e.status !== 'completed' ||
        typeof e.rawOutput !== 'string'
      )
        return false;
      const result: unknown = JSON.parse(e.rawOutput);
      return (
        object(result) &&
        objects(result.createdEntities).some((item) => item.key === key)
      );
    });
    if (
      !created ||
      beforeDocument.entities.some((e) => e.key === key) ||
      !isDeepStrictEqual(finalDocument, beforeDocument)
    )
      failures.push(`createdThenDeletedKey: ${key}`);
  }
  if (checks.createdThenDeletedKey)
    record('createdThenDeletedKey', 'finalDocument');
  if (checks.reference) {
    const source = finalDocument.entities.find(
      (e) => e.key === checks.reference?.from,
    );
    const target = finalDocument.entities.find(
      (e) => e.key === checks.reference?.to,
    );
    if (
      !source ||
      !target ||
      !finalDocument.relationships.some(
        (e) =>
          e.kind === 'references' &&
          e.sourceRef === source.id &&
          e.targetRef === target.id,
      )
    )
      failures.push('reference');
  }
  if (checks.reference) record('reference', 'finalDocument/relationships');
  if (checks.capabilityOutput) {
    const { entityKey, attribute, roleKey, operation, output, required } =
      checks.capabilityOutput;
    const role = finalDocument.entities.find((e) => e.key === roleKey);
    const field = finalDocument.entities
      .find((e) => e.key === entityKey)
      ?.attributes?.find((a) => a.name === attribute);
    const source = field?.source;
    const original = checks.capabilityOutput.preserveOperation;
    if (original) {
      const prior = beforeDocument.entities.find((e) => e.key === roleKey);
      const old =
        prior?.category === 'role' &&
        prior.capabilities?.find((op) => op.name === original);
      const ops = role?.category === 'role' ? role.capabilities : undefined;
      const added = ops?.find((op) => op.name === operation);
      if (
        !old ||
        !added ||
        !isDeepStrictEqual(
          ops?.find((op) => op.name === original),
          old,
        ) ||
        !(['inputs', 'outputs', 'errors'] as const).every((key) =>
          isDeepStrictEqual(old[key], added[key]),
        ) ||
        !isDeepStrictEqual(beforeDocument.rules, finalDocument.rules)
      )
        failures.push('capabilityOutput: changed pricing contract or formula');
    }
    if (
      role?.category !== 'role' ||
      !role.capabilities?.some(
        (op) =>
          op.name === operation &&
          op.outputs.some(
            (o) =>
              o.name === output &&
              o.valueType === field?.valueType &&
              (required === undefined || o.required === required),
          ),
      ) ||
      (required !== undefined && field?.required !== required) ||
      source?.kind !== 'capability-output' ||
      source.roleRef !== role.id ||
      source.operation !== operation ||
      source.output !== output
    )
      failures.push('capabilityOutput');
    if (
      checks.capabilityOutput.requireKeyData &&
      field &&
      field.keyData !== true
    )
      failures.push(
        `capabilityOutput: ${entityKey}.${attribute} must be marked as key data`,
      );
    record('capabilityOutput', 'finalDocument/entities');
  }
  if (checks.attributeLabel) {
    const { key, name, label } = checks.attributeLabel;
    if (
      finalDocument.entities
        .find((e) => e.key === key)
        ?.attributes?.find((a) => a.name === name)?.label !== label
    )
      failures.push('attributeLabel');
  }
  if (checks.attributeLabel) record('attributeLabel', 'finalDocument/entities');
}

export function gradeDocumentGuards(
  beforeDocument: DomainModelDocument,
  finalDocument: DomainModelDocument,
  checks: Pick<CaseChecks, 'beforeEmitGuard' | 'unchangedStoriesAndRules'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  if (checks.beforeEmitGuard) {
    const { key, id } = checks.beforeEmitGuard;
    const entity = finalDocument.entities.find((e) => e.key === key);
    const rule = finalDocument.rules.find((r) => r.id === id);
    if (
      !entity ||
      (rule?.kind !== 'precondition' && rule?.kind !== 'eligibility') ||
      rule.trigger?.event !== 'before_emit' ||
      rule.trigger.subjectRef !== entity.id
    )
      failures.push('beforeEmitGuard');
  }
  if (checks.beforeEmitGuard) record('beforeEmitGuard', 'finalDocument/rules');
  if (
    checks.unchangedStoriesAndRules &&
    (['stories', 'rules'] as const).some(
      (key) => !isDeepStrictEqual(beforeDocument[key], finalDocument[key]),
    )
  )
    failures.push('unchangedStoriesAndRules');
  if (checks.unchangedStoriesAndRules)
    record('unchangedStoriesAndRules', 'finalDocument');
}

export function gradeEntityNotes(
  finalDocument: DomainModelDocument,
  checks: Pick<CaseChecks, 'entityNotes'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  if (
    checks.entityNotes &&
    !finalDocument.entities.some(
      (e) =>
        e.key === checks.entityNotes?.key &&
        e.notes === checks.entityNotes.notes,
    )
  )
    failures.push('entityNotes');
  if (checks.entityNotes) record('entityNotes', 'finalDocument/entities');
}
