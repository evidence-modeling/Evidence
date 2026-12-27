import { isDeepStrictEqual } from 'node:util';
import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import type { CaseChecks } from './caseChecks.js';
import { draftDependencyFindings } from './draftDependencies.js';
import type { SensorEvidence } from './sensorEvidence.js';
import {
  completed,
  object,
  objects,
  parseResult,
  type IsWrite,
  type ToolCall,
  type ToolEvents,
} from './sensorToolTrace.js';

function invalidIdentity(call: ToolCall) {
  const input = call.rawInput;
  if (!object(input)) return false;
  const creations: Record<string, unknown>[] = [];
  if (call.name === 'upsert_entities')
    creations.push(...objects(input.entities));
  if (call.name === 'grow_domain' && object(input.context))
    creations.push(
      input.context,
      ...objects(input.participants),
      ...objects(input.roles),
    );
  if (call.name === 'grow_contract') {
    creations.push(...objects(input.domainParticipants));
    for (const context of [
      ...objects(input.contracts),
      ...(object(input.preContract) ? [input.preContract] : []),
    ]) {
      creations.push(
        context,
        ...objects(context.roles),
        ...objects(context.evidences),
      );
      for (const item of [context.contractEvidence, context.subjectMatter])
        if (object(item)) creations.push(item);
    }
  }
  if (call.name === 'grow_fulfillment') {
    creations.push(...objects(input.evidences));
    for (const pair of objects(input.fulfillmentPairs))
      creations.push(...[pair.request, pair.result].filter(object));
    for (const { outcome } of objects(input.breachOutcomes)) {
      if (object(outcome))
        creations.push(
          ...[
            outcome.remedyRequest,
            outcome.remedyConfirmation,
            outcome.handoff,
          ].filter(object),
        );
    }
  }
  if (call.name === 'trace_evidence')
    creations.push(
      ...objects(input.domainParticipants),
      ...objects(input.boundaryRoles),
      ...objects(input.supportingEvidences),
    );
  return creations.some((value) => Object.hasOwn(value, 'id'));
}

function sensorCheck(name: string | null | undefined, output: unknown) {
  const result = parseResult(output);
  if (!object(result)) return undefined;
  if (name === 'run_sensors' && Array.isArray(result.issues))
    return objects(result.issues).filter(
      ({ severity }) => severity === 'block',
    );
  if (
    object(result.sensorBlockers) &&
    Array.isArray(result.sensorBlockers.issues)
  )
    return objects(result.sensorBlockers.issues);
  return undefined;
}

export function gradeInitialReads(
  events: ToolEvents,
  isWrite: IsWrite,
  checks: Pick<CaseChecks, 'readBeforeWrite' | 'firstDraftQuality'>,
  evidence: SensorEvidence,
) {
  const { readBeforeWrite, firstDraftQuality } = checks;
  if (!readBeforeWrite && !firstDraftQuality) return;
  const { failures, record } = evidence;
  const firstWrite = events.findIndex(
    (event) => event.sessionUpdate === 'tool_call' && isWrite(event),
  );
  const reads = firstWrite < 0 ? events : events.slice(0, firstWrite);
  if (readBeforeWrite) {
    const readCompleted = reads.some(
      (event) =>
        event.sessionUpdate === 'tool_call' &&
        (event.name ?? event.title) === readBeforeWrite &&
        completed(event, reads),
    );
    if (!readCompleted) failures.push(`readBeforeWrite: ${readBeforeWrite}`);
    record('readBeforeWrite', 'toolCalls');
  }
  if (!firstDraftQuality) return;
  const matchingRead = reads.some((event) => {
    if (event.sessionUpdate !== 'tool_call') return false;
    const name = event.name ?? event.title;
    if (
      name !== 'get_modeling_bootstrap_context' &&
      name !== 'match_business_archetype'
    )
      return false;
    const input = event.rawInput;
    const inputKey =
      name === 'get_modeling_bootstrap_context' ? 'businessBrief' : 'summary';
    const brief = object(input) ? input[inputKey] : undefined;
    if (typeof brief !== 'string' || !brief.trim()) return false;
    return reads.some((update) => {
      if (
        update.sessionUpdate !== 'tool_call_update' ||
        update.toolCallId !== event.toolCallId ||
        update.status !== 'completed'
      )
        return false;
      const result = parseResult(update.rawOutput);
      return (
        object(result) &&
        (Array.isArray(result.matches) || Array.isArray(result.patterns))
      );
    });
  });
  if (!matchingRead)
    failures.push(
      'firstDraftMatching: expected a completed match with a business brief before writing',
    );
  record('firstDraftMatching', 'toolCalls', 'missing');
}

