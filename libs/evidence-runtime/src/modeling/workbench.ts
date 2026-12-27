import { randomUUID } from 'node:crypto';
import {
  createHarnessTelemetry,
  createPiModelingRunner,
  type BuiltinPiLaunchConfig,
  type HarnessTelemetry,
  type PiModelingRunner,
  type PiModelingStreamEvent,
  type TurnTrace,
} from '@evidence/agent';
import type { ModelingPort } from '@evidence/mcp/modeling';
import {
  MODELING_PROTOCOL_VERSION,
  MODELING_WORKBENCH_VERSION,
  ModelingGetStateResponseSchema,
  ModelingWorkbenchEventSchema,
  sameModelingBase,
  type ModelingBase,
  type ModelingExecuteResponse,
  type ModelingRef,
  type ModelingRequest,
  type ModelingSourceLocation,
  type ModelingWorkbenchAction,
  type ModelingWorkbenchDecision,
  type ModelingWorkbenchEvent,
  type ModelingWorkbenchSelection,
  type ModelingWorkbenchSnapshot,
  type ModelingWorkbenchSource,
} from '@evidence/protocol/modeling';
import { digestCanonicalJson } from '@evidence/schema';
import type { WorkspaceEditor } from '../editor.js';
import { openModelingWorkspace, type ModelingGrant } from './index.js';
import { createModelingTask, type ModelingTaskPause } from './agent.js';
import type { ModelingTaskInput } from './agentTurnPreparation.js';
import { beginWorkbenchTrace } from './workbenchTrace.js';

type EventBody<E = ModelingWorkbenchEvent> = E extends ModelingWorkbenchEvent
  ? Omit<E, 'version' | 'taskId' | 'turnId' | 'sequence' | 'base'>
  : never;
type Citation = Pick<ModelingWorkbenchSource, 'ref' | 'field' | 'value'>;
type Finished = Extract<
  ModelingWorkbenchEvent,
  { kind: 'task.finished' }
>['status'];
type Blocked = Extract<
  ModelingWorkbenchEvent,
  { kind: 'task.blocked' }
>['reason'];
type ExecuteArgs = Extract<ModelingRequest, { name: 'execute' }>['arguments'];
export interface WorkbenchPromptResult {
  status: Finished;
  answer?: string;
  unresolved?: string[];
  sources?: (Citation & { base: ModelingBase })[];
  blocked?: Blocked;
}
export interface WorkbenchPromptRunner {
  run(
    input: ModelingTaskInput & { signal: AbortSignal },
  ): Promise<WorkbenchPromptResult>;
  close?(): Promise<void> | void;
}
export type WorkbenchPromptFactory = (input: {
  port: ModelingPort;
  root: string;
  taskId: string;
  mode: ModelingGrant['mode'];
  selection?: ModelingWorkbenchSelection;
}) => WorkbenchPromptRunner;
const pauseKind: Record<ModelingTaskPause, Blocked> = {
  needs_facts: 'facts',
  needs_approval: 'approval',
  write_unknown: 'unknown',
  stale: 'stale',
  selection_conflict: 'facts',
  no_new_evidence: 'facts',
  repair_budget: 'budget',
  incomplete: 'budget',
  turn_budget: 'budget',
  task_budget: 'budget',
  context_budget: 'budget',
};

/** Resolve provider credentials in the trusted host, only for an actual prompt. */
export function createWorkbenchPromptFactory(
  resolve: (root: string) => Promise<BuiltinPiLaunchConfig>,
): WorkbenchPromptFactory {
  return ({ port, root, taskId }) => {
    let pi: PiModelingRunner | undefined;
    const task = createModelingTask({
      port,
      taskId,
      pi: {
        async run(turn) {
          if (!pi) {
            const config = await resolve(root);
            turn.signal.throwIfAborted();
            pi = createPiModelingRunner({ cwd: root, config });
          }
          return pi.run(turn);
        },
        async dispose() {
          await pi?.dispose();
        },
      },
    });
    return {
      async run(input) {
        const result = await task.run(input);
        switch (result.status) {
          case 'completed':
            return {
              status: 'completed',
              answer: result.answer.answer,
              sources: result.answer.citations,
              unresolved: result.answer.unresolved,
            };
          case 'paused':
            return {
              status: 'blocked',
              blocked: pauseKind[result.reason],
              unresolved: result.record?.unresolved,
            };
          case 'cancelled':
            return { status: 'cancelled' };
          default:
            return {
              status: 'failed',
              blocked:
                result.status === 'failed' && result.reason === 'permission'
                  ? 'denied'
                  : 'failed',
            };
        }
      },
      async close() {
        await pi?.dispose();
      },
    };
  };
}

