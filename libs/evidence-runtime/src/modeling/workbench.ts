import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  createHarnessTelemetry,
  createPiModelingRunner,
  type BuiltinPiLaunchConfig,
  type HarnessTelemetry,
  type PiModelingRunner,
  type TurnTrace,
} from '@evidence/agent';
import type { ModelingPort } from '@evidence/mcp/modeling';
import {
  createStoryIndex,
  storyExecutionIndex,
  type StoryExecutionIndex,
  type StoryIndex,
} from '@evidence/model-core';
import { ModelTransactionUnknownError } from '@evidence/model-io';
import {
  MODELING_WORKBENCH_VERSION,
  ModelingGetStateResponseSchema,
  ModelingWorkbenchDurableEventSchema,
  sameModelingBase,
  type ModelingBase,
  type ModelingExecuteResponse,
  type ModelingRef,
  type ModelingSourceLocation,
  type ModelingWorkbenchAction,
  type ModelingWorkbenchDecision,
  type ModelingWorkbenchEvent,
  type ModelingWorkbenchDraft,
  type ModelingWorkbenchSelection,
  type ModelingWorkbenchSnapshot,
  type ModelingWorkbenchSource,
} from '@evidence/protocol/modeling';
import {
  canonicalStepRef,
  digestCanonicalJson,
  equalJsonData,
} from '@evidence/schema';
import type { WorkspaceEditor } from '../editor.js';
import { openModelingWorkspace, type ModelingGrant } from './index.js';
import type { EntitlementPolicy } from './rehearse.js';
import { simulationReadPolicy } from '@evidence/delivery-pipeline';
import {
  createModelingTask,
  type ModelingTask,
  type ModelingTaskOptions,
  type ModelingTaskPause,
  type ModelingWriteTurn,
} from './agent.js';
import { discussionRequest } from './draftingContext.js';
import { beginWorkbenchTrace } from './workbenchTrace.js';
import { createAnswerDraft } from './answerDraft.js';
import {
  recordActivity,
  withToolActivity,
  type ActivitySink,
} from './workbenchActivity.js';
import { describeRead, describePlan } from './businessActivity.js';
import { resolveReviewContext, reviewTargetKey } from './reviewContext.js';

type StoredEvent = ModelingWorkbenchSnapshot['events'][number];
type EventBody<E = StoredEvent> = E extends StoredEvent
  ? Omit<E, 'version' | 'taskId' | 'turnId' | 'sequence' | 'base'>
  : never;
type Citation = Pick<
  ModelingWorkbenchSource,
  'ref' | 'field' | 'fieldLabel' | 'valueType' | 'value' | 'provenance'
>;
type Finished = Extract<
  ModelingWorkbenchEvent,
  { kind: 'task.finished' }
>['status'];
type Blocked = Extract<
  ModelingWorkbenchEvent,
  { kind: 'task.blocked' }
>['reason'];
export interface WorkbenchPromptResult {
  status: Finished;
  answer?: string;
  unresolved?: string[];
  candidates?: string[];
  intent?: Extract<StoredEvent, { kind: 'task.finished' }>['intent'];
  sources?: (Citation & { base: ModelingBase })[];
  citationMarks?: Extract<
    StoredEvent,
    { kind: 'task.finished' }
  >['citationMarks'];
  blocked?: Blocked;
  code?: string;
}
export interface WorkbenchPromptRunner {
  run(
    input: Parameters<ModelingTask['run']>[0] & { signal: AbortSignal },
  ): Promise<WorkbenchPromptResult>;
  close?(): Promise<void> | void;
}
export type WorkbenchPromptFactory = (input: {
  onActivity: ActivitySink;
  port: ModelingTaskOptions['port'];
  root: string;
  taskId: string;
  mode: ModelingGrant['mode'];
  selection?: ModelingWorkbenchSelection;
}) => WorkbenchPromptRunner;
const scopedWriteAnswers: Readonly<Record<string, string>> = {
  'review.instance_shared':
    '这项修改会影响共享故事的其他实例，没有保存。若要一起修改，请退出定向审阅后明确修改共享故事；若只改本实例，需要能单独保存的实例设置。',
  'review.comments_outside_scope':
    '这项修改超出了已选步骤或字段，没有保存。请先选中要改的步骤与字段。',
  'review.comments_incomplete':
    '这次只处理了部分批注，没有保存。请补齐未改的步骤或字段，或只提交这次要处理的批注。',
  'review.engineering_outside_scope':
    '这项修改超出了所选字段的派生规则，没有保存。请按选定的字段操作提交。',
  'review.dispute_outside_scope':
    '这项举证没有对应到所选争议的原主张和字段，或同时修改了其他内容，没有保存。',
  'review.inversion_not_authorized':
    '这项修改会调整既有依赖，没有保存。请从所选故事明确发起角色与依赖变体。',
  'review.evolution_replay_failed':
    '变体与原故事未能全部通过回放，没有保存。请先核对原故事和新例的凭证与规则。',
  'review.evolution_scope':
    '这项修改没有对应到选中的故事和演进方式，没有保存。',
  'review.evolution_baseline_changed':
    '这项新例改动了既有故事或规则，没有保存。请保留原例并另写第二例。',
  'review.evolution_example_required':
    '第二例没有形成可独立演练的故事，没有保存。',
  'review.evolution_distinct_example_required':
    '第二例还没有体现业务上的变化，没有保存。请明确哪里和原故事不同。',
  'review.evolution_dependency_required':
    '新的凭证还没有接到原来接收凭证的职责上，没有保存。',
};
const pauseKind: Record<ModelingTaskPause, Blocked> = {
  needs_facts: 'facts',
  needs_approval: 'approval',
  review_edit_required: 'denied',
  write_unknown: 'unknown',
  stale: 'stale',
  selection_conflict: 'stale',
  no_new_evidence: 'failed',
  incomplete: 'failed',
  invalid_arguments: 'failed',
  repair_stalled: 'invalid',
  read_failed: 'failed',
  read_denied: 'denied',
  context_overflow: 'failed',
  output_truncated: 'failed',
};

