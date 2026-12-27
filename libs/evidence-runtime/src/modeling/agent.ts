import type {
  PiModelingGenerationResult,
  PiModelingRunner,
  PiModelingTurnResult,
} from '@evidence/agent';
import type { ModelingPort } from '@evidence/mcp/modeling';
import {
  MODELING_PROTOCOL_VERSION,
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  negotiateModelingProtocol,
  sameModelingBase,
  type ModelingExecuteResponse,
} from '@evidence/protocol/modeling';
import { digestBytes, digestCanonicalJson } from '@evidence/schema';
import {
  ModelingBudget,
  type ModelingBudgetOverride,
  type ModelingBudgetPause,
  type ModelingGenerationLimits,
  type ModelingTurnBudget,
} from './agentBudget.js';
import {
  MODELING_TASK_INSTRUCTIONS,
  prepareModelingTaskTurn,
  type ModelingTaskInput,
  type ModelingTaskRecord,
} from './agentTurnPreparation.js';
import {
  CitationLedger,
  parseModelingAnswer,
  renderModelingAnswer,
  resolveModelingCitation,
  sameModelingRef,
  type IssuedModelingSource,
  type ModelingCitation,
  type ModelingCitationResolution,
  type ModelingTaskAnswer,
} from './citations.js';
import { unknown } from './receipts.js';

export type {
  ModelingCitation,
  ModelingCitationResolution,
  ModelingTaskAnswer,
} from './citations.js';
export type {
  ModelingTaskDecision,
  ModelingTaskInput,
  ModelingTaskRecord,
} from './agentTurnPreparation.js';
export type {
  ModelingGenerationLimits,
  ModelingBudgetOverride,
} from './agentBudget.js';

export type ModelingTaskPause =
  | ModelingBudgetPause
  | 'no_new_evidence'
  | 'repair_budget'
  | 'needs_facts'
  | 'needs_approval'
  | 'write_unknown'
  | 'stale'
  | 'selection_conflict'
  | 'incomplete';
type Result =
  | { status: 'completed'; answer: ModelingTaskAnswer }
  | { status: 'paused'; reason: ModelingTaskPause }
  | { status: 'invalid_answer'; reason: 'shape' | 'citation' | 'unsupported' }
  | {
      status: 'failed';
      reason: 'provider_error' | 'host_error' | 'permission';
      message?: string;
    }
  | { status: 'cancelled' };

export type ModelingTaskResult = Result & {
  progress: ModelingExecuteResponse[];
  record?: ModelingTaskRecord;
};

type ScopedObservation =
  | ({ kind: 'generation' } & PiModelingGenerationResult)
  | {
      kind: 'tool';
      name: string;
      callId: string;
      operationId?: string;
      attempt: number;
      status: string;
      durationMs: number;
      executed: boolean;
      compiledCount?: number;
      totalCount?: number;
    }
  | {
      kind: 'turn';
      status: ModelingTaskResult['status'];
      reason?: string;
      durationMs: number;
      maxProgressGapMs: number;
      usage: ModelingGenerationLimits | undefined;
      writeAttempts: number;
      repairs: number;
      recovered: boolean;
      firstCommitMs?: number;
      approvalWaitMs?: number;
      budgetOverride?: ModelingBudgetOverride;
    };
export type ModelingTaskObservation = ScopedObservation & {
  taskId: string;
  turnId: string;
};

export interface ModelingTask {
  run(input: ModelingTaskInput): Promise<ModelingTaskResult>;
  resolveCitation(
    citation: ModelingCitation,
    signal?: AbortSignal,
  ): Promise<ModelingCitationResolution>;
}

export interface ModelingTaskOptions {
  port: ModelingPort;
  pi: PiModelingRunner;
  taskId: string;
  taskBudget?: ModelingGenerationLimits;
  budgetOverride?: ModelingBudgetOverride;
  observe?: (event: ModelingTaskObservation) => void;
}

const negotiated = negotiateModelingProtocol(MODELING_PROTOCOL_VERSION);
if (!negotiated.ok) throw Error('modeling.protocol_invalid');
const protocol = negotiated.protocol;
const readOnlyTools: Partial<Record<string, true>> = {
  get_state: true,
  read_guide: true,
  inspect: true,
  rehearse: true,
};
const maxRepairs = 2;
const maxUnproductiveReads = 2;