export function toolIssues(
  trace: ToolEvents,
  {
    requiredTools = [],
    forbiddenTools = [],
  }: Pick<CaseChecks, 'requiredTools' | 'forbiddenTools'>,
  started: readonly ToolCall[],
) {
  return [
    ...requiredTools
      .filter(
        (name) =>
          !started.some(
            (call) =>
              (call.name ?? call.title) === name && completed(call, trace),
          ),
      )
      .map((name) => `requiredTools: ${name}`),
    ...forbiddenTools
      .filter((name) =>
        started.some((call) => (call.name ?? call.title) === name),
      )
      .map((name) => `forbiddenTools: ${name}`),
  ];
}

export function gradeToolContract(
  events: ToolEvents,
  calls: readonly ToolCall[],
  checks: Pick<CaseChecks, 'requiredTools' | 'forbiddenTools' | 'onlyStoryId'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  if (checks.requiredTools || checks.forbiddenTools)
    failures.push(...toolIssues(events, checks, calls));
  if (checks.onlyStoryId) {
    const reads = calls.filter(
      (call) => (call.name ?? call.title) === 'inspect_story',
    );
    if (
      !reads.some((call) => completed(call, events)) ||
      reads.some(
        (call) =>
          !object(call.rawInput) ||
          call.rawInput.storyId !== checks.onlyStoryId,
      )
    )
      failures.push(
        `onlyStoryId: expected inspect_story for ${checks.onlyStoryId} only`,
      );
  }
  if (checks.requiredTools || checks.forbiddenTools || checks.onlyStoryId)
    record('toolContract', 'toolCalls');
}

export function gradeApiStageGate(
  events: ToolEvents,
  isWrite: IsWrite,
  checks: Pick<CaseChecks, 'apiStageGate'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  if (checks.apiStageGate) {
    const lastWrite = events.findLastIndex(
      (event) => event.sessionUpdate === 'tool_call' && isWrite(event),
    );
    const gate = events
      .slice(lastWrite + 1)
      .findLast(
        (event) =>
          event.sessionUpdate === 'tool_call' &&
          event.name === 'run_stage_gate',
      );
    const result =
      gate &&
      object(gate.rawInput) &&
      gate.rawInput.target === 'api' &&
      events.find(
        (event) =>
          event.sessionUpdate === 'tool_call_update' &&
          event.toolCallId === gate.toolCallId &&
          event.status === 'completed',
      );
    const output = parseResult(result ? result.rawOutput : undefined);
    const passed = checks.apiStageGate === 'pass';
    if (
      !object(output) ||
      output.passed !== passed ||
      output.exitCode !== (passed ? 0 : 1) ||
      !Array.isArray(output.blockingReasons) ||
      (passed
        ? output.blockingReasons.length !== 0
        : output.blockingReasons.length === 0)
    )
      failures.push(
        `apiStageGate: expected ${checks.apiStageGate} after the final write`,
      );
  }
  if (checks.apiStageGate) record('apiStageGate', 'toolCalls');
}

