import { randomUUID } from 'node:crypto';
import {
  discoveryKey,
  selectDiscovery,
  type DiscoveryCandidate,
} from '@evidence/model-core';
import type {
  PiModelingGenerationResult,
  PiModelingRunner,
  PiModelingTurnResult,
} from '@evidence/agent';
import type { ModelingPort } from '@evidence/mcp/modeling';
import {
  MODELING_INSPECT_MAX_LIMIT,
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  ModelingRehearseResponseSchema,
  modelingProtocol,
  sameModelingBase,
  type ModelingBase,
  type ModelingExecuteResponse,
  type ModelingRequest,
  type ModelingRef,
} from '@evidence/protocol/modeling';
import { digestBytes, digestCanonicalJson } from '@evidence/schema';
import {
  MODELING_ACTIVE_GAP_INSTRUCTIONS,
  MODELING_BUSINESS_DISCUSSION_INSTRUCTIONS,
  firstDraftInstructions,
  MODELING_REVIEW_INSTRUCTIONS,
  MODELING_STORY_INTENT_INSTRUCTIONS,
  MODELING_TASK_INSTRUCTIONS,
  prepareModelingTaskTurn,
  type ModelingTaskInput,
  type ModelingTaskRecord,
} from './agentTurnPreparation.js';
import { selectRequiredFact } from './requiredFact.js';
import {
  discussionRequest,
  draftPatternHints,
  firstDraftBrief,
  type DraftContextReader,
} from './draftingContext.js';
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
import { EVOLUTION_REVIEW_INSTRUCTIONS } from './evolution.js';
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

export type ModelingTaskPause =
  | 'context_overflow'
  | 'output_truncated'
  | 'no_new_evidence'
  | 'invalid_arguments'
  | 'read_failed'
  | 'read_denied'
  | 'repair_stalled'
  | 'needs_facts'
  | 'needs_approval'
  | 'review_edit_required'
  | 'write_unknown'
  | 'stale'
  | 'selection_conflict'
  | 'incomplete';
type Result =
  | { status: 'completed'; answer: ModelingTaskAnswer }
  | {
      status: 'paused';
      reason: ModelingTaskPause;
      answer?: ModelingTaskAnswer;
    }
  | {
      status: 'invalid_answer';
      reason: 'shape' | 'citation' | 'unsupported';
      answer?: ModelingTaskAnswer;
    }
  | {
      status: 'failed';
      reason: 'provider_error' | 'host_error' | 'permission';
      message?: string;
    }
  | { status: 'cancelled' };

export type ModelingTaskResult = Result & {
  progress: ModelingExecuteResponse[];
  replay?: ReturnType<typeof ModelingRehearseResponseSchema.parse>;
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
      usage?: {
        inputTokens: number;
        outputTokens: number;
        reportedGenerations: number;
      };
      writeAttempts: number;
      repairs: number;
      recovered: boolean;
      firstCommitMs?: number;
      approvalWaitMs?: number;
    };
export type ModelingTaskObservation = ScopedObservation & {
  taskId: string;
  turnId: string;
};

type TaskRunInput = ModelingTaskInput & {
  readDraftTarget?(base: ModelingBase):
    | {
        editId: string;
        editVersion: number;
        needsFacts: boolean;
        userSupplement?: string;
      }
    | undefined;
};

export interface ModelingTask {
  run(input: TaskRunInput): Promise<ModelingTaskResult>;
  resolveCitation(
    citation: ModelingCitation,
    signal?: AbortSignal,
  ): Promise<ModelingCitationResolution>;
}

type ReplayRequest = Extract<
  Extract<ModelingRequest, { name: 'rehearse' }>['arguments'],
  { mode: 'replay' }
>;

export interface ModelingWriteTurn {
  replayTargets(): { ref: ReplayRequest['ref']; title: string }[];
  deferReplay(
    request: ReplayRequest,
  ): ((base: ModelingBase) => ReplayRequest) | undefined;
  finish(
    outcome: 'completed' | 'needs_approval' | 'discard',
    signal: AbortSignal,
  ): Promise<ModelingExecuteResponse | undefined>;
}

export interface ModelingTaskOptions {
  port: ModelingPort & {
    bindAuthority?(): () => boolean;
    bindDraftAuthority?(): () => boolean;
    readDraftContext?: DraftContextReader;
    beginTurn?(): ModelingWriteTurn;
  };
  pi: PiModelingRunner;
  taskId: string;
  observe?: (event: ModelingTaskObservation) => void;
}

const readOnlyTools: Partial<Record<string, true>> = {
  get_state: true,
  read_guide: true,
  inspect: true,
  rehearse: true,
};
type ReadObstacle = Extract<
  ModelingTaskPause,
  'no_new_evidence' | 'invalid_arguments' | 'read_failed' | 'read_denied'
>;