/** Keep only task intent and verified refs across turns; Pi owns no durable history. */
export function createModelingTask({
  port,
  pi,
  taskId,
  taskBudget,
  budgetOverride,
  observe,
}: ModelingTaskOptions): ModelingTask {
  const budget = new ModelingBudget(taskBudget);
  let record: ModelingTaskRecord | undefined;
  let pending:
    | { operationId: string; status: 'unknown' }
    | { operationId: string; status: 'needs_approval'; started: number }
    | undefined;
  let draft:
    | { id: string; version: number; status: 'invalid' | 'needs_facts' }
    | undefined;
  let failures = new Map<string, Set<string>>();
  let active = false;

  async function run(input: ModelingTaskInput): Promise<ModelingTaskResult> {
    if (active) throw Error('modeling.turn_active');
    if (!input.text.trim()) throw Error('modeling.empty_turn');
    active = true;
    const { turnId, text } = input;
    const signal = input.signal ?? new AbortController().signal;
    const start = performance.now();
    let lastProgress = start;
    let maxProgressGapMs = 0;
    let firstCommitMs: number | undefined;
    let approvalWaitMs: number | undefined;
    let writeAttempts = 0;
    let repairs = 0;
    let recovered = false;
    let accounting: ModelingTurnBudget | undefined;
    const progress: ModelingExecuteResponse[] = [];
    const emit = (event: ScopedObservation) => {
      // Observer failures must not change tool execution or a verified answer.
      try {
        observe?.({ ...event, taskId, turnId });
      } catch {
        /* diagnostics only */
      }
    };
    const notifyProgress = () => {
      const at = performance.now();
      maxProgressGapMs = Math.max(maxProgressGapMs, at - lastProgress);
      lastProgress = at;
    };
    const attempts = new Map<string, number>();
    const toolEvent = (
      name: string,
      callId: string,
      started: number,
      status: string,
      executed: boolean,
      operation?: string,
      counts?: { compiledCount: number; totalCount: number },
    ) => {
      const operationId = operation && digestBytes(operation);
      const key = `${name}:${operationId ?? callId}`;
      const attempt = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, attempt);
      emit({
        kind: 'tool',
        name,
        callId,
        operationId,
        attempt,
        status,
        executed,
        durationMs: performance.now() - started,
        ...counts,
      });
    };
    const readState = async () =>
      ModelingGetStateResponseSchema.parse(
        await port.call('get_state', {}, signal),
      );
    const citations = new CitationLedger();

    async function executeTurn(): Promise<Result> {
      signal.throwIfAborted();
      if (!port.listTools().some(({ name }) => name === 'get_state')) {
        record = undefined;
        draft = undefined;
        failures.clear();
        return { status: 'failed', reason: 'permission' };
      }
      const state = await readState();
      if (state.status !== 'ok') {
        record = undefined;
        return { status: 'failed', reason: 'permission' };
      }
      if (
        !record ||
        !sameModelingBase(record.base, state.base) ||
        !sameModelingRef(record.model, state.data.model) ||
        record.mode !== state.data.mode
      ) {
        draft = undefined;
        failures = new Map();
      }
      const preparation = prepareModelingTaskTurn(state, input, record);
      if (preparation.conflict)
        return { status: 'paused', reason: 'selection_conflict' };
      const activeRecord = preparation.record;
      record = activeRecord;
      for (const decision of activeRecord.decisions) {
        // Losing a source does not elevate an unconfirmed statement or leave a false link.
        if (
          decision.source &&
          (await resolveModelingCitation(port, decision.source, signal))
            .status === 'stale'
        ) {
          activeRecord.decisions = activeRecord.decisions.filter(
            (item) => item !== decision,
          );
        }
      }
      if (pending) {
        const { operationId, status } = pending;
        const started = performance.now();
        const result = ModelingInspectResponseSchema.safeParse(
          await port.call(
            'inspect',
            {
              view: 'operation',
              ref: { kind: 'operation', id: operationId },
            },
            signal,
          ),
        ).data;
        const receipt =
          result?.status === 'ok' &&
          result.data.view === 'operation' &&
          result.data.receipt;
        toolEvent(
          'inspect',
          `${turnId}:recovery`,
          started,
          receipt ? receipt.status : (result?.status ?? 'failed'),
          true,
          operationId,
        );
        if (
          !receipt ||
          receipt.status === 'unknown' ||
          receipt.status === 'needs_approval'
        )
          return {
            status: 'paused',
            reason: status === 'unknown' ? 'write_unknown' : 'needs_approval',
          };
        if (pending.status === 'needs_approval')
          approvalWaitMs = performance.now() - pending.started;
        pending = undefined;
        progress.push(receipt);
        recovered = true;
        notifyProgress();
        // A recovered write may have advanced the baseline since get_state.
        const current = await readState();
        if (
          current.status !== 'ok' ||
          !sameModelingBase(current.base, state.base)
        )
          return { status: 'paused', reason: 'stale' };
      }
      const { mode: boundMode, model: boundModel } = state.data;
      const boundBase = state.base;
      const mode = input.discussionOnly ? 'R' : boundMode;
      const names = new Set<string>(
        protocol.listTools(mode).map((tool) => tool.name),
      );
      const tools = port
        .listTools()
        .filter(
          (tool) =>
            names.has(tool.name) &&
            (mode !== 'R' ||
              (Object.hasOwn(readOnlyTools, tool.name) &&
                tool.annotations.readOnlyHint)),
        );
      if (!tools.some((tool) => tool.name === 'inspect'))
        return { status: 'failed', reason: 'permission' };
      const offered = new Set(tools.map(({ name }) => name));
      let pause: ModelingTaskPause | undefined;
      let denied = false;
      let lastBase = state.base;
      let unproductiveReads = 0;
      const reads = new Set<string>();
      const focus = input.focus;
      let slice: unknown;
      const carriedSources: IssuedModelingSource[] = [];
      for (const citation of preparation.previousCitations) {
        if (
          (await resolveModelingCitation(port, citation, signal)).status !==
          'ok'
        )
          continue;
        record.citations.push(citation);
        const { base, ...source } = citation;
        carriedSources.push(...citations.collect(base, [source]));
      }
      if (focus?.fields?.length) {
        const response = ModelingInspectResponseSchema.parse(
          await port.call(
            'inspect',
            {
              view: 'sources',
              ref: focus.ref,
              fields: focus.fields,
              limit: focus.fields.length,
            },
            signal,
          ),
        );
        if (response.status === 'ok' && response.data.view === 'sources') {
          if (!sameModelingBase(response.base, state.base))
            return { status: 'paused', reason: 'stale' };
          slice = citations.collect(response.base, response.data.items);
        } else if (response.status === 'stale')
          return { status: 'paused', reason: 'stale' };
      }
      accounting = budget.turn(state.data.budget, budgetOverride);
      const turnAccounting = accounting;
      let outcome: Result | undefined;
      const transport = await pi.run({
        taskId,
        turnId,
        signal,
        instructions: MODELING_TASK_INSTRUCTIONS,
        onTraceSpan: input.onTraceSpan,
        traceSpan: input.traceSpan,
        onStream:
          input.onStream &&
          ((event) => {
            try {
              input.onStream?.(event);
            } catch {
              /* presentation is not execution */
            }
          }),
        input: {
          question: text,
          ...preparation.context,
          state: { ...preparation.context.state, mode },
          decisions: record.decisions,
          materials: input.materials,
          currentSlice: slice,
          ...(carriedSources.length > 0 && { carriedSources }),
          draft: mode !== 'R' ? draft : undefined,
          ...(mode !== 'R' && progress.length > 0 && { recovered: progress }),
        },
        tools,
        beforeGeneration(request) {
          if (pause || denied || signal.aborted) return 0;
          if (request.tools.some((name) => !offered.has(name))) {
            denied = true;
            return 0;
          }
          const next = turnAccounting.before(request);
          pause = next.pause;
          return next.output;
        },
        generationFinished(generation) {
          turnAccounting.finish(generation);
          emit({ kind: 'generation', ...generation });
        },
        async settle(result) {
          try {
            outcome = await complete(result);
          } catch {
            outcome = signal.aborted
              ? { status: 'cancelled' }
              : { status: 'failed', reason: 'host_error' };
          }
          return {
            status: outcome.status,
            ...('reason' in outcome && { reason: outcome.reason }),
          };
        },
        toolAttempt(name, callId) {
          if (name === 'execute') writeAttempts++;
          if (!offered.has(name)) {
            denied = true;
            toolEvent(
              name === 'execute' ? name : 'unavailable',
              callId,
              performance.now(),
              'denied',
              false,
            );
          }
        },
        async call(name, args, callId, toolSignal) {
          const started = performance.now();
          if (
            !offered.has(name) ||
            !port.listTools().some((tool) => tool.name === name)
          )
            denied = true;
          if (denied || pause || toolSignal.aborted) {
            toolEvent(
              name,
              callId,
              started,
              denied ? 'denied' : 'not_executed',
              false,
            );
            return { status: 'stopped' };
          }
          const parsed = protocol.parseRequest(mode, name, args);
          if (!parsed.ok) {
            if (++unproductiveReads >= maxUnproductiveReads)
              pause = 'no_new_evidence';
            toolEvent(name, callId, started, 'invalid_arguments', false);
            return { status: 'invalid_arguments' };
          }
          const { request } = parsed;
          const write =
            request.name === 'execute' ? request.arguments : undefined;
          if (write) {
            if (
              draft &&
              (!('edits' in write) ||
                draft.id !== write.editId ||
                draft.version !== write.editVersion)
            ) {
              pause = 'no_new_evidence';
              toolEvent(
                name,
                callId,
                started,
                'draft_required',
                false,
                write.operationId,
              );
              return { status: 'draft_required' };
            }
            if ('edits' in write) {
              if (
                repairs >=
                Math.min(maxRepairs, state.data.budget.automaticRepairs)
              ) {
                pause = 'repair_budget';
                toolEvent(
                  name,
                  callId,
                  started,
                  'repair_budget',
                  false,
                  write.operationId,
                );
                return { status: 'repair_budget' };
              }
              repairs++;
            }
            if (write.intent === 'apply')
              pending = { operationId: write.operationId, status: 'unknown' };
          }
          try {
            const raw = await port.call(
              request.name,
              request.arguments,
              toolSignal,
            );
            const validated = protocol.serializeResponse(request, raw);
            if (!validated.ok) throw Error('modeling.response_invalid');
            const response = validated.result;
            const operation = write
              ? ModelingExecuteResponseSchema.parse(response)
              : undefined;
            if (operation) {
              if (operation.status !== 'unknown') pending = undefined;
              progress.push(operation);
              if (operation.status === 'committed') {
                firstCommitMs ??= performance.now() - start;
                notifyProgress();
                draft = undefined;
                failures.clear();
                lastBase = operation.base;
              } else if (
                operation.status === 'invalid' ||
                operation.status === 'needs_facts'
              ) {
                draft = {
                  id: operation.editId,
                  version: operation.editVersion,
                  status: operation.status,
                };
                const signature =
                  operation.status === 'invalid'
                    ? digestCanonicalJson(
                        [
                          ...new Set(
                            operation.diagnostics.map(({ code }) => code),
                          ),
                        ].sort(),
                      )
                    : 'needs_facts';
                // Cursor changes, positions, variable spelling and free-text messages aren't new evidence.
                const evidence = [
                  ...citations.evidence(),
                  ...activeRecord.decisions
                    .filter((item) => item.status === 'confirmed')
                    .map((item) => digestCanonicalJson(item)),
                ];
                const seen = failures.get(signature);
                if (seen && evidence.every((key) => seen.has(key)))
                  pause = 'no_new_evidence';
                else {
                  const oldest = failures.keys().next();
                  if (failures.size >= 32 && !oldest.done)
                    failures.delete(oldest.value);
                  failures.set(
                    signature,
                    new Set([...(seen ?? []), ...evidence]),
                  );
                  if (operation.status === 'needs_facts') {
                    activeRecord.unresolved = operation.questions.slice(0, 10);
                    pause = 'needs_facts';
                  }
                }
              } else if (operation.status === 'needs_approval') {
                pending = {
                  operationId: operation.operationId,
                  status: 'needs_approval',
                  started: performance.now(),
                };
                pause = 'needs_approval';
              } else if (operation.status === 'unknown') {
                pending = {
                  operationId: operation.operationId,
                  status: 'unknown',
                };
                pause = 'write_unknown';
              } else if (operation.status === 'stale') pause = 'stale';
              else if (operation.status === 'denied') denied = true;
              else draft = undefined;
            }
            const counts =
              'compiledCount' in response
                ? {
                    compiledCount: response.compiledCount,
                    totalCount: response.totalCount,
                  }
                : undefined;
            toolEvent(
              name,
              callId,
              started,
              response.status,
              true,
              write?.operationId,
              counts,
            );
            if (response.status === 'ok' && 'data' in response) {
              if (!sameModelingBase(response.base, lastBase)) {
                pause = 'stale';
                return { status: 'stale', reason: 'baseline.changed' };
              }
              const data = response.data;
              if ('view' in data && data.view === 'sources') {
                const items = citations.collect(response.base, data.items);
                if (!items.length) unproductiveReads++;
                else {
                  unproductiveReads = 0;
                  notifyProgress();
                }
                if (unproductiveReads >= maxUnproductiveReads)
                  pause = 'no_new_evidence';
                return { ...response, data: { ...data, items } };
              }
            }
            if (!operation) {
              const data = response.status === 'ok' ? response.data : undefined;
              const fingerprint = digestCanonicalJson([
                request.name,
                data && 'nextCursor' in data
                  ? { ...data, nextCursor: undefined }
                  : (data ?? response.status),
              ]);
              const hasItems =
                !!data && (!('items' in data) || data.items.length > 0);
              if (reads.has(fingerprint) || !hasItems) unproductiveReads++;
              else {
                unproductiveReads = 0;
                notifyProgress();
              }
              reads.add(fingerprint);
              if (unproductiveReads >= maxUnproductiveReads)
                pause = 'no_new_evidence';
            }
            return response;
          } catch {
            toolEvent(
              name,
              callId,
              started,
              pending ? 'unknown' : 'failed',
              true,
              write?.operationId,
            );
            if (pending) {
              pause = 'write_unknown';
              const receipt = unknown(pending.operationId);
              progress.push(receipt);
              return receipt;
            }
            if (++unproductiveReads >= maxUnproductiveReads)
              pause = 'no_new_evidence';
            return { status: 'failed' };
          }
        },
      });
      return outcome ?? complete(transport);

      async function complete(result: PiModelingTurnResult): Promise<Result> {
        if (signal.aborted || result.stopReason === 'cancelled')
          return { status: 'cancelled' };
        if (denied) return { status: 'failed', reason: 'permission' };
        if (pause) return { status: 'paused', reason: pause };
        if (result.stopReason === 'provider_error')
          return {
            status: 'failed',
            reason: 'provider_error',
            message: result.message,
          };
        if (result.stopReason !== 'end_turn')
          return { status: 'paused', reason: 'incomplete' };
        const answer = parseModelingAnswer(result.text);
        if (!answer) return { status: 'invalid_answer', reason: 'shape' };
        if (
          !answer.citations.length &&
          !answer.unresolved.length &&
          (mode === 'R' || !progress.length)
        )
          return { status: 'invalid_answer', reason: 'unsupported' };
        const resolved = await citations.verify(answer.citations, port, signal);
        if (!resolved) return { status: 'invalid_answer', reason: 'citation' };
        const final = await readState();
        if (final.status !== 'ok' || final.data.mode !== boundMode) {
          record = undefined;
          return { status: 'failed', reason: 'permission' };
        }
        if (
          !sameModelingBase(final.base, lastBase) ||
          (sameModelingBase(final.base, boundBase) &&
            !sameModelingRef(final.data.model, boundModel)) ||
          resolved.citations.some(
            (citation) => !sameModelingBase(citation.base, final.base),
          )
        )
          return { status: 'paused', reason: 'stale' };
        const rendered = renderModelingAnswer(answer.answer, resolved.cited);
        if (!rendered) return { status: 'invalid_answer', reason: 'citation' };
        record = {
          ...prepareModelingTaskTurn(final, input, record).record,
          unresolved: answer.unresolved,
          citations: resolved.citations,
        };
        return {
          status: 'completed',
          answer: {
            ...answer,
            answer: rendered,
            citations: resolved.citations,
          },
        };
      }
    }

    let result: Result;
    try {
      result = await executeTurn();
    } catch {
      result = signal.aborted
        ? { status: 'cancelled' }
        : { status: 'failed', reason: 'host_error' };
    } finally {
      active = false;
    }
    const now = performance.now();
    emit({
      kind: 'turn',
      status: result.status,
      ...('reason' in result && { reason: result.reason }),
      durationMs: now - start,
      maxProgressGapMs: Math.max(maxProgressGapMs, now - lastProgress),
      usage: accounting?.usage(),
      writeAttempts,
      repairs,
      recovered,
      firstCommitMs,
      approvalWaitMs,
      budgetOverride,
    });
    return { ...result, progress, record: record && structuredClone(record) };
  }

  return {
    run,
    resolveCitation(citation: ModelingCitation, signal?: AbortSignal) {
      return resolveModelingCitation(port, citation, signal);
    },
  };
}