export interface ModelingWorkbenchOptions {
  taskId: string;
  selection?: ModelingWorkbenchSelection;
  authorize(): ModelingGrant | undefined;
  notify(event: ModelingWorkbenchEvent): void;
  prompt?: WorkbenchPromptFactory;
  now?: () => number;
  telemetry?: HarnessTelemetry;
  attribute?(checkpointId: string, trace: TurnTrace): void;
}
export interface ModelingWorkbench {
  readonly port: ModelingPort;
  run(turnId: string, action: ModelingWorkbenchAction): Promise<void>;
  decide(decision: ModelingWorkbenchDecision): Promise<void>;
  cancel(): void;
  close(): Promise<void>;
  snapshot(): ModelingWorkbenchSnapshot;
  locate(
    base: ModelingBase,
    ref: ModelingRef,
    field: string,
  ): Promise<ModelingSourceLocation | undefined>;
  verify(ref: { kind: 'operation'; id: string }): Promise<void>;
}

const sourceKey = (base: ModelingBase, ref: ModelingRef, field: string) =>
  `${base.revision}:${base.digest}:${ref.kind}:${ref.id}:${field}`;

/** A user-owned task, bound to the existing editor and its lease. The runner receives only the port. */
export async function openModelingWorkbench(
  editor: WorkspaceEditor,
  options: ModelingWorkbenchOptions,
): Promise<ModelingWorkbench> {
  const { taskId, selection, now = Date.now, notify } = options;
  const initial = options.authorize();
  if (
    !initial ||
    initial.task !== taskId ||
    (editor.state().readOnly && initial.mode !== 'R')
  )
    throw Error('grant.invalid');
  let closed = false;
  let turnId: string | undefined;
  const starting = editor.snapshot();
  let base: ModelingBase = {
    revision: starting.revision,
    digest: digestCanonicalJson(starting.document),
  };
  let active: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let saved = false;
  let verified = false;
  let status: Finished = 'completed';
  let telemetry: HarnessTelemetry | undefined = options.telemetry;
  let trace: Awaited<ReturnType<typeof beginWorkbenchTrace>>;
  let promptTrace: TurnTrace | undefined;
  let draft:
    | { editId: string; editVersion: number; base: ModelingBase }
    | undefined;
  let sequence = 0;
  const turns = new Set<string>();
  const events: ModelingWorkbenchEvent[] = [];
  const shownSources = new Set<string>();
  const results = new Map<string, string>();
  function emit(payload: EventBody, at = base) {
    if (!turnId || closed) return;
    const event = ModelingWorkbenchEventSchema.parse({
      ...payload,
      version: MODELING_WORKBENCH_VERSION,
      taskId,
      turnId,
      sequence: sequence + 1,
      base: at,
    });
    sequence = event.sequence;
    events.push(event);
    if (events.length > 96) events.shift();
    notify(event);
    if (payload.kind !== 'task.started') trace?.progress(payload.kind);
    if (
      payload.kind === 'task.blocked' &&
      payload.reason === 'approval' &&
      payload.operationId &&
      payload.proposal
    )
      trace?.approvalStart(payload.operationId);
  }
  const host = await openModelingWorkspace(
    editor.root,
    MODELING_PROTOCOL_VERSION,
    () => (closed ? undefined : options.authorize()),
    now,
    {
      editor: editor.modeling,
      observe(stage) {
        trace?.observe(stage);
      },
      checked(at, checked) {
        const { operationId, diff, impact, gaps, requiredApprovals } = checked;
        emit(
          {
            kind: 'draft.checked',
            operationId,
            diff,
            impact,
            gaps,
            requiredApprovals,
          },
          at,
        );
      },
    },
  );
  const g = options.authorize();
  if (!g || g.mode !== initial.mode || g.task !== taskId) {
    host.close();
    throw Error('grant.revoked');
  }
  const currentBase = async () => {
    const state = ModelingGetStateResponseSchema.parse(
      await host.port.call('get_state', {}, controller?.signal),
    );
    if (state.status !== 'ok')
      throw Error(
        state.status === 'denied' ? state.reason : 'workspace.unavailable',
      );
    return state.base;
  };
  async function addSources(at: ModelingBase, values: readonly Citation[]) {
    if (!sameModelingBase(at, base) || at.revision !== editor.state().revision)
      return;
    const citations = values.filter(
      ({ ref, field }) => !shownSources.has(sourceKey(at, ref, field)),
    );
    if (!citations.length) return;
    const locations = await host.locateMany(
      citations.map(({ ref }) => ref),
      at,
    );
    if (
      !locations ||
      at.revision !== editor.state().revision ||
      controller?.signal.aborted
    )
      return;
    const items: ModelingWorkbenchSource[] = [];
    citations.forEach(({ ref, field, value }, index) => {
      const key = sourceKey(at, ref, field);
      if (shownSources.has(key)) return;
      shownSources.add(key);
      const location = locations[index];
      const source = {
        ref,
        field,
        value,
        title: location?.title ?? field,
        jump: !!location,
        location,
      };
      items.push(source);
    });
    if (items.length) emit({ kind: 'source.resolved', sources: items }, at);
  }
  function accept(
    result: ModelingExecuteResponse,
    attemptBase = base,
    verifiedReceipt = false,
  ) {
    const key = digestCanonicalJson(result);
    if (results.get(result.operationId) === key) return;
    results.set(result.operationId, key);
    if (results.size > 256) results.delete(results.keys().next().value!);
    const operationId = result.operationId;
    switch (result.status) {
      case 'previewed':
        return;
      case 'committed':
        if (result.base.revision < base.revision) return;
        base = result.base;
        draft = undefined;
        saved = true;
        status = 'completed';
        if (promptTrace && !verifiedReceipt)
          options.attribute?.(result.checkpoint.id, promptTrace);
        emit({
          kind: 'model.committed',
          operationId,
          checkpoint: result.checkpoint,
          changes: result.changes,
          checks: result.checks,
        });
        return;
      case 'unchanged':
        if (result.base.revision >= base.revision) base = result.base;
        draft = undefined;
        status = 'completed';
        return;
      case 'needs_approval': {
        status = 'blocked';
        const proposal = host.proposal();
        emit({
          kind: 'task.blocked',
          operationId,
          reason: 'approval',
          proposal,
        });
        return;
      }
      case 'needs_facts':
      case 'invalid':
        status = 'blocked';
        if (attemptBase)
          draft = {
            editId: result.editId,
            editVersion: result.editVersion,
            base: attemptBase,
          };
        emit(
          result.status === 'needs_facts'
            ? {
                kind: 'task.blocked',
                operationId,
                reason: 'facts',
                questions: result.questions,
                candidates: result.candidates,
              }
            : {
                kind: 'task.blocked',
                operationId,
                reason: 'invalid',
                diagnostics: result.diagnostics,
              },
        );
        return;
      case 'unknown':
        status = 'blocked';
        emit({
          kind: 'task.blocked',
          operationId,
          reason: 'unknown',
          operationRef: result.operationRef,
        });
        return;
      case 'stale':
        if (result.base.revision >= base.revision) base = result.base;
        // A conflict is not permission to reissue an operation against the new base.
        status = 'blocked';
        emit({
          kind: 'task.blocked',
          operationId,
          reason: 'stale',
          code: result.reason,
        });
        return;
      case 'denied':
        status = 'blocked';
        emit({
          kind: 'task.blocked',
          operationId,
          reason: 'denied',
          code: result.reason,
        });
    }
  }
  const port = {
    listTools: host.port.listTools,
    async call(name, args, requestSignal) {
      const signal =
        controller && requestSignal
          ? AbortSignal.any([controller.signal, requestSignal])
          : (controller?.signal ?? requestSignal);
      signal?.throwIfAborted();
      if (name === 'execute' && (args as { editId?: string } | null)?.editId)
        trace?.repair();
      const result = await host.port.call(name, args, signal);
      if ('base' in result && result.base.revision >= base.revision)
        base = result.base;
      if (name === 'execute' && 'operationId' in result) {
        accept(result, (args as ExecuteArgs).base);
      } else if (
        name === 'inspect' &&
        result.status === 'ok' &&
        'data' in result &&
        'view' in result.data &&
        result.data.view === 'sources'
      ) {
        await addSources(result.base, result.data.items);
      } else if (
        name === 'rehearse' &&
        result.status === 'ok' &&
        'mode' in result
      ) {
        verified ||= result.mode === 'replay' && result.passed;
        // A diff references steps, whereas inspected citations reference sources.
        // Resolve the steps independently; hypothetical values are not citations.
        const differences =
          'diff' in result.data ? result.data.diff : undefined;
        let stepLocations: Record<string, ModelingSourceLocation> | undefined;
        if (differences?.length) {
          const steps = differences.flatMap(({ ref }) =>
            ref.kind === 'step' ? [ref] : [],
          );
          const locations = steps.length
            ? await host.locateMany(steps, result.base)
            : undefined;
          locations?.forEach((location, index) => {
            if (location?.kind === 'step')
              (stepLocations ??= {})[steps[index]!.id] = location;
          });
        }
        emit(
          {
            kind: 'rehearsal.finished',
            mode: result.mode,
            passed: result.passed,
            compiledCount: result.compiledCount,
            totalCount: result.totalCount,
            firstFailure:
              result.data.blockingRef ??
              result.data.steps.find((step) => !step.passed)?.ref,
            gaps: result.gaps,
            ...(differences && { differences }),
            ...(stepLocations && { stepLocations }),
          },
          result.base,
        );
        if (result.mode === 'replay')
          await addSources(result.base, result.sources);
      }
      return result;
    },
  } satisfies ModelingPort;
  const runner = options.prompt?.({
    port,
    root: editor.root,
    taskId,
    mode: initial.mode,
    selection,
  });
  function track(work: () => Promise<void>) {
    if (closed) throw Error('task.closed');
    if (active) throw Error('task.busy');
    const running = Promise.resolve()
      .then(work)
      .finally(() => {
        active = undefined;
      });
    active = running;
    return running;
  }
  function failed(error: unknown) {
    if (controller?.signal.aborted) {
      status = 'cancelled';
      return;
    }
    const code = error instanceof Error ? error.message : '';
    const reason =
      code === 'SOURCE_CHANGED' || code === 'selection.stale'
        ? 'stale'
        : code === 'proposal.unavailable'
          ? 'stale'
          : 'failed';
    status = reason === 'stale' ? 'blocked' : 'failed';
    emit({
      kind: 'task.blocked',
      reason,
      code: /^[\w.-]+$/.test(code) ? code : undefined,
    });
  }
  return {
    port,
    run(nextTurnId, action) {
      if (turns.has(nextTurnId) || turns.size >= 128)
        throw Error('TURN_ID_REUSED');
      if (host.proposal()) throw Error('PROPOSAL_PENDING');
      const next = new AbortController();
      const work = track(async () => {
        status = 'completed';
        verified = saved = false;
        shownSources.clear();
        let answer: string | undefined;
        let unresolved: string[] | undefined;
        let started = false;
        try {
          telemetry ??= await createHarnessTelemetry();
          const sessionId = editor.state().sessionId;
          trace = await beginWorkbenchTrace(
            telemetry,
            sessionId,
            taskId,
            nextTurnId,
          );
          promptTrace =
            action.kind === 'prompt' && trace
              ? {
                  sessionId,
                  taskId,
                  turnId: nextTurnId,
                  parent: trace.span.parent,
                }
              : undefined;
          const current = await currentBase();
          const wholeFlow = action.kind === 'replay' && action.wholeFlow;
          const focus = selection
            ? await host.focus(
                wholeFlow ? { flowId: selection.flowId } : selection,
              )
            : undefined;
          const at = focus?.base ?? current;
          base = at;
          emit({
            kind: 'task.started',
            mode: initial.mode,
            selection,
            title: focus?.title,
          });
          started = true;
          if (selection && !focus) throw Error('selection.stale');
          const { signal } = next;
          signal.throwIfAborted();
          switch (action.kind) {
            case 'prompt': {
              if (!runner) throw Error('AI_NOT_CONFIGURED');
              const activityIds = new Map<string, string>();
              const activityLabel = (event: PiModelingStreamEvent) => {
                if (event.kind === 'answer_delta') return '整理业务回答';
                switch (event.name) {
                  case 'get_state':
                    return '读取当前模型';
                  case 'inspect':
                    return '核对业务来源';
                  case 'read_guide':
                    return '读取建模规则';
                  case 'execute':
                    return '生成模型修改草稿';
                  case 'rehearse':
                    return '回放业务流程';
                  default:
                    return '处理业务信息';
                }
              };
              const stream = (event: PiModelingStreamEvent) => {
                if (event.kind === 'answer_delta') {
                  emit({ kind: 'assistant.delta', text: event.text });
                  return;
                }
                const activityId =
                  event.kind === 'tool_started'
                    ? randomUUID()
                    : (activityIds.get(event.callId) ?? randomUUID());
                if (event.kind === 'tool_started')
                  activityIds.set(event.callId, activityId);
                emit({
                  kind: 'task.activity',
                  activityId,
                  phase: 'tool',
                  status:
                    event.kind === 'tool_started' ? 'started' : 'completed',
                  label: activityLabel(event),
                  toolName: event.name,
                  callId: event.callId,
                });
              };
              const result = await runner.run({
                turnId: nextTurnId,
                text: action.text,
                signal,
                focus: focus && { ref: focus.ref },
                discussionOnly: initial.mode === 'R',
                traceSpan: trace?.span,
                onStream: stream,
              });
              answer = result.answer;
              unresolved = result.unresolved;
              // A verified publication stays visible even if the answer is interrupted.
              if (result.status !== 'completed') status = result.status;
              if (
                result.blocked &&
                !events.some(
                  (event) =>
                    event.turnId === nextTurnId &&
                    event.kind === 'task.blocked' &&
                    event.reason === result.blocked,
                )
              )
                emit({ kind: 'task.blocked', reason: result.blocked });
              for (const cited of result.sources ?? [])
                await addSources(cited.base, [cited]);
              break;
            }
            case 'eml':
            case 'repair': {
              const common = {
                base: at,
                operationId: randomUUID(),
                description: '工作台模型修改',
              };
              if (
                action.kind === 'repair' &&
                (!draft || !sameModelingBase(at, draft.base))
              )
                throw Error('selection.stale');
              const result = await port.call(
                'execute',
                action.kind === 'eml'
                  ? {
                      ...common,
                      program: action.program,
                      intent: action.intent,
                    }
                  : {
                      ...common,
                      editId: draft!.editId,
                      editVersion: draft!.editVersion,
                      edits: action.edits,
                      intent: 'apply',
                    },
                signal,
              );
              if (result.status === 'denied' && !('operationId' in result)) {
                status = 'blocked';
                emit({
                  kind: 'task.blocked',
                  reason: 'denied',
                  code: result.reason,
                });
              }
              break;
            }
            case 'undo':
              accept(await host.undo(action.checkpoint, action.base, signal));
              break;
            case 'replay':
            case 'what_if': {
              if (!selection || !focus) throw Error('selection.stale');
              const changes = [];
              if (action.kind === 'what_if') {
                for (const stepRef of action.omit) {
                  const original = await host.focus({
                    flowId: selection.flowId,
                    stepRef,
                  });
                  if (!original || !sameModelingBase(original.base, at))
                    throw Error('selection.stale');
                  changes.push({ kind: 'missing_evidence', ref: original.ref });
                }
              }
              const result = await port.call(
                'rehearse',
                action.kind === 'replay'
                  ? { base: at, ref: focus.ref, mode: 'replay' }
                  : { base: at, ref: focus.ref, mode: 'what_if', changes },
                signal,
              );
              if (result.status === 'stale' || result.status === 'denied') {
                status = 'blocked';
                emit({
                  kind: 'task.blocked',
                  reason: result.status,
                  code: result.reason,
                });
              }
              break;
            }
          }
        } catch (error) {
          if (!started)
            emit({ kind: 'task.started', mode: initial.mode, selection });
          failed(error);
        } finally {
          if (controller?.signal.aborted) status = 'cancelled';
          emit({
            kind: 'task.finished',
            status,
            saved,
            verified,
            answer,
            unresolved,
          });
          if (!host.proposal() || status === 'cancelled')
            await trace?.finish(status);
        }
      });
      turns.add(nextTurnId);
      turnId = nextTurnId;
      controller = next;
      return work;
    },
    decide(decision) {
      return track(async () => {
        const approver = options.authorize()?.approver;
        if (!approver || !controller || controller.signal.aborted)
          throw Error('proposal.unavailable');
        status = 'completed';
        trace?.approvalEnd(decision.approved ? 'approved' : 'rejected');
        try {
          const result = await host.decide(
            { ...decision, approver },
            controller.signal,
          );
          if (
            promptTrace &&
            result.status === 'denied' &&
            result.reason === 'proposal.rejected'
          )
            await telemetry
              ?.recordFeedback(promptTrace, 'reject_patch')
              .catch(() => undefined);
          accept(result);
        } catch (error) {
          failed(error);
        }
        emit({ kind: 'task.finished', status, saved, verified });
        if (!host.proposal()) await trace?.finish(status);
      });
    },
    verify(ref) {
      return track(async () => {
        const result = await host.port.call('inspect', {
          view: 'operation',
          ref,
        });
        if (
          result.status === 'ok' &&
          'data' in result &&
          'view' in result.data &&
          result.data.view === 'operation'
        ) {
          results.delete(ref.id);
          accept(result.data.receipt, base, true);
          emit({ kind: 'task.finished', status, saved, verified });
        }
      });
    },
    cancel() {
      controller?.abort();
      trace?.approvalEnd('cancelled');
      if (!active && host.proposal()) {
        status = 'cancelled';
        emit({ kind: 'task.finished', status, saved, verified });
        void trace?.finish(status);
      } else if (!active && status === 'blocked') {
        status = 'cancelled';
        emit({ kind: 'task.finished', status, saved, verified });
      }
    },
    async close() {
      closed = true;
      controller?.abort();
      host.close();
      try {
        await active;
      } finally {
        await trace?.finish('cancelled');
        await runner?.close?.();
        if (!options.telemetry) await telemetry?.shutdown();
      }
    },
    snapshot() {
      return {
        taskId,
        sequence,
        revision: editor.state().revision,
        events: [...events],
        active: !!active,
      };
    },
    async locate(at, ref, field) {
      if (closed || at.revision !== editor.state().revision) return;
      // Authorize exactly the sources in the retained snapshot. A single
      // journey can contain more fields than a fixed-size lookup cache.
      const visible = events.some(
        (event) =>
          event.kind === 'source.resolved' &&
          sameModelingBase(event.base, at) &&
          event.sources.some(
            (source) =>
              source.jump &&
              source.field === field &&
              source.ref.kind === ref.kind &&
              source.ref.id === ref.id,
          ),
      );
      return visible ? host.locate(ref, at) : undefined;
    },
  };
}
