import { digestBytes, isRecord } from '@evidence/schema';
import { ToolFailureSchema } from '@evidence/model-session/tool-recovery';

const record = (value: unknown) => (isRecord(value) ? value : undefined);
const oneOf = <T extends string>(value: unknown, ...options: T[]) =>
  options.find((item) => item === value);

function receipt(output?: string) {
  if (!output?.startsWith('{')) return;
  try {
    return record(JSON.parse(output));
  } catch {
    // Some MCP replies mix JSON with human-readable recovery instructions.
    return undefined;
  }
}

export function toolTarget(args: unknown) {
  const input = record(args);
  const descriptions = input?.descriptions;
  const kind =
    record(record(input?.rename)?.source)?.kind ??
    input?.type ??
    (Array.isArray(descriptions) && descriptions.length === 1
      ? record(descriptions[0])?.type
      : undefined);
  return (
    oneOf(kind, 'domainStory', 'readStory', 'story', 'journey') ??
    (Array.isArray(input?.journeys)
      ? 'journey'
      : Array.isArray(input?.stories)
        ? 'story'
        : undefined)
  );
}

/** Only project controlled categories. Never export references, arguments, prose or receipt IDs. */
export function modelingResult(
  isError: boolean,
  write: boolean,
  output?: unknown,
  details?: unknown,
  modelingProtocol?: 3,
) {
  const structured = record(details);
  const page = record(structured?.data);
  if (modelingProtocol !== undefined) {
    const source = record(page?.receipt) ?? structured;
    const status = oneOf(
      source?.status,
      'ok',
      'previewed',
      'invalid',
      'needs_facts',
      'needs_approval',
      'committed',
      'unchanged',
      'stale',
      'denied',
      'unknown',
      'stopped',
      'invalid_arguments',
      'duplicate_read',
      'duplicate_write',
      'draft_required',
      'failed',
    );
    const base = record(source?.base);
    const revision =
      typeof base?.revision === 'number' && Number.isSafeInteger(base.revision)
        ? base.revision
        : undefined;
    const resultKind =
      status === 'unknown'
        ? 'unknown'
        : status === undefined || status === 'failed' || isError
          ? 'failed'
          : ['ok', 'committed', 'unchanged', 'previewed'].includes(status)
            ? 'completed'
            : 'business_rejected';
    return {
      resultKind,
      operationId:
        typeof source?.operationId === 'string'
          ? digestBytes(source.operationId)
          : undefined,
      operationStatus: status,
      target: undefined,
      revision,
      reason: undefined,
      resultCode: status,
      recovery: page?.view === 'operation' ? ['inspect'] : undefined,
      saveStatus:
        status === 'committed'
          ? 'saved'
          : status === 'unknown' || status === 'unchanged'
            ? status
            : undefined,
      checkStatus: undefined,
      replayStatus:
        typeof structured?.passed !== 'boolean'
          ? undefined
          : structured.passed
            ? 'passed'
            : 'partial',
    } as const;
  }
  const result =
    typeof output !== 'string'
      ? record(output)
      : write || isError || output.includes('"saveStatus"')
        ? receipt(output)
        : undefined;
  const operations = structured?.operations ?? result?.operations;
  const operation =
    record(structured?.operation) ??
    record(result?.operation) ??
    (Array.isArray(operations) && operations.length === 1
      ? record(operations[0])
      : undefined);
  const error = structured?.error ?? result?.error;
  const failure =
    error && typeof error === 'object'
      ? ToolFailureSchema.safeParse(error).data
      : undefined;
  const status = oneOf(
    operation?.status ?? result?.operationStatus,
    'committed',
    'not-executed',
    'rejected',
    'cancelled',
    'unknown',
  );
  const save = oneOf(
    result?.saveStatus,
    'saved',
    'unchanged',
    'staged',
    'unknown',
  );
  const revision = operation?.revision ?? result?.submittedRevision;
  const kind =
    status === 'cancelled' || failure?.reason === 'cancelled'
      ? 'cancelled'
      : status === 'unknown' ||
          save === 'unknown' ||
          structured?.unavailable === true
        ? 'unknown'
        : status === 'rejected' ||
            (failure &&
              !['temporary_failure', 'unknown'].includes(failure.reason))
          ? 'business_rejected'
          : isError || status === 'not-executed'
            ? 'failed'
            : write && !save && status !== 'committed'
              ? 'unknown'
              : 'completed';
  return {
    resultKind: kind,
    operationId:
      typeof operation?.operationId === 'string'
        ? digestBytes(operation.operationId)
        : undefined,
    operationStatus: status,
    target: failure?.target?.kind,
    revision:
      typeof revision === 'number' &&
      Number.isSafeInteger(revision) &&
      revision >= 0
        ? revision
        : undefined,
    reason: failure?.reason,
    resultCode: oneOf(
      failure?.code,
      'flow.notFound',
      'flow.ambiguous',
      'review.required',
      'request.cancelled',
      'relationship.endpoints',
      'input.invalid',
      'service.timeout',
      'WRITE_SCOPE_READ_ONLY',
      'WRITE_SCOPE_STALE',
      'PATCH_REJECTED',
      'operator.unknownFailure',
    ),
    recovery: failure?.actions.map(({ kind }) => kind),
    saveStatus: save,
    checkStatus: oneOf(
      result?.checkStatus,
      'no-blockers',
      'blocked',
      'unavailable',
    ),
    replayStatus: oneOf(
      record(result?.replay)?.status,
      'passed',
      'partial',
      'unverified',
      'not-applicable',
    ),
  };
}