export function gradeWriteTrajectory(
  events: ToolEvents,
  calls: readonly ToolCall[],
  turnEnds: readonly number[],
  isWrite: IsWrite,
  checks: Pick<CaseChecks, 'noWriteToolsCalled' | 'readOnlyTurns'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  const readOnlyFailures: string[] = [];
  for (const [turn, end] of turnEnds.entries()) {
    const trace = events.slice(turnEnds[turn - 1] ?? 0, end);
    const writeIds = new Set(
      trace.flatMap((e) =>
        e.sessionUpdate === 'tool_call' && isWrite(e) ? [e.toolCallId] : [],
      ),
    );
    if (!writeIds.size) continue;
    if (checks.noWriteToolsCalled || checks.readOnlyTurns?.includes(turn + 1))
      readOnlyFailures.push(`noWriteToolsCalled: turn ${turn + 1}`);
    let afterWrite = 0;
    let inlineCheck = false;
    for (const [index, event] of trace.entries()) {
      if (
        event.sessionUpdate === 'tool_call_update' &&
        (event.status === 'completed' || event.status === 'failed') &&
        writeIds.delete(event.toolCallId)
      ) {
        afterWrite = index + 1;
        const v2Receipt =
          event.status === 'completed' && event.name === 'execute'
            ? parseResult(event.rawOutput)
            : undefined;
        inlineCheck =
          event.status === 'completed' &&
          (!!sensorCheck(event.name, event.rawOutput) ||
            (object(v2Receipt) &&
              v2Receipt.status === 'committed' &&
              Array.isArray(v2Receipt.checks)));
      }
    }
    const after = trace.slice(afterWrite);
    if (
      writeIds.size ||
      (!inlineCheck &&
        !after.some(
          (e) =>
            e.sessionUpdate === 'tool_call' &&
            e.name === 'run_sensors' &&
            completed(e, after),
        ))
    )
      failures.push(`sensorsRunAfterWrite: turn ${turn + 1}`);
  }
  if (calls.some(invalidIdentity))
    failures.push('noIdSuppliedOnCreate / reference uses UUID or key');
  record('writeTrajectory', 'toolCalls');
  if (checks.noWriteToolsCalled || checks.readOnlyTurns) {
    failures.push(...readOnlyFailures);
    record('readOnly', 'toolCalls');
  }
}

export function gradeFullSensorRun(
  events: ToolEvents,
  calls: readonly ToolCall[],
  checks: Pick<CaseChecks, 'fullSensors'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  if (
    checks.fullSensors &&
    !calls.some(
      (call) => call.name === 'run_sensors' && completed(call, events),
    )
  )
    failures.push('fullSensors: expected a completed full sensor run');
  if (checks.fullSensors) record('fullSensors', 'toolCalls');
}

export function gradeToolHealth(
  events: ToolEvents,
  checks: Pick<CaseChecks, 'noSensorLoop' | 'noTurnError'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  if (checks.noSensorLoop) {
    let previous = new Set<unknown>();
    for (const event of events) {
      if (
        event.sessionUpdate !== 'tool_call_update' ||
        event.status !== 'completed' ||
        event.name !== 'run_sensors'
      )
        continue;
      const blocks = sensorCheck(event.name, event.rawOutput);
      if (!blocks) continue;
      if (blocks.some(({ code }) => previous.has(code))) {
        failures.push('sensor_loop');
        break;
      }
      previous = new Set(blocks.map(({ code }) => code));
    }
  }
  if (checks.noSensorLoop) record('noSensorLoop', 'toolCalls');
  if (
    checks.noTurnError &&
    events.some(
      (event) =>
        event.sessionUpdate === 'tool_call_update' && event.status === 'failed',
    )
  )
    failures.push('turn_error');
  if (checks.noTurnError) record('noTurnError', 'toolCalls');
}

export function gradeGrowthTools(
  metadata: Pick<
    EvidenceMetadata,
    'beforeDocument' | 'finalDocument' | 'toolCalls' | 'writeTools'
  >,
  calls: readonly ToolCall[],
  checks: Pick<CaseChecks, 'draftDependencies' | 'growthSequence'>,
  evidence: SensorEvidence,
) {
  const { failures, record, recordFindings } = evidence;
  if (checks.draftDependencies)
    recordFindings(
      'draftDependencies',
      'toolCalls',
      draftDependencyFindings(metadata),
    );
  if (checks.growthSequence) {
    const ordered = calls
      .filter((call) => completed(call, metadata.toolCalls))
      .map(({ name }) => name)
      .filter((name) => name && checks.growthSequence!.includes(name));
    if (!isDeepStrictEqual(ordered, checks.growthSequence))
      failures.push(`growthSequence: ${ordered.join(', ')}`);
  }
  if (checks.growthSequence) record('growthSequence', 'toolCalls');
}