export function createModelingTask({
  port,
  pi,
  taskId,
  observe,
}: ModelingTaskOptions): ModelingTask {
  let record: ModelingTaskRecord | undefined;
  let pending:
    | { operationId: string; status: 'unknown' }
    | { operationId: string; status: 'needs_approval'; started: number }
    | undefined;
  let draft:
    | {
        id: string;
        version: number;
        status: 'invalid' | 'needs_facts';
        program?: string;
      }
    | undefined;
  let active = false;
  let previousAuthority: (() => boolean) | undefined;
  let previousDraftAuthority: (() => boolean) | undefined;

  async function run(input: TaskRunInput): Promise<ModelingTaskResult> {
    if (active) throw Error('modeling.turn_active');
    if (!input.text.trim()) throw Error('modeling.empty_turn');
    active = true;
    const draftBaseline = record;
    const { turnId, text } = input;
    const signal = input.signal ?? new AbortController().signal;
    let writeCollision = false;
    let toolWindowOpen = true;
    let inflightFingerprint: string | undefined;
    let stagedInTurn = false;
    let turn: ModelingWriteTurn | undefined;
    let deferredReplay: ReturnType<ModelingWriteTurn['deferReplay']>;
    let replay: ModelingTaskResult['replay'];
    let committedInTurn = false;
    const start = performance.now();
    let lastProgress = start;
    let maxProgressGapMs = 0;
    let firstCommitMs: number | undefined;
    let approvalWaitMs: number | undefined;
    let writeAttempts = 0;
    let repairs = 0;
    let recovered = false;
    let usage: Extract<ScopedObservation, { kind: 'turn' }>['usage'];
    const progress: ModelingExecuteResponse[] = [];
    let authorizationLost = false;
    let boundAuthority: (() => boolean) | undefined;
    function isAuthorized() {
      if (
        !authorizationLost &&
        (boundAuthority ? !boundAuthority() : port.isAuthorized?.() === false)
      ) {
        authorizationLost = true;
        record = undefined;
        draft = undefined;
      }
      return !authorizationLost;
    }
    const emit = (event: ScopedObservation) => {
      try {
        observe?.({ ...event, taskId, turnId });
      } catch {
        return;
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
        return { status: 'failed', reason: 'permission' };
      }
      const state = await readState();
      if (state.status !== 'ok') {
        record = undefined;
        return { status: 'failed', reason: 'permission' };
      }
      if (input.review && !sameModelingBase(input.review.base, state.base))
        return { status: 'paused', reason: 'stale' };
      if (
        !draftBaseline ||
        !sameModelingBase(draftBaseline.base, state.base) ||
        !sameModelingRef(draftBaseline.model, state.data.model) ||
        draftBaseline.mode !== state.data.mode
      ) {
        draft = undefined;
      }
      const preparation = prepareModelingTaskTurn(state, input, record);
      if (preparation.conflict)
        return { status: 'paused', reason: 'selection_conflict' };
      const activeRecord = preparation.record;
      record = activeRecord;
      for (const decision of activeRecord.decisions) {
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
        if (receipt.status === 'invalid' || receipt.status === 'needs_facts') {
          const unchanged =
            draft?.id === receipt.editId &&
            draft.version === receipt.editVersion;
          draft = {
            id: receipt.editId,
            version: receipt.editVersion,
            status:
              unchanged && draft?.status === 'needs_facts'
                ? 'needs_facts'
                : receipt.status,
            program: unchanged ? draft?.program : undefined,
          };
        } else {
          draft = undefined;
        }
        progress.push(receipt);
        recovered = true;
        notifyProgress();
        const current = await readState();
        if (
          current.status !== 'ok' ||
          !sameModelingBase(current.base, state.base)
        )
          return { status: 'paused', reason: 'stale' };
      }
      const { mode: boundMode, model: boundModel } = state.data;
      const boundBase = state.base;
      const mode =
        input.discussionOnly ||
        input.review?.context.intent === 'discussion' ||
        (!input.review && discussionRequest(text))
          ? 'R'
          : boundMode;
      const names = new Set<string>(
        modelingProtocol.listTools(mode).map((tool) => tool.name),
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
      let obstacle: ReadObstacle | undefined;
      let batchProgress = false;
      let batchObstacle: ReadObstacle | undefined;
      let stalled = false;
      let rehearsed = false;
      let rehearsedSimulation = false;
      const reads = new Map<string, string | undefined>();
      const readCalls = new Map<string, string>();
      const restoredReads = new Set<string>();
      const operationReceipts = new Map<string, string>();
      const readOnlyWrites = new Set<string>();
      let recoverGuideIndex = false;
      const focus = input.focus?.ref ?? activeRecord.target;
      let slice: IssuedModelingSource[] | undefined;
      const focusedSources: Pick<ModelingCitation, 'ref' | 'field'>[] = [];
      let currentFocus: unknown;
      const relatedResults: object[] = [];
      const disputeRef = mode === 'R' ? input.review?.disputeRef : undefined;
      let checkedFocusedField = false;
      let nextSlice: object | undefined;
      let existingReview: { ref: ModelingRef; summary: string } | undefined;
      const noteObstacle = (reason: ReadObstacle) => {
        obstacle = batchObstacle = reason;
      };
      const madeProgress = () => {
        obstacle = undefined;
        batchProgress = true;
        restoredReads.clear();
        notifyProgress();
      };
      const invalidArguments = (
        name: string,
        args: unknown,
        callId: string,
        started: number,
      ) => {
        if (
          name === 'execute' &&
          (stagedInTurn || pending?.status === 'unknown') &&
          (!args ||
            typeof args !== 'object' ||
            !('intent' in args) ||
            args.intent !== 'preview')
        )
          writeCollision = true;
        if (name === 'read_guide') recoverGuideIndex = true;
        noteObstacle('invalid_arguments');
        toolEvent(name, callId, started, 'invalid_arguments', false);
      };
      const clauses = text
        .trim()
        .split(/[，。！？；,.!?;\n]+/u)
        .map((clause) => clause.trim())
        .filter(Boolean);
      const unknownAnswer =
        /^(?:我)?(?:不知道|不清楚|不确定|还没核实|暂时无法确认)$|^(?:i (?:do not|don['’]t) know|(?:i['’]m )?not sure)$/iu;
      const stopRequest =
        /^(?:请\s*)?(?:停止|先不讨论|暂时不讨论|不用再问|不再追问|到这里为止|(?:先)?停在这里|(?:请)?不要再(?:问|追问))$|^(?:please\s+)?(?:stop(?: here)?|(?:do not|don['’]t) (?:ask again|ask any more questions))$/iu;
      const noChanges =
        /^(?:请\s*)?(?:先)?(?:不要|别|不允许)(?:修改|变更|改动|编辑|写入)(?:模型|规则|任何内容)?$|^(?:please\s+)?(?:do not|don['’]t) (?:change|edit|modify)(?: (?:the model|anything))?$/iu;
      const stop =
        clauses.some((clause) => stopRequest.test(clause)) &&
        clauses.every(
          (clause) =>
            stopRequest.test(clause) ||
            unknownAnswer.test(clause) ||
            noChanges.test(clause),
        );
      const unknownOnly =
        !!activeRecord.unresolved.length &&
        clauses.length === 1 &&
        unknownAnswer.test(clauses[0]);
      if (stop || (mode === 'R' && unknownOnly)) {
        activeRecord.unresolved = [];
        return {
          status: 'completed',
          answer: {
            answer: stop ? '这轮先到这里。' : '这项先留待核对。',
            citations: [],
            unresolved: [],
          },
        };
      }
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
      const fields = input.focus?.fields?.length
        ? input.focus.fields.slice(0, MODELING_INSPECT_MAX_LIMIT)
        : focus?.kind === 'context'
          ? ['label', 'kind']
          : undefined;
      const focusedField =
        !!input.review &&
        mode === 'R' &&
        input.focus?.ref.kind === 'step' &&
        fields?.length === 1;
      if (
        focus &&
        (focus.kind === 'step' ||
          fields ||
          (mode === 'R' && focus.kind === 'story'))
      ) {
        const query = {
          view: 'sources',
          ref: focus,
          fields,
          depth: 0,
          limit: fields?.length ?? 12,
        };
        const response = ModelingInspectResponseSchema.parse(
          await port.call('inspect', query, signal),
        );
        if (response.status === 'ok' && response.data.view === 'sources') {
          if (!sameModelingBase(response.base, state.base))
            return { status: 'paused', reason: 'stale' };
          if (focusedField) focusedSources.push(...response.data.items);
          slice = citations.collect(response.base, response.data.items);
          currentFocus = response.data.focus;
          if (carriedSources.length && !fields) {
            const carried = new Set(
              carriedSources
                .filter(
                  (s) =>
                    response.data.view === 'sources' &&
                    response.data.items.some((item) =>
                      sameModelingRef(item.ref, s.ref),
                    ),
                )
                .map((s) => s.field),
            );
            for (const derived of response.data.focus?.derived ?? []) {
              if (!derived.inputs.some((field) => carried.has(field))) continue;
              const output = ModelingInspectResponseSchema.parse(
                await port.call(
                  'inspect',
                  {
                    view: 'sources',
                    ref: derived.ref,
                    fields: [derived.field],
                    depth: 0,
                    limit: 1,
                  },
                  signal,
                ),
              );
              if (output.status === 'stale')
                return { status: 'paused', reason: 'stale' };
              if (output.status !== 'ok' || output.data.view !== 'sources')
                continue;
              if (!sameModelingBase(output.base, state.base))
                return { status: 'paused', reason: 'stale' };
              const [item] = output.data.items;
              if (
                !item ||
                item.field !== derived.field ||
                item.origin?.valueSource.kind !== 'derivation'
              )
                continue;
              const [source] = citations.collect(output.base, [item]);
              if (source)
                relatedResults.push({ evidence: derived.evidence, ...source });
            }
          }
          let cursor = response.data.nextCursor;
          if (
            mode === 'R' &&
            (input.business || input.review || focusedField)
          ) {
            const visited = new Set<string>();
            const lineage: DiscoveryCandidate<{
              view: 'sources';
              ref: ModelingRef;
              fields?: string[];
              depth: number;
              limit: number;
              cursor?: string;
            }>[] = [];
            const queueSources = (items: readonly IssuedModelingSource[]) => {
              if (!fields?.length && !input.review) return;
              for (const { origin, declaration } of items) {
                const source = origin?.valueSource;
                const inputs =
                  source?.kind === 'derivation'
                    ? [
                        ...source.inputs,
                        { ref: source.rule, field: 'expression' },
                      ]
                    : source?.kind === 'reference'
                      ? [source]
                      : [];
                for (const input of [
                  ...inputs,
                  ...(declaration
                    ? [{ ref: declaration.rule, field: 'expression' }]
                    : []),
                ]) {
                  const id = discoveryKey(
                    input.ref.kind,
                    input.ref.id,
                    input.field,
                  );
                  if (
                    visited.has(id) ||
                    lineage.some((candidate) => candidate.id === id)
                  )
                    continue;
                  lineage.push({
                    id,
                    fingerprint: id,
                    action: 'inspect',
                    impact: 'high',
                    reason: '沿当前字段的引用核对依据。',
                    evidenceRefs: [input.ref.id],
                    target: {
                      view: 'sources',
                      ref: input.ref,
                      fields: [input.field],
                      depth: 0,
                      limit: 1,
                    },
                  });
                }
              }
            };
            queueSources(slice);
            while (cursor || lineage.length) {
              const page: (typeof lineage)[number] | undefined = cursor
                ? {
                    id: discoveryKey(focus.id, cursor),
                    fingerprint: cursor,
                    action: 'inspect',
                    impact: 'required',
                    reason: '查完当前目标的来源，再判断是否需要询问。',
                    evidenceRefs: [focus.id],
                    target: { ...query, view: 'sources', cursor },
                  }
                : undefined;
              const nextAction = selectDiscovery(
                page ? [page, ...lineage] : lineage,
                { intent: 'answer' },
              );
              if (!nextAction) break;
              if (visited.has(nextAction.id))
                return { status: 'paused', reason: 'no_new_evidence' };
              if (!page && visited.size >= 24) break;
              visited.add(nextAction.id);
              const index = lineage.indexOf(nextAction);
              if (index >= 0) lineage.splice(index, 1);
              signal.throwIfAborted();
              if (!isAuthorized())
                return { status: 'failed', reason: 'permission' };
              const next = ModelingInspectResponseSchema.parse(
                await port.call('inspect', nextAction.target, signal),
              );
              if (
                next.status === 'stale' ||
                (next.status === 'ok' &&
                  !sameModelingBase(next.base, state.base))
              )
                return { status: 'paused', reason: 'stale' };
              if (next.status !== 'ok' || next.data.view !== 'sources') {
                if (nextAction === page)
                  return { status: 'paused', reason: 'read_failed' };
                continue;
              }
              const sources = citations.collect(next.base, next.data.items);
              if (nextAction === page) {
                cursor = next.data.nextCursor;
                slice.push(...sources);
                if (focusedField) focusedSources.push(...next.data.items);
              } else relatedResults.push(...sources);
              queueSources(sources);
            }
          }
          if (cursor) nextSlice = { ...query, cursor };
          checkedFocusedField = focusedField && !cursor;
        } else if (response.status === 'stale')
          return { status: 'paused', reason: 'stale' };
      }
      if (disputeRef) {
        signal.throwIfAborted();
        if (!isAuthorized()) return { status: 'failed', reason: 'permission' };
        const response = ModelingInspectResponseSchema.parse(
          await port.call(
            'inspect',
            {
              view: 'sources',
              ref: disputeRef,
              depth: 0,
              limit: MODELING_INSPECT_MAX_LIMIT,
            },
            signal,
          ),
        );
        if (response.status === 'denied')
          return { status: 'failed', reason: 'permission' };
        if (
          response.status === 'stale' ||
          !sameModelingBase(response.base, boundBase)
        )
          return { status: 'paused', reason: 'stale' };
        if (
          response.status !== 'ok' ||
          response.data.view !== 'sources' ||
          response.data.nextCursor
        )
          return { status: 'paused', reason: 'read_failed' };
        relatedResults.push(
          ...citations.collect(response.base, response.data.items, true),
        );
      }
      if (
        mode === 'R' &&
        input.business &&
        focus?.kind === 'step' &&
        !input.review
      ) {
        const impactQuery = {
          view: 'impact',
          ref: focus,
          limit: MODELING_INSPECT_MAX_LIMIT,
        };
        let cursor: string | undefined;
        const seen = new Set<string>();
        const alternatives: DiscoveryCandidate<{
          ref: ModelingRef;
          summary: string;
        }>[] = [];
        do {
          signal.throwIfAborted();
          if (!isAuthorized())
            return { status: 'failed', reason: 'permission' };
          const response = ModelingInspectResponseSchema.parse(
            await port.call('inspect', { ...impactQuery, cursor }, signal),
          );
          if (
            response.status === 'stale' ||
            (response.status === 'ok' &&
              !sameModelingBase(response.base, boundBase))
          )
            return { status: 'paused', reason: 'stale' };
          if (response.status !== 'ok' || response.data.view !== 'impact')
            break;
          for (const item of response.data.items) {
            if (item.ref.kind !== 'dispute' && item.ref.kind !== 'assumption')
              continue;
            if (
              item.ref.kind === 'assumption' &&
              !state.data.pending.some(({ ref }) =>
                sameModelingRef(ref, item.ref),
              )
            )
              continue;
            alternatives.push({
              id: item.ref.id,
              fingerprint: item.ref.id,
              action: 'review',
              impact: item.ref.kind === 'dispute' ? 'high' : 'located',
              reason: item.summary,
              evidenceRefs: [focus.id],
              target: item,
            });
          }
          cursor = response.data.nextCursor;
          if (cursor && seen.has(cursor)) break;
          if (cursor) seen.add(cursor);
        } while (cursor && seen.size < 8);
        existingReview = selectDiscovery(alternatives)?.target;
      }
      const canWrite = offered.has('execute');
      const target = canWrite ? input.readDraftTarget?.(boundBase) : undefined;
      if (canWrite && input.readDraftTarget) {
        draft = target && {
          id: target.editId,
          version: target.editVersion,
          status: target.needsFacts ? 'needs_facts' : 'invalid',
          program:
            draft?.id === target.editId && draft.version === target.editVersion
              ? draft.program
              : undefined,
        };
      }
      const readableDraft =
        canWrite && draft?.program !== undefined ? draft : undefined;
      const userSupplement = target?.userSupplement;
      const brief =
        canWrite && !input.review && !draft && !recovered
          ? firstDraftBrief(
              text,
              input.materials,
              !!focus,
              input.followPrevious,
            )
          : undefined;
      const patternHints = brief ? draftPatternHints(brief) : undefined;
      const reuse = brief
        ? await port.readDraftContext?.(
            { base: boundBase, model: boundModel, brief },
            signal,
          )
        : undefined;
      if (reuse?.status === 'stale')
        return { status: 'paused', reason: 'stale' };
      signal.throwIfAborted();
      if (!isAuthorized() || reuse?.status === 'denied')
        return { status: 'failed', reason: 'permission' };
      let outcome: Result | undefined;
      let approvalExplanation: 'answering' | 'attempted_tool' | undefined;
      const reviewKind = input.review?.context.review.kind;
      const evolutionReview =
        reviewKind === 'variation' || reviewKind === 'comparison';
      const business = input.business && boundMode === 'R' && !input.review;
      const selected = input.focus?.ref.kind;
      const canSuggestStoryChange =
        business &&
        !preparation.context.state.targetAndSelectionDiffer &&
        (selected === 'story' || selected === 'step');
      const transport = await pi.run({
        taskId,
        turnId,
        signal,
        instructions: [
          MODELING_TASK_INSTRUCTIONS,
          '【引用格式】{{src_…}} 会把该字段的值插入正文，仅用于文字原话、数值、时点或金额。说明引用关系、举证链、规则等时，先用业务语言描述证据支持的内容，再紧跟 {{cite:src_…}}，只插入来源标记，不插入对象、数组、内部标识或公式。两种写法都必须把原 citation 列入 citations。不能把模型声明或用户口述当作实际发生的事实。',
          disputeRef &&
            '【核对争议】relatedResults 中的争议来源绑定本轮审阅项。用 claim 说明双方说法、用 evidenceChain 核对哪份原件及其字段能举证。所选字段未读到取值时，只能说明目前不能确认；不得借用其他字段、单据或口述填值。不要另找争议或要求用户重报说法。',
          input.review && MODELING_REVIEW_INSTRUCTIONS,
          evolutionReview && EVOLUTION_REVIEW_INSTRUCTIONS,
          patternHints && firstDraftInstructions(patternHints.guides),
          MODELING_ACTIVE_GAP_INSTRUCTIONS,
          business && MODELING_BUSINESS_DISCUSSION_INSTRUCTIONS,
          canSuggestStoryChange && MODELING_STORY_INTENT_INSTRUCTIONS,
        ]
          .filter(Boolean)
          .join('\n'),
        onTraceSpan: input.onTraceSpan,
        traceSpan: input.traceSpan,
        onStream:
          input.onStream &&
          ((event) => {
            try {
              input.onStream?.(event);
            } catch {
              return;
            }
          }),
        input: {
          question: text,
          ...preparation.context,
          state: {
            ...preparation.context.state,
            mode,
            ...(input.review && { pending: [] }),
          },
          decisions: record.decisions,
          materials: input.materials,
          ...(input.review && { reviewContext: input.review.context }),
          ...(patternHints && {
            draftingContext: {
              patternHints,
              ...(reuse?.status === 'ok' && { existing: reuse.reuse }),
            },
          }),
          currentSlice: slice,
          currentFocus,
          nextSlice,
          ...(checkedFocusedField &&
            !focusedSources.length && { focusedFieldMissing: true }),
          ...(existingReview && { existingReview }),
          ...(carriedSources.length > 0 && { carriedSources }),
          ...(relatedResults.length > 0 && { relatedResults }),
          operationId: canWrite ? randomUUID() : undefined,
          draft:
            readableDraft && userSupplement && userSupplement !== text
              ? { ...readableDraft, userSupplement }
              : readableDraft,
          ...(!readableDraft &&
            userSupplement &&
            userSupplement !== text && { userSupplement }),
          ...(mode !== 'R' &&
            !input.review &&
            progress.length > 0 && {
              recovered: progress,
            }),
        },
        tools,
        beforeGeneration(request) {
          if (signal.aborted || !isAuthorized() || denied || writeCollision)
            return 0;
          const approval = input.review && pause === 'needs_approval';
          if (pause && (!approval || approvalExplanation === 'attempted_tool'))
            return 0;
          if (request.tools.some((name) => !offered.has(name))) {
            denied = true;
            return 0;
          }
          if (batchProgress) {
            stalled = false;
            obstacle = undefined;
          } else if (batchObstacle) {
            if (stalled) {
              pause = batchObstacle;
              return 0;
            }
            stalled = true;
          }
          if (request.maxOutput <= 0 || request.maxOutput < request.minOutput) {
            if (!approval) pause = 'context_overflow';
            return 0;
          }
          if (approval) approvalExplanation = 'answering';
          batchProgress = false;
          batchObstacle = undefined;
          return request.maxOutput;
        },
        generationFinished(generation) {
          if (!observe) return;
          const reported = generation.usage;
          if (!reported) {
            emit({ kind: 'generation', ...generation });
            return;
          }
          const { input, output, cacheRead, cacheWrite } = reported;
          if (
            ![input, output, cacheRead, cacheWrite].every(
              (value) => Number.isSafeInteger(value) && value >= 0,
            ) ||
            !Number.isSafeInteger(input + cacheRead + cacheWrite)
          ) {
            emit({ kind: 'generation', ...generation, usage: undefined });
            return;
          }
          usage ??= {
            inputTokens: 0,
            outputTokens: 0,
            reportedGenerations: 0,
          };
          usage.inputTokens += input + cacheRead + cacheWrite;
          usage.outputTokens += output;
          usage.reportedGenerations++;
          emit({ kind: 'generation', ...generation });
        },
        forgetReadResults(callIds) {
          for (const id of callIds) {
            const fingerprint = readCalls.get(id);
            if (fingerprint === undefined) continue;
            if (reads.get(fingerprint) === id)
              reads.set(fingerprint, undefined);
            readCalls.delete(id);
          }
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
          if (approvalExplanation === 'answering')
            approvalExplanation = 'attempted_tool';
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
        toolRejected(name, args, callId) {
          if (
            toolWindowOpen &&
            !signal.aborted &&
            !denied &&
            !pause &&
            offered.has(name)
          )
            invalidArguments(name, args, callId, performance.now());
        },
        async call(name, args, callId, toolSignal) {
          if (!toolWindowOpen) return { status: 'stopped' };
          const started = performance.now();
          if (
            !isAuthorized() ||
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
          const parsed = modelingProtocol.parseRequest(mode, name, args);
          if (!parsed.ok) {
            if ('denied' in parsed) {
              denied = true;
              toolEvent(name, callId, started, 'denied', false);
              return parsed.denied;
            }
            invalidArguments(name, args, callId, started);
            return {
              status: 'invalid_arguments',
              issues: parsed.error.issues?.slice(0, 8),
              ...(name === 'read_guide'
                ? {
                    next: { path: 'index' },
                  }
                : {
                    next: '按工具参数定义和 issues 的路径纠正；复制本轮基线与 ref，不要原样重试。',
                  }),
            };
          }
          const { request } = parsed;
          const write =
            request.name === 'execute' ? request.arguments : undefined;
          const automaticRepair = draft?.status !== 'needs_facts';
          if (stagedInTurn && request.name === 'rehearse') {
            const resolveReplay =
              request.arguments.mode === 'replay' &&
              !deferredReplay &&
              turn?.deferReplay(request.arguments);
            if (resolveReplay) {
              deferredReplay = resolveReplay;
              madeProgress();
              toolEvent(name, callId, started, 'deferred', false);
              return {
                status: 'deferred',
                next: '不要重复请求；保存及正式回放由宿主回执说明，回答只谈本次业务内容。',
              };
            }
            noteObstacle('no_new_evidence');
            toolEvent(name, callId, started, 'not_executed', false);
            return {
              status: 'not_executed',
              next: '候选演练见 rehearsals；请使用当前基线内有效的流程引用，每轮只安排一次保存后回放。',
            };
          }
          if (write) {
            const fingerprint =
              write.intent === 'apply'
                ? digestCanonicalJson({ ...write, requireRehearsal: true })
                : undefined;
            if (committedInTurn && write.intent === 'apply') {
              toolEvent(
                name,
                callId,
                started,
                'turn.single_candidate',
                false,
                write.operationId,
              );
              writeCollision = true;
              return {
                status: 'not_executed',
                next: '本轮不能再写入。只说明尚未完成的业务改动；保存由宿主回执说明。',
              };
            }
            if (pending) {
              if (
                write.intent === 'apply' &&
                (pending.operationId !== write.operationId ||
                  inflightFingerprint !== fingerprint)
              )
                writeCollision = true;
              toolEvent(
                name,
                callId,
                started,
                'write_in_progress',
                false,
                write.operationId,
              );
              return {
                status: 'write_in_progress',
                next: '等待之前的写入回执，不要并行提交。',
              };
            }
            if (
              draft?.program !== undefined &&
              (!('edits' in write) ||
                draft.id !== write.editId ||
                draft.version !== write.editVersion)
            ) {
              noteObstacle('invalid_arguments');
              toolEvent(
                name,
                callId,
                started,
                'draft_required',
                false,
                write.operationId,
              );
              return {
                status: 'draft_required',
                editId: draft.id,
                editVersion: draft.version,
                next: '用 editId、editVersion 和 edits:[{find,replace}] 修补原稿，不要另送 program。',
              };
            }
            if (write.intent === 'apply') {
              write.requireRehearsal = true;
              inflightFingerprint = fingerprint;
              pending = { operationId: write.operationId, status: 'unknown' };
            } else {
              delete write.requireRehearsal;
            }
          }
          try {
            const raw = await port.call(
              request.name,
              request.arguments,
              toolSignal,
            );
            const checkedRequest =
              port.beginTurn &&
              request.name === 'execute' &&
              request.arguments.intent === 'apply' &&
              raw &&
              typeof raw === 'object' &&
              'status' in raw &&
              raw.status === 'previewed'
                ? {
                    ...request,
                    arguments: {
                      ...request.arguments,
                      intent: 'preview' as const,
                    },
                  }
                : request;
            const validated = modelingProtocol.serializeResponse(
              checkedRequest,
              raw,
            );
            if (!validated.ok) throw Error('modeling.response_invalid');
            const response = validated.result;
            const operation = write
              ? ModelingExecuteResponseSchema.parse(response)
              : undefined;
            const versionMismatch =
              operation?.status === 'invalid' &&
              operation.diagnostics.some(
                ({ code }) => code === 'patch.version',
              );
            const rejectedPatch =
              write &&
              'edits' in write &&
              operation?.status === 'invalid' &&
              (versionMismatch || operation.editVersion === write.editVersion);
            if (operation && write) {
              if (write.intent === 'apply' && operation.status !== 'unknown')
                pending = undefined;
              const { operationId, ...result } = operation;
              const receipt = digestCanonicalJson(result);
              const source =
                operation.status === 'previewed' ||
                operation.status === 'unchanged'
                  ? digestCanonicalJson([
                      write.intent,
                      write.base,
                      'program' in write
                        ? write.program
                        : [write.editId, write.editVersion, write.edits],
                    ])
                  : undefined;
              const readOnlyReceipt = source && `${write.intent}:${receipt}`;
              if (
                operationReceipts.get(operationId) === receipt ||
                (source && readOnlyWrites.has(source)) ||
                (readOnlyReceipt && readOnlyWrites.has(readOnlyReceipt))
              ) {
                noteObstacle(
                  rejectedPatch ? 'invalid_arguments' : 'no_new_evidence',
                );
                toolEvent(
                  name,
                  callId,
                  started,
                  'duplicate_write',
                  true,
                  operationId,
                );
                return {
                  status: 'duplicate_write',
                  operationId,
                  next: stagedInTurn
                    ? '这是未保存候选，不要再次提交 apply。结束回答，只说明业务内容。'
                    : operation.status === 'unchanged'
                      ? '没有改动，不需要再次提交。说明模型已经符合本次要求。'
                      : operation.status === 'previewed'
                        ? '已预览相同候选。使用已有结果；如果用户要求保存，提交 apply，不重复预览。'
                        : '这项操作已返回相同回执；按已有结果继续，不要再送同一请求。',
                };
              }
              operationReceipts.set(operationId, receipt);
              if (source && readOnlyReceipt) {
                readOnlyWrites.add(source);
                readOnlyWrites.add(readOnlyReceipt);
              }
              progress.push(operation);
              if (rejectedPatch) noteObstacle('invalid_arguments');
              else madeProgress();
              if (
                'edits' in write &&
                automaticRepair &&
                !rejectedPatch &&
                operation.status !== 'stale' &&
                operation.status !== 'denied' &&
                operation.status !== 'unknown' &&
                (operation.status !== 'needs_facts' ||
                  operation.editVersion !== write.editVersion)
              )
                repairs++;
              if (operation.status === 'committed') {
                committedInTurn = true;
                firstCommitMs ??= performance.now() - start;
                draft = undefined;
                rehearsed = false;
                lastBase = operation.base;
                reads.clear();
                readCalls.clear();
              } else if (
                operation.status === 'invalid' ||
                operation.status === 'needs_facts'
              ) {
                const sameDraft = draft?.id === operation.editId;
                let program = sameDraft ? draft?.program : undefined;
                if (versionMismatch) {
                  program = undefined;
                } else if ('program' in write) {
                  if (!sameDraft) program = write.program;
                } else if (
                  program !== undefined &&
                  operation.editVersion === write.editVersion + 1
                ) {
                  for (const { find, replace } of write.edits)
                    program = program.replace(find, () => replace);
                }
                draft = {
                  id: operation.editId,
                  version: operation.editVersion,
                  status:
                    rejectedPatch && draft?.status === 'needs_facts'
                      ? 'needs_facts'
                      : operation.status,
                  program,
                };
                if (operation.status === 'needs_facts') {
                  const required = selectRequiredFact(
                    operation.questions,
                    operation.editId,
                  );
                  activeRecord.unresolved = required ? [required] : [];
                  pause = 'needs_facts';
                } else if (operation.repairBlocked) pause = 'repair_stalled';
              } else if (operation.status === 'needs_approval') {
                draft = undefined;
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
              } else if (operation.status === 'stale') {
                draft = undefined;
                pause = 'stale';
              } else if (operation.status === 'denied') {
                if (operation.reason === 'scope.denied') draft = undefined;
                denied = true;
              } else draft = undefined;
            }
            const counts =
              'compiledCount' in response
                ? {
                    compiledCount: response.compiledCount,
                    totalCount: response.totalCount,
                  }
                : undefined;
            const report = (status: string) =>
              toolEvent(
                name,
                callId,
                started,
                status,
                true,
                write?.operationId,
                counts,
              );
            if (operation) {
              report(operation.status);
              if (operation.status === 'committed') {
                return {
                  ...operation,
                  next: '用业务语言概括改动及未决的关键口径。只有用户要求正式回放才用新版本引用调用 rehearse；保存、检查及正式回放的状态以宿主回执为准，不在回答中重述。',
                };
              }
              if (operation.status === 'previewed') {
                if (write?.intent === 'apply') {
                  stagedInTurn = true;
                  return {
                    status: operation.status,
                    operationId: operation.operationId,
                    committed: false,
                    replayTargets: turn?.replayTargets(),
                    rehearsals: operation.rehearsals
                      ?.slice(0, 3)
                      .map((report) => ({
                        ...report,
                        gaps: report.gaps.slice(0, 3),
                      })),
                    next: '这是未保存候选，不要再次执行 apply。只说明拟建模的业务动作、示例结果、演练暴露的业务缺口和关键待确认口径（备选及影响）。模拟样本不是历史凭证。不要预测或复述保存和正式回放状态。',
                  };
                }
                return {
                  ...operation,
                  next: '未保存。对照业务目标查看 diff 和临时演练 rehearsals，区分新增缺口（introduced:true）与原有缺口；没有演练摘要不等于回放通过。若结果符合目标且用户要求保存，用同一 program 和新 UUID 提交 apply，不用预览回执当作工作稿。',
                };
              }
              if (operation.status === 'needs_approval' && input.review) {
                return {
                  ...operation,
                  next: '不要再用工具。说明哪项业务保护需要保留，并给贴合当前流程的一个假设场景，在同一组条件下比较变更前后；不要把假设说成实际发生，也不复述审批和保存回执。',
                };
              }
              if (operation.status === 'invalid' && !operation.repairBlocked) {
                return {
                  ...operation,
                  next: rejectedPatch
                    ? '这次修补未应用。用返回的 editId/editVersion 和新 UUID 按 diagnostics 修正替换，确保每个 find 在该步骤中唯一匹配。'
                    : '未保存。按 diagnostics 的源码位置，用返回的 editId/editVersion 和新 UUID 局部修补；需要新业务事实则询问，不猜测，也不另起整稿。',
                };
              }
              return operation;
            }
            if (response.status === 'denied') {
              noteObstacle('read_denied');
              report(response.status);
              return {
                ...response,
                next: '无需重试；改用已授权的对象或视图，不要猜测证据。',
              };
            }
            if (
              'base' in response &&
              !sameModelingBase(response.base, lastBase)
            ) {
              pause = 'stale';
              report('stale');
              return { status: 'stale', reason: 'baseline.changed' };
            }
            if (response.status === 'stale') {
              noteObstacle('invalid_arguments');
              if (request.name === 'read_guide') {
                report(response.status);
                return response;
              }
              if (response.reason === 'cursor.expired') {
                report('invalid_arguments');
                return {
                  status: 'invalid_arguments',
                  reason: response.reason,
                  next: '删除 cursor 参数后从第一页读取。只有继续相同查询时才能传入上页返回的 nextCursor，不使用版本号或引用。',
                };
              }
              report(response.status);
              return {
                ...response,
                next: '引用或游标无效；用现有真实 ref 定向检索，或保持原参数从第一页重查。',
              };
            }
            if (response.status !== 'ok') {
              if (response.status === 'invalid_arguments') {
                recoverGuideIndex = true;
                noteObstacle('invalid_arguments');
              }
              report(response.status);
              return response;
            }
            const data = response.data;
            const empty = 'items' in data && data.items.length === 0;
            const guide =
              request.name === 'read_guide' && 'path' in data && data;
            const indexRetry =
              guide && guide.path === 'index' && recoverGuideIndex;
            if (indexRetry) recoverGuideIndex = false;
            const pagingTarget =
              request.name === 'inspect' &&
              'view' in data &&
              data.view === 'sources' &&
              data.nextCursor
                ? request.arguments.ref
                : undefined;
            const fingerprint = guide
              ? `guide:${guide.version}:${guide.path}`
              : digestCanonicalJson([
                  request.name,
                  empty ? request.arguments : pagingTarget,
                  'nextCursor' in data
                    ? { ...data, nextCursor: undefined }
                    : data,
                ]);
            if (!indexRetry && reads.get(fingerprint) !== undefined) {
              noteObstacle('no_new_evidence');
              report('duplicate_read');
              return {
                status: 'duplicate_read',
                next: guide
                  ? '这页指南已读取；按现有指引继续，或选择 related 中的相关路径。'
                  : '已有相同结果；用已有引用回答、提交已明确的修改，或换一个能取得目标证据的查询。',
              };
            }
            if (!reads.has(fingerprint)) madeProgress();
            else if (!indexRetry) {
              if (restoredReads.has(fingerprint))
                noteObstacle('no_new_evidence');
              else restoredReads.add(fingerprint);
            }
            reads.set(fingerprint, callId);
            readCalls.set(callId, fingerprint);
            report(empty ? 'empty' : response.status);
            if ('mode' in response) {
              rehearsed = true;
              rehearsedSimulation ||= response.provenance === 'simulation';
            }
            if ('view' in data && data.view === 'sources') {
              const items = citations.collect(response.base, data.items, true);
              return { ...response, data: { ...data, items } };
            }
            return response;
          } catch {
            toolEvent(
              name,
              callId,
              started,
              write?.intent === 'apply' ? 'unknown' : 'failed',
              true,
              write?.operationId,
            );
            if (write?.intent === 'apply') {
              pending = { operationId: write.operationId, status: 'unknown' };
              pause = 'write_unknown';
              const receipt = unknown(write.operationId);
              progress.push(receipt);
              return receipt;
            }
            noteObstacle('read_failed');
            return {
              status: 'failed',
              next: '工具未能返回有效结果；核对可用选区或换一条查询路径，不把失败当作事实缺失。',
            };
          }
        },
      });
      toolWindowOpen = false;
      return outcome ?? complete(transport);

      async function complete(result: PiModelingTurnResult): Promise<Result> {
        if (signal.aborted || result.stopReason === 'cancelled')
          return { status: 'cancelled' };
        if (!isAuthorized() || denied)
          return { status: 'failed', reason: 'permission' };
        if (writeCollision) return { status: 'paused', reason: 'incomplete' };
        const approval = input.review && pause === 'needs_approval';
        if (approval) {
          const explanation =
            approvalExplanation === 'attempted_tool'
              ? undefined
              : await completeAnswer(result);
          if (
            (explanation?.status === 'paused' &&
              explanation.reason === 'stale') ||
            (explanation?.status === 'failed' &&
              explanation.reason === 'permission')
          )
            return explanation;
          return {
            status: 'paused',
            reason: 'needs_approval',
            ...(explanation?.status === 'completed' && {
              answer: explanation.answer,
            }),
          };
        }
        if (pause) return { status: 'paused', reason: pause };
        return completeAnswer(result);
      }

      async function completeAnswer(
        result: PiModelingTurnResult,
      ): Promise<Result> {
        if (result.stopReason === 'provider_error')
          return {
            status: 'failed',
            reason: 'provider_error',
            message: result.message,
          };
        if (result.stopReason === 'context_overflow')
          return { status: 'paused', reason: 'context_overflow' };
        if (result.stopReason === 'max_tokens')
          return { status: 'paused', reason: 'output_truncated' };
        if (result.stopReason !== 'end_turn')
          return { status: 'paused', reason: 'incomplete' };
        if (progress.at(-1)?.status === 'invalid')
          return { status: 'paused', reason: 'repair_stalled' };
        const answer = parseModelingAnswer(result.text);
        if (!answer) return { status: 'invalid_answer', reason: 'shape' };
        const intent =
          canSuggestStoryChange && !answer.unresolved.length
            ? answer.intent
            : undefined;
        if (input.business && answer.unresolved.length > 1)
          return { status: 'invalid_answer', reason: 'shape' };
        const supported =
          input.review?.context.review.kind === 'assumption' ||
          (input.review && pause === 'needs_approval') ||
          rehearsed ||
          progress.some(
            ({ status }) =>
              status === 'committed' ||
              status === 'previewed' ||
              status === 'unchanged',
          );
        if (!answer.citations.length && !supported) {
          if (obstacle) return { status: 'paused', reason: obstacle };
          if (!intent && !answer.unresolved.length)
            return { status: 'invalid_answer', reason: 'unsupported' };
        }
        notifyValidation('sources');
        const resolved = await citations.verify(answer.citations, port, signal);
        if (!resolved) return { status: 'invalid_answer', reason: 'citation' };
        const citesDispute = resolved.citations.some(
          ({ ref, field }) =>
            sameModelingRef(ref, disputeRef) &&
            (field === 'claim' || field === 'evidenceChain'),
        );
        const missingDisputeField =
          checkedFocusedField && !focusedSources.length && citesDispute;
        if (
          (disputeRef &&
            (!citesDispute ||
              resolved.citations.some(
                ({ ref, origin }) =>
                  (ref.kind === 'dispute' &&
                    !sameModelingRef(ref, disputeRef)) ||
                  (missingDisputeField &&
                    !sameModelingRef(ref, disputeRef) &&
                    !sameModelingRef(origin?.step, focus)),
              ))) ||
          (focusedField &&
            !answer.unresolved.length &&
            !missingDisputeField &&
            !resolved.citations.some((citation) =>
              focusedSources.some(
                (source) =>
                  citation.field === source.field &&
                  sameModelingRef(citation.ref, source.ref),
              ),
            ))
        )
          return { status: 'invalid_answer', reason: 'unsupported' };
        notifyValidation('revision');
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
        const rendered =
          intent && !answer.citations.length && !supported
            ? {
                answer: `本轮请求：${input.text.trim()}\n\n我理解这是修改故事的请求，尚未修改。`,
              }
            : renderModelingAnswer(
                answer.answer,
                resolved.cited,
                answer.calculations,
                rehearsedSimulation ||
                  input.review?.context.selectedStep?.provenance ===
                    'simulation',
              );
        if (!rendered) return { status: 'invalid_answer', reason: 'citation' };
        const next = prepareModelingTaskTurn(
          final,
          sameModelingBase(boundBase, final.base)
            ? input
            : { ...input, focus: undefined },
          record,
        ).record;
        const source = resolved.citations[0]?.ref;
        record = {
          ...next,
          goal: activeRecord.goal,
          target:
            next.target ??
            (source &&
            resolved.citations.every(({ ref }) => sameModelingRef(ref, source))
              ? source
              : null),
          unresolved: answer.unresolved,
          citations: resolved.citations,
        };
        return {
          status: 'completed',
          answer: {
            ...rendered,
            citations: resolved.citations,
            unresolved: answer.unresolved,
            ...(intent && { intent }),
            ...(answer.unresolved.length && answer.candidates?.length
              ? { candidates: answer.candidates }
              : {}),
          },
        };
      }

      function notifyValidation(phase: 'sources' | 'revision') {
        try {
          input.onValidation?.(phase);
        } catch {
          return signal.throwIfAborted();
        }
        signal.throwIfAborted();
      }
    }

    let result: Result;
    try {
      try {
        signal.throwIfAborted();
        if (previousAuthority && !previousAuthority()) {
          record = undefined;
          if (draft?.status !== 'needs_facts' || !previousDraftAuthority?.())
            draft = undefined;
        }
        boundAuthority = port.bindAuthority?.();
        previousAuthority = boundAuthority;
        previousDraftAuthority = port.bindDraftAuthority?.();
        if (isAuthorized()) {
          turn = port.beginTurn?.();
          result = await executeTurn();
        } else result = { status: 'failed', reason: 'permission' };
      } catch {
        result = signal.aborted
          ? { status: 'cancelled' }
          : { status: 'failed', reason: 'host_error' };
      } finally {
        toolWindowOpen = false;
      }
      if (result.status !== 'cancelled' && !signal.aborted && !isAuthorized())
        result = { status: 'failed', reason: 'permission' };
      if (turn) {
        const receipt = await turn.finish(
          result.status === 'completed'
            ? 'completed'
            : result.status === 'paused' && result.reason === 'needs_approval'
              ? 'needs_approval'
              : 'discard',
          signal,
        );
        if (receipt) {
          progress.push(receipt);
          if (receipt.status === 'committed') {
            firstCommitMs ??= performance.now() - start;
            notifyProgress();
            if (record) {
              const current = await readState().catch(() => undefined);
              record =
                current?.status === 'ok' &&
                sameModelingBase(current.base, receipt.base) &&
                current.data.mode === record.mode
                  ? {
                      ...record,
                      model: current.data.model,
                      base: current.base,
                      target: current.data.target ?? current.data.selection,
                      citations: [],
                      decisions: record.decisions.filter(
                        ({ source }) => !source,
                      ),
                    }
                  : undefined;
            }
          } else if (receipt.status === 'unknown') {
            pending = { operationId: receipt.operationId, status: 'unknown' };
            result = { status: 'paused', reason: 'write_unknown' };
          } else if (receipt.status === 'stale') {
            result = { status: 'paused', reason: 'stale' };
          } else if (receipt.status === 'denied') {
            result =
              receipt.reason === 'review.edit_required' &&
              result.status === 'completed'
                ? {
                    status: 'paused',
                    reason: 'review_edit_required',
                    answer: result.answer,
                  }
                : { status: 'failed', reason: 'permission' };
          }
          if (receipt.status === 'committed' && deferredReplay) {
            const started = performance.now();
            const request = deferredReplay(receipt.base);
            try {
              replay = ModelingRehearseResponseSchema.parse(
                await port.call('rehearse', request, signal),
              );
            } catch {
              replay = {
                status: 'denied',
                reason: signal.aborted ? 'replay.cancelled' : 'replay.failed',
              };
            }
            toolEvent(
              'rehearse',
              `${turnId}:saved-replay`,
              started,
              replay.status,
              true,
            );
          }
        }
      }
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
      ...(usage && { usage }),
      writeAttempts,
      repairs,
      recovered,
      firstCommitMs,
      approvalWaitMs,
    });
    return {
      ...result,
      progress,
      ...(replay && { replay }),
      record: record && structuredClone(record),
    };
  }

  return {
    run,
    resolveCitation(citation: ModelingCitation, signal?: AbortSignal) {
      return resolveModelingCitation(port, citation, signal);
    },
  };
}