/** Resolve provider credentials in the trusted host, only for an actual prompt. */
export function createWorkbenchPromptFactory(
  resolve: (root: string) => Promise<BuiltinPiLaunchConfig>,
  telemetry?: HarnessTelemetry,
): WorkbenchPromptFactory {
  return ({ port, root, taskId, onActivity }) => {
    let pi: PiModelingRunner | undefined;
    const task = createModelingTask({
      port,
      taskId,
      pi: {
        async run(turn) {
          if (!pi) {
            const config = await resolve(root);
            turn.signal.throwIfAborted();
            pi = createPiModelingRunner({ cwd: root, config, telemetry });
          }
          return pi.run({
            ...turn,
            call: (name, args, callId, signal) =>
              withToolActivity(onActivity, name, args, callId, signal, () =>
                turn.call(name, args, callId, signal),
              ),
          });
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
              citationMarks: result.answer.citationMarks,
              unresolved: result.answer.unresolved,
              candidates: result.answer.candidates,
              intent: result.answer.intent,
            };
          case 'paused':
            return {
              status: 'blocked',
              blocked: pauseKind[result.reason],
              code: result.reason,
              answer: result.answer?.answer,
              sources: result.answer?.citations,
              citationMarks: result.answer?.citationMarks,
              candidates: result.answer?.candidates,
              unresolved:
                result.reason === 'needs_facts'
                  ? result.record?.unresolved
                  : result.answer?.unresolved,
            };
          case 'cancelled':
            return { status: 'cancelled' };
          default:
            return {
              status: 'failed',
              code:
                result.status === 'invalid_answer'
                  ? 'invalid_answer'
                  : result.reason,
              blocked:
                result.status === 'failed' && result.reason === 'permission'
                  ? 'denied'
                  : 'failed',
              ...(result.status === 'invalid_answer' &&
                result.answer && {
                  answer: result.answer.answer,
                  unresolved: result.answer.unresolved,
                  candidates: result.answer.candidates,
                }),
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
  authorizeEntitlement?: EntitlementPolicy;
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
  run(
    turnId: string,
    action: ModelingWorkbenchAction,
    options?: { trustedUserInput?: boolean },
  ): Promise<void>;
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
  const { mode, subject, client } = initial;
  let closed = false;
  // A mode switch starts a new task. A retained prompt runner must never gain
  // write tools or reuse approvals when the host changes the current mode.
  function authorizeTask() {
    if (closed) return;
    const grant = options.authorize();
    return grant?.task === taskId && grant.mode === mode ? grant : undefined;
  }
  function readGrant() {
    const grant = authorizeTask();
    return grant?.subject === subject &&
      grant.client === client &&
      grant.expires > now()
      ? grant
      : undefined;
  }
  type ReadScope = { contexts: 'all' | Set<string> };
  type EventScope = { turnId: string | undefined; read?: ReadScope };
  const eventScope = new AsyncLocalStorage<EventScope>();
  let draftScope: ReadScope | undefined;
  const eventScopes = new WeakMap<StoredEvent, ReadScope>();
  function captureScope(turnId: string | undefined): EventScope {
    const contexts = readGrant()?.contexts;
    return {
      turnId,
      read: contexts && {
        contexts: contexts === 'all' ? contexts : new Set(contexts),
      },
    };
  }
  function includeReadScope(grant = readGrant()) {
    const scope = eventScope.getStore()?.read;
    if (!scope || !grant || scope.contexts === 'all') return;
    if (grant.contexts === 'all') scope.contexts = 'all';
    else for (const context of grant.contexts) scope.contexts.add(context);
  }
  function canRead(
    scope: ReadScope | undefined,
    contexts: ModelingGrant['contexts'] | undefined,
  ) {
    if (contexts === 'all') return true;
    if (!contexts || !scope || scope.contexts === 'all') return false;
    for (const id of scope.contexts) if (!contexts.includes(id)) return false;
    return true;
  }
  function visibleEvent(
    event: StoredEvent,
    grant: ModelingGrant | undefined,
  ): StoredEvent {
    if (grant && canRead(eventScopes.get(event), grant.contexts)) {
      if (
        event.kind !== 'model.committed' ||
        grant.contexts === 'all' ||
        (!event.storyChanges && !event.rehearsals)
      )
        return event;
      const { storyChanges: _changes, rehearsals: _runs, ...receipt } = event;
      return receipt;
    }
    const { version, taskId, turnId, sequence, base } = event;
    const hidden = {
      version,
      taskId,
      turnId,
      sequence,
      base,
      kind: 'task.redacted' as const,
    };
    if (!grant) return hidden;
    switch (event.kind) {
      case 'task.started': {
        const { selection: _selection, title: _title, ...start } = event;
        return start;
      }
      case 'task.activity': {
        const { detail: _detail, items: _items, ...activity } = event;
        return { ...activity, label: '活动详情不可用' };
      }
      case 'task.finished': {
        const {
          answer: _answer,
          cited: _cited,
          citationMarks: _marks,
          unresolved: _unresolved,
          candidates: _candidates,
          intent: _intent,
          ...outcome
        } = event;
        return outcome;
      }
      case 'task.blocked': {
        const {
          proposal: _proposal,
          questions: _questions,
          candidates: _candidates,
          diagnostics: _diagnostics,
          ...outcome
        } = event;
        return outcome;
      }
      case 'model.committed': {
        const {
          storyChanges: _story,
          rehearsals: _rehearsals,
          locations: _locations,
          steps: _steps,
          checks,
          ...receipt
        } = event;
        return {
          ...receipt,
          checks: checks.map(({ code, passed }) => ({ code, passed })),
        };
      }
      case 'rehearsal.finished': {
        if (
          event.mode !== 'replay' ||
          event.passed ||
          event.totalCount ||
          event.compiledCount
        )
          return hidden;
        const gap = event.gaps[0];
        let reason: { code: string; message: string };
        if (gap?.code === 'replay.stale') {
          reason = { code: 'replay.stale', message: 'baseline.changed' };
        } else if (gap?.code === 'replay.denied') {
          const message =
            gap.message === 'scope.denied' ||
            gap.message === 'grant.revoked' ||
            gap.message === 'replay.cancelled'
              ? gap.message
              : 'replay.failed';
          reason = { code: 'replay.denied', message };
        } else return hidden;
        return {
          version,
          taskId,
          turnId,
          sequence,
          base,
          kind: 'rehearsal.finished',
          mode: 'replay',
          verificationStatus: 'incomplete',
          passed: false,
          compiledCount: 0,
          totalCount: 0,
          gaps: [reason],
        };
      }
      default:
        return hidden;
    }
  }
  let turnId: string | undefined;
  const starting = editor.snapshot();
  let beforeDocument = starting.document;
  let base: ModelingBase = {
    revision: starting.revision,
    digest: digestCanonicalJson(starting.document),
  };
  let active: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let saved = false;
  let validating = false;
  let verified = false;
  let status: Finished = 'completed';
  // Only a precheck of this exact invalid draft may clear its turn interruption.
  // Other blocks (including an invalid independent draft) keep it interrupted.
  let repairableInvalid: string | undefined;
  let telemetry: HarnessTelemetry | undefined = options.telemetry;
  let trace: Awaited<ReturnType<typeof beginWorkbenchTrace>>;
  let promptTrace: TurnTrace | undefined;
  let sequence = 0;
  const turns = new Set<string>();
  // Selection is fixed when the workbench opens. Revision and newly submitted
  // choice are per-turn, never inherited by the task.
  let reviewScope: string | null | undefined;
  let previousChoice = false;
  const events: StoredEvent[] = [];
  let liveDraft: ModelingWorkbenchDraft | undefined;
  let draftCursor: ModelingWorkbenchDraft | undefined;
  const shownSources = new Set<string>();
  const results = new Map<string, string>();
  function emit(payload: EventBody, at = base) {
    const scope = eventScope.getStore();
    if (!turnId || closed || (scope && scope.turnId !== turnId)) return;
    const event = ModelingWorkbenchDurableEventSchema.parse({
      ...payload,
      version: MODELING_WORKBENCH_VERSION,
      taskId,
      turnId,
      sequence: sequence + 1,
      base: at,
    });
    if (payload.kind === 'task.finished' || payload.kind === 'model.committed')
      liveDraft = undefined;
    sequence = event.sequence;
    if (scope?.read) eventScopes.set(event, scope.read);
    events.push(event);
    if (events.length > 96) events.shift();
    const grant = readGrant();
    const visible = visibleEvent(event, grant);
    notify(
      !grant && event.kind === 'task.blocked' && event.code === 'permission'
        ? {
            ...visible,
            kind: 'task.blocked',
            reason: 'denied',
            code: 'permission',
          }
        : visible,
    );
    if (payload.kind !== 'task.started') trace?.progress(payload.kind);
    if (
      payload.kind === 'task.blocked' &&
      payload.reason === 'approval' &&
      payload.operationId &&
      payload.proposal
    )
      trace?.approvalStart(payload.operationId);
  }
  const host = await openModelingWorkspace(editor.root, authorizeTask, now, {
    editor: editor.modeling,
    authorizeEntitlement:
      options.authorizeEntitlement ?? simulationReadPolicy(editor.root),
    observe(stage) {
      trace?.observe(stage);
    },
    read(request, result, document, refs) {
      recordActivity(() =>
        describeRead(request, result, document, refs, validating),
      );
    },
    checked(at, checked, plan, document) {
      if (plan && document)
        recordActivity(() => ({
          ...describePlan(plan, editor.snapshot().document, document),
          operationId: checked.operationId,
        }));
      const { operationId, diff, impact, gaps, requiredApprovals, rehearsals } =
        checked;
      emit(
        {
          kind: 'draft.checked',
          operationId,
          diff,
          impact,
          ...(rehearsals && { rehearsals }),
          gaps: rehearsals
            ? [
                ...gaps,
                ...rehearsals.flatMap(({ title, gaps }) =>
                  gaps.map(({ code, message, stepId, introduced }) => ({
                    code: `rehearsal.${code}`,
                    message: `候选演练${introduced ? '新增' : '已有'} · ${title}${stepId ? ` · ${stepId}` : ''}：${message}`,
                  })),
                ),
              ]
            : gaps,
          requiredApprovals,
        },
        at,
      );
    },
  });
  if (!authorizeTask()) {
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
    citations.forEach(
      ({ ref, field, fieldLabel, valueType, value, provenance }, index) => {
        const key = sourceKey(at, ref, field);
        if (shownSources.has(key)) return;
        shownSources.add(key);
        const location = locations[index];
        items.push({
          ref,
          field,
          fieldLabel,
          ...(valueType && { valueType }),
          value,
          ...(provenance && { provenance }),
          title: location?.title ?? fieldLabel ?? field,
          jump: !!location,
          location,
        });
      },
    );
    if (items.length) emit({ kind: 'source.resolved', sources: items }, at);
  }
  async function changedSteps(
    locations: Record<string, ModelingSourceLocation>,
    at: ModelingBase,
  ) {
    const current = editor.snapshot();
    const previous = beforeDocument;
    beforeDocument = current.document;
    const steps: { ref: ModelingRef; location: ModelingSourceLocation }[] = [];
    let storyIndex: StoryIndex | undefined;
    if (current.revision !== at.revision) return steps;
    let next: StoryExecutionIndex | undefined;
    let prior: StoryExecutionIndex | undefined;
    for (const location of Object.values(locations)) {
      if (location.kind !== 'flow') continue;
      const { flowId } = location;
      next ??= storyExecutionIndex(current.document);
      prior ??= storyExecutionIndex(previous);
      const story = next.issueStories.find((item) => item.id === flowId);
      if (!story) {
        if (
          !next.businessStories.some(
            ({ id, assembly }) => id === flowId && assembly,
          ) ||
          prior.businessStories.some(
            ({ id, assembly }) => id === flowId && assembly,
          )
        )
          continue;
        storyIndex ??= createStoryIndex(current.document);
        const step = storyIndex.flows.find(
          (flow) =>
            flow.flowId === flowId &&
            flow.source === 'authored' &&
            flow.journey,
        )?.steps[0];
        if (!step) continue;
        const focus = await host.focus({ flowId, stepRef: step.ref });
        if (focus && sameModelingBase(at, focus.base))
          steps.push({
            ref: focus.ref,
            location: {
              kind: 'step',
              flowId,
              stepRef: step.ref,
              title: step.entityLabel,
            },
          });
        continue;
      }
      const old = new Map(
        prior.issueStories
          .find((item) => item.id === flowId)
          ?.steps.map((step) => [step.id, step]),
      );
      for (const step of story.steps) {
        if (equalJsonData(old.get(step.id), step)) continue;
        const stepRef = canonicalStepRef(flowId, step.id);
        const focus = await host.focus({ flowId, stepRef });
        if (!focus || !sameModelingBase(at, focus.base)) continue;
        steps.push({
          ref: focus.ref,
          location: {
            kind: 'step',
            flowId,
            stepRef,
            title: `${location.title} · 第 ${step.sequence} 步`,
          },
        });
      }
    }
    return steps;
  }
  async function accept(
    result: ModelingExecuteResponse,
    {
      verifiedReceipt = false,
      repairedDraft,
    }: {
      verifiedReceipt?: boolean;
      repairedDraft?: string;
    } = {},
  ) {
    const key = digestCanonicalJson(result);
    if (results.get(result.operationId) === key) return;
    results.set(result.operationId, key);
    if (results.size > 256) results.delete(results.keys().next().value!);
    const operationId = result.operationId;
    if (result.status !== 'previewed') {
      repairableInvalid =
        result.status === 'invalid' &&
        (status === 'completed' || repairableInvalid === result.editId)
          ? result.editId
          : undefined;
    }
    switch (result.status) {
      case 'previewed':
        if (
          status === 'blocked' &&
          repairedDraft &&
          repairedDraft === repairableInvalid
        ) {
          status = 'completed';
          repairableInvalid = undefined;
        }
        return;
      case 'committed': {
        if (result.base.revision < base.revision) return;
        base = result.base;
        saved = true;
        verified = false;
        status = 'completed';
        if (promptTrace && !verifiedReceipt)
          options.attribute?.(result.checkpoint.id, promptTrace);
        // Navigation is optional: an unavailable location cannot invalidate a receipt.
        const targets = await host
          .locateMany(result.changes, result.base)
          .catch(() => undefined);
        const locations: Record<string, ModelingSourceLocation> = {};
        targets?.forEach((target, index) => {
          const change = result.changes[index];
          if (change && target) locations[change.id] = target;
        });
        emit({
          kind: 'model.committed',
          ...(targets && {
            locations,
            steps: await changedSteps(locations, result.base).catch(() => []),
          }),
          operationId,
          checkpoint: result.checkpoint,
          changes: result.changes,
          ...(result.storyChanges && { storyChanges: result.storyChanges }),
          ...(result.rehearsals && { rehearsals: result.rehearsals }),
          checks: result.checks,
        });
        return;
      }
      case 'unchanged':
        if (result.base.revision >= base.revision) base = result.base;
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
    isAuthorized: host.port.isAuthorized,
    listTools: host.port.listTools,
    async call(name, args, requestSignal) {
      const signal =
        controller && requestSignal
          ? AbortSignal.any([controller.signal, requestSignal])
          : (controller?.signal ?? requestSignal);
      signal?.throwIfAborted();
      const repairedDraft =
        name === 'execute'
          ? (args as { editId?: string } | null)?.editId
          : undefined;
      if (repairedDraft) trace?.repair();
      const invoke = () => {
        // Attribute answers to every context the runner could read in this turn.
        includeReadScope();
        return host.port.call(name, args, signal);
      };
      const result = active
        ? await withToolActivity(emit, name, args, undefined, signal, invoke)
        : await invoke();
      if ('base' in result && result.base.revision >= base.revision)
        base = result.base;
      if (name === 'execute' && 'operationId' in result) {
        await accept(result, { repairedDraft });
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
        if (result.mode === 'replay') verified = result.passed;
        // A diff references steps, whereas inspected citations reference sources.
        // Resolve the steps independently; hypothetical values are not citations.
        const differences =
          'diff' in result.data ? result.data.diff : undefined;
        let stepLocations: Record<string, ModelingSourceLocation> | undefined;
        const firstFailure =
          result.data.blockingRef ??
          result.data.steps.find((step) => !step.passed)?.ref;
        const reads = result.data.steps.flatMap(({ ref, read }) =>
          read ? [{ ref, read }] : [],
        );
        if (differences?.length || firstFailure || reads.length) {
          const steps: ModelingRef[] = (differences ?? []).flatMap(({ ref }) =>
            ref.kind === 'step' ? [ref] : [],
          );
          if (firstFailure?.kind === 'step') steps.push(firstFailure);
          for (const { ref } of reads) steps.push(ref);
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
            ...(result.provenance && { provenance: result.provenance }),
            verificationStatus: result.verificationStatus,
            passed: result.passed,
            compiledCount: result.compiledCount,
            totalCount: result.totalCount,
            firstFailure,
            ...(reads.length && { reads }),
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
  let promptWriteTurn: ModelingWriteTurn | undefined;
  const runner = options.prompt?.({
    onActivity: emit,
    port: {
      ...port,
      bindAuthority: host.port.bindAuthority,
      bindDraftAuthority: host.port.bindDraftAuthority,
      readDraftContext: host.port.readDraftContext,
      async call(name, args, signal) {
        if (!promptWriteTurn) throw Error('modeling.turn_inactive');
        if (name !== 'rehearse' || !saved) return port.call(name, args, signal);
        const result = await port.call(name, args, signal).catch(() => ({
          status: 'denied' as const,
          reason: signal?.aborted ? 'replay.cancelled' : 'replay.failed',
        }));
        if (result.status === 'denied' || result.status === 'stale') {
          verified = false;
          emit({
            kind: 'rehearsal.finished',
            mode: 'replay',
            passed: false,
            compiledCount: 0,
            totalCount: 0,
            verificationStatus: 'incomplete',
            gaps: [{ code: `replay.${result.status}`, message: result.reason }],
          });
        }
        return result;
      },
      beginTurn() {
        if (!promptWriteTurn) throw Error('modeling.turn_inactive');
        return promptWriteTurn;
      },
    },
    root: editor.root,
    taskId,
    mode,
    selection,
  });
  function track(scopeTurnId: string | undefined, work: () => Promise<void>) {
    if (closed) throw Error('task.closed');
    if (active) throw Error('task.busy');
    const running = Promise.resolve()
      .then(() => eventScope.run(captureScope(scopeTurnId), work))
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
    const code =
      error instanceof ModelTransactionUnknownError
        ? 'workspace.unknown'
        : error instanceof Error
          ? error.message
          : '';
    const reason =
      code === 'SOURCE_CHANGED' ||
      code === 'eml.baseline_changed' ||
      code === 'selection.stale' ||
      code === 'proposal.unavailable' ||
      code === 'review.revision_stale' ||
      code === 'review.target_stale' ||
      code === 'review.scope_changed' ||
      code === 'review.choice_unavailable'
        ? 'stale'
        : code === 'review.choice_not_authorized' ||
            code === 'review.write_not_authorized' ||
            code === 'review.scope_denied'
          ? 'denied'
          : 'failed';
    status = reason === 'failed' ? 'failed' : 'blocked';
    emit({
      kind: 'task.blocked',
      reason,
      code: /^[\w.-]+$/.test(code) ? code : undefined,
    });
  }
  return {
    port: {
      ...port,
      call(name, args, signal) {
        // Public reads can overlap a turn or outlive it; their authorization
        // belongs to this call, not to the previous or current answer.
        return eventScope.run(captureScope(turnId), () =>
          port.call(name, args, signal),
        );
      },
    },
    run(nextTurnId, action, { trustedUserInput } = {}) {
      if (turns.has(nextTurnId)) throw Error('TURN_ID_REUSED');
      if (host.proposal()) throw Error('PROPOSAL_PENDING');
      const next = new AbortController();
      const work = track(nextTurnId, async () => {
        const read = eventScope.getStore()?.read;
        draftScope = read;
        status = 'completed';
        repairableInvalid = undefined;
        validating = verified = saved = false;
        shownSources.clear();
        let answer: string | undefined;
        let cited: { ref: ModelingRef; field: string }[] | undefined;
        let citationMarks: WorkbenchPromptResult['citationMarks'];
        let unresolved: string[] | undefined;
        let candidates: string[] | undefined;
        let intent: WorkbenchPromptResult['intent'];
        let invalidAnswer = false;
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
          if (selection && action.kind !== 'undo') includeReadScope();
          const focus =
            selection && action.kind !== 'undo'
              ? await host.focus(
                  wholeFlow ? { flowId: selection.flowId } : selection,
                )
              : undefined;
          const at = focus?.base ?? current;
          const snapshot = editor.snapshot();
          beforeDocument = snapshot.document;
          base = at;
          const draft =
            action.kind === 'repair' ? host.repairTarget(at) : undefined;
          emit({
            kind: 'task.started',
            mode,
            selection,
            title: focus?.title,
            emlIntent: action.kind === 'eml' ? action.intent : draft?.intent,
          });
          started = true;
          if (selection && !focus && action.kind !== 'undo')
            throw Error('selection.stale');
          const { signal } = next;
          signal.throwIfAborted();
          switch (action.kind) {
            case 'prompt': {
              if (
                mode === 'W' &&
                action.expectedBase &&
                !sameModelingBase(action.expectedBase, at)
              )
                throw Error('selection.stale');
              const review = action.review;
              const scope = review ? reviewTargetKey(review.target) : null;
              if (reviewScope !== undefined && reviewScope !== scope)
                throw Error('review.scope_changed');
              if (review) {
                const grant = readGrant();
                if (grant?.contexts !== 'all')
                  throw Error('review.scope_denied');
                includeReadScope(grant);
                if (
                  review.revision !== at.revision ||
                  snapshot.revision !== at.revision ||
                  snapshot.persistedRevision !== at.revision ||
                  !sameModelingBase(current, at)
                )
                  throw Error('review.revision_stale');
              }
              const resolved =
                review &&
                resolveReviewContext(
                  editor.root,
                  snapshot.document,
                  review,
                  selection,
                  mode,
                  trustedUserInput,
                );
              const inferredStep = resolved?.context.selectedStep?.ref;
              const promptSelection =
                resolved?.focusSelection ??
                (selection && !selection.stepRef && inferredStep
                  ? { flowId: selection.flowId, stepRef: inferredStep }
                  : undefined);
              const promptFocus = promptSelection
                ? await host.focus(promptSelection)
                : focus;
              if (
                inferredStep &&
                (!promptFocus || !sameModelingBase(promptFocus.base, at))
              )
                throw Error('review.revision_stale');
              reviewScope = scope;
              if (!runner) throw Error('AI_NOT_CONFIGURED');
              const discussionOnly =
                mode === 'R' ||
                resolved?.context.intent === 'discussion' ||
                (!review && discussionRequest(action.text));
              const business = mode === 'R' && !review && action.business;
              // Never carry a submitted choice forward as the previous task goal.
              const followPrevious =
                turns.size > 1 && !previousChoice && !resolved?.choice;
              previousChoice = !!resolved?.choice;
              if (trustedUserInput && !discussionOnly && !resolved?.choice)
                host.supplementDraft(at, nextTurnId, action.text);
              const projection = createAnswerDraft();
              let update = 0;
              let timer: ReturnType<typeof setTimeout> | undefined;
              let text = '';
              let ended = false;
              const flush = () => {
                clearTimeout(timer);
                timer = undefined;
                if (
                  ended ||
                  closed ||
                  signal.aborted ||
                  nextTurnId !== turnId ||
                  text === (liveDraft?.text ?? '')
                )
                  return;
                liveDraft = {
                  version: MODELING_WORKBENCH_VERSION,
                  taskId,
                  turnId: nextTurnId,
                  base,
                  sequence,
                  kind: 'assistant.draft',
                  update: ++update,
                  text,
                };
                draftCursor = { ...liveDraft, text: '' };
                notify(
                  canRead(read, readGrant()?.contexts)
                    ? liveDraft
                    : draftCursor,
                );
              };
              let stage:
                | {
                    activityId: string;
                    phase: 'validation' | 'answer';
                    label: string;
                  }
                | undefined;
              const endStage = (success: boolean) => {
                if (stage)
                  emit({
                    kind: 'task.activity',
                    ...stage,
                    status: success ? 'completed' : 'failed',
                    outcome: signal.aborted ? 'cancelled' : undefined,
                  });
                stage = undefined;
              };
              const startStage = (
                label: string,
                phase: 'validation' | 'answer',
              ) => {
                endStage(true);
                stage = { activityId: randomUUID(), phase, label };
                emit({ kind: 'task.activity', ...stage, status: 'started' });
              };
              let result: WorkbenchPromptResult | undefined;
              const writeTurn = host.port.beginTurn(
                resolved
                  ? {
                      review: resolved.choice,
                      reviewReadOnly: discussionOnly,
                      reviewRevision: at.revision,
                      reviewOccurrences: resolved.occurrences,
                      reviewComments: resolved.comments,
                      reviewDispute: resolved.dispute,
                      reviewEngineering: resolved.engineering,
                      reviewEvolution: resolved.evolution,
                    }
                  : trustedUserInput && mode === 'W' && selection
                    ? { variationSelection: selection.flowId }
                    : undefined,
              );
              let settled = false;
              promptWriteTurn = {
                replayTargets: writeTurn.replayTargets,
                deferReplay: writeTurn.deferReplay,
                async finish(outcome, signal) {
                  if (settled) return;
                  settled = true;
                  const receipt = await writeTurn.finish(outcome, signal);
                  if (receipt) await accept(receipt);
                  return receipt;
                },
              };
              try {
                result = await runner.run({
                  turnId: nextTurnId,
                  text: action.text,
                  signal,
                  readDraftTarget: (at) =>
                    resolved?.choice ||
                    resolved?.comments ||
                    resolved?.dispute ||
                    resolved?.engineering ||
                    resolved?.evolution
                      ? undefined
                      : host.repairTarget(at),
                  focus: promptFocus && {
                    ref: promptFocus.ref,
                    ...(resolved?.focusField && {
                      fields: [resolved.focusField],
                    }),
                  },
                  followPrevious,
                  discussionOnly,
                  ...(business && { business }),
                  ...(resolved && {
                    review: { base: at, context: resolved.context },
                  }),
                  traceSpan: trace?.span,
                  onStream(event) {
                    if (ended || signal.aborted) return;
                    if (
                      event.kind === 'answer_start' ||
                      event.kind === 'tool_started'
                    ) {
                      projection.reset();
                      text = '';
                      flush();
                      endStage(false);
                    } else if (event.kind === 'answer_delta') {
                      text = projection.push(event.text);
                      if (text && !stage) startStage('整理业务回答', 'answer');
                      if (!text || !liveDraft?.text) flush();
                      else timer ??= setTimeout(flush, 40);
                    }
                  },
                  onValidation(phase) {
                    if (ended || signal.aborted) return;
                    validating = true;
                    flush();
                    startStage(
                      phase === 'sources'
                        ? '核验回答中的原件字段'
                        : '确认模型版本与权限',
                      'validation',
                    );
                  },
                });
              } finally {
                ended = true;
                clearTimeout(timer);
                liveDraft = undefined;
                endStage(result?.status === 'completed' && !signal.aborted);
                const keepProposal =
                  host.proposal() &&
                  (result?.status === 'completed' ||
                    (result?.status === 'blocked' &&
                      result.blocked === 'approval'));
                try {
                  await promptWriteTurn.finish(
                    signal.aborted
                      ? 'discard'
                      : keepProposal
                        ? 'needs_approval'
                        : result?.status === 'completed'
                          ? 'completed'
                          : 'discard',
                    signal,
                  );
                } finally {
                  promptWriteTurn = undefined;
                }
              }
              if (
                result.status === 'completed' ||
                (resolved && result.status === 'blocked') ||
                (result.status === 'failed' && result.code === 'invalid_answer')
              )
                answer = result.answer;
              unresolved = result.unresolved;
              candidates = result.candidates;
              invalidAnswer = result.code === 'invalid_answer';
              if (business && promptFocus && !unresolved?.length)
                intent = result.intent;
              // A verified publication stays visible even if the answer is interrupted.
              if (result.status !== 'completed') status = result.status;
              const scopeBlock = events.find(
                (event) =>
                  event.turnId === nextTurnId &&
                  event.kind === 'task.blocked' &&
                  event.code &&
                  Object.hasOwn(scopedWriteAnswers, event.code),
              );
              if (scopeBlock?.kind === 'task.blocked' && scopeBlock.code) {
                status = 'blocked';
                answer = scopedWriteAnswers[scopeBlock.code];
              }
              if (
                result.blocked &&
                !events.some(
                  (event) =>
                    event.turnId === nextTurnId &&
                    event.kind === 'task.blocked' &&
                    event.reason === result.blocked,
                )
              )
                emit({
                  kind: 'task.blocked',
                  reason: result.blocked,
                  code: result.code,
                });
              if (answer && !scopeBlock && result.sources?.length) {
                const current = result.sources.filter((source) =>
                  sameModelingBase(source.base, base),
                );
                await addSources(base, current);
                cited = current.map(({ ref, field }) => ({ ref, field }));
                if (current.length === result.sources.length)
                  citationMarks = result.citationMarks;
              }
              break;
            }
            case 'eml':
            case 'repair': {
              if (reviewScope) throw Error('review.scope_changed');
              reviewScope = null;
              const common = {
                base: at,
                operationId: randomUUID(),
                description: '工作台模型修改',
              };
              let change;
              if (action.kind === 'eml') {
                if (
                  action.expectedBase &&
                  !sameModelingBase(action.expectedBase, at)
                )
                  throw Error('eml.baseline_changed');
                change = { program: action.program, intent: action.intent };
              } else {
                if (!draft || (action.intent && action.intent !== draft.intent))
                  throw Error('selection.stale');
                change = {
                  editId: draft.editId,
                  editVersion: draft.editVersion,
                  edits: action.edits,
                  intent: draft.intent,
                };
              }
              const result = await port.call(
                'execute',
                { ...common, ...change },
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
              await accept(
                await host.undo(action.checkpoint, action.base, signal),
              );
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
            emit({
              kind: 'task.started',
              mode,
              selection,
              emlIntent:
                action.kind === 'eml' || action.kind === 'repair'
                  ? action.intent
                  : undefined,
            });
          failed(error);
        } finally {
          if (controller?.signal.aborted) status = 'cancelled';
          emit({
            kind: 'task.finished',
            status,
            saved,
            verified,
            ...(answer &&
              (status === 'completed' ||
                status === 'blocked' ||
                (status === 'failed' && invalidAnswer)) && {
                answer,
                cited,
                citationMarks,
              }),
            unresolved: status === 'cancelled' ? undefined : unresolved,
            ...((status === 'completed' || invalidAnswer) &&
              candidates && { candidates }),
            ...(status === 'completed' && answer && intent && { intent }),
          });
          if (!host.proposal() || status === 'cancelled')
            await trace?.finish(status);
        }
      });
      turns.add(nextTurnId);
      turnId = nextTurnId;
      draftCursor = undefined;
      controller = next;
      return work;
    },
    decide(decision) {
      return track(turnId, async () => {
        const approver = authorizeTask()?.approver;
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
          await accept(result);
        } catch (error) {
          failed(error);
        }
        emit({ kind: 'task.finished', status, saved, verified });
        if (!host.proposal()) await trace?.finish(status);
      });
    },
    verify(ref) {
      return track(turnId, async () => {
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
          await accept(result.data.receipt, { verifiedReceipt: true });
          emit({ kind: 'task.finished', status, saved, verified });
        } else throw Error('operation.unavailable');
      });
    },
    cancel() {
      liveDraft = undefined;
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
      const grant = readGrant();
      // Supply the latest draft cursor with empty text when the scope no
      // longer permits it, so equal-sequence recovery replaces cached text.
      const draft = canRead(draftScope, grant?.contexts)
        ? liveDraft
        : draftCursor;
      return {
        taskId,
        sequence,
        revision: editor.state().revision,
        events: events.map((event) => visibleEvent(event, grant)),
        ...(active && draft && { draft }),
        active: !!active,
      };
    },
    async locate(at, ref, field) {
      const grant = readGrant();
      if (!grant || at.revision !== editor.state().revision) return;
      // Authorize exactly the sources in the retained snapshot. A single
      // journey can contain more fields than a fixed-size lookup cache.
      const visible = events.find(
        (event) =>
          sameModelingBase(event.base, at) &&
          canRead(eventScopes.get(event), grant.contexts) &&
          ((event.kind === 'model.committed' &&
            field === 'change' &&
            ((!!event.locations?.[ref.id] &&
              event.changes.some(
                (change) => change.kind === ref.kind && change.id === ref.id,
              )) ||
              event.steps?.some(
                (step) => step.ref.kind === ref.kind && step.ref.id === ref.id,
              ))) ||
            (event.kind === 'rehearsal.finished' &&
              field === 'rehearsal' &&
              ref.kind === 'step' &&
              (event.firstFailure?.id === ref.id ||
                event.differences?.some(
                  (change) =>
                    change.ref.kind === 'step' && change.ref.id === ref.id,
                )) &&
              !!event.stepLocations?.[ref.id]) ||
            (event.kind === 'source.resolved' &&
              event.sources.some(
                (source) =>
                  source.jump &&
                  source.field === field &&
                  source.ref.kind === ref.kind &&
                  source.ref.id === ref.id,
              ))),
      );
      if (!visible) return;
      const location = await host.locate(ref, at);
      return canRead(eventScopes.get(visible), readGrant()?.contexts)
        ? location
        : undefined;
    },
  };
}
