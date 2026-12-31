import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  measureAsyncStage,
  measureStage,
  type ObserveModelingStage,
} from './workbenchTrace.js';
import { compileSource } from '@evidence/compiler';
import {
  ModelingMcpRequestError,
  type ModelingPort,
} from '@evidence/mcp/modeling';
import type {
  AuthoringPlan,
  ChangePlan,
  PlanExecutionScope,
  PlanScope,
  RepresentationGrant,
} from '@evidence/model-core/change-plan';
import { ModelTransactionUnknownError } from '@evidence/model-io';
import { digestCanonicalJson as digest } from '@evidence/schema';
import {
  modelingProtocol,
  sameModelingBase,
  type ModelingBase,
  type ModelingDiagnostic,
  type ModelingMode,
  type ModelingRequest,
  type ModelingResponse,
  type ModelingExecuteResponse as Result,
  type ModelingRef,
  type ModelingSourceLocation,
} from '@evidence/protocol/modeling';
import { newReadRoleConflict } from '../authoring.js';
import {
  collectDraftReuse,
  type DraftContextReader,
} from './draftingContext.js';
import { Drafts, type Draft } from './drafts.js';
import type { ModelingWriteTurn } from './agent.js';
import {
  diagnosticGuide,
  MODELING_GUIDE_VERSION,
  readGuide,
} from './guides.js';
import { inspect, entityKind, pending, References } from './inspect.js';
import { findOccurrence, occurrenceKey } from './inspectEvidence.js';
import { differences, type Targets } from './changes.js';
import {
  rehearse,
  replayFlowsFor,
  type EntitlementPolicy,
} from './rehearse.js';
import { describeMissingStoryInput } from './storyInputs.js';
import {
  rehearseCandidate,
  validateCandidateCounterexamples,
} from './candidate.js';
import { denied, unknown, lifetime } from './receipts.js';
import {
  preservesOtherReviewOccurrences,
  validateReviewComments,
  type ReviewCommentScope,
  type ReviewOccurrenceScope,
} from './reviewOccurrences.js';
import {
  matchesReviewDispute,
  prepareReviewDispute,
  type ReviewDisputeScope,
} from './reviewDisputes.js';
import {
  resolveEvolutionContext,
  validateEvolutionWrite,
  type EvolutionReviewContext,
} from './evolution.js';
import type { ReviewEngineeringScope } from './reviewContext.js';
import {
  Workspace,
  type ActiveModelingEditor,
  type OpenState,
  type Publication as WorkspacePublication,
} from './workspace.js';

export { createModelingTask } from './agent.js';
export type {
  ModelingCitation,
  ModelingCitationResolution,
  ModelingTask,
  ModelingTaskAnswer,
  ModelingTaskDecision,
  ModelingTaskInput,
  ModelingTaskObservation,
  ModelingTaskOptions,
  ModelingTaskPause,
  ModelingTaskRecord,
  ModelingTaskResult,
} from './agent.js';

/** Only the owning workbench can start a prompt turn with these capabilities. */
export interface ModelingPromptOptions {
  review?: { revision: number; assumptionId: string; choice: string };
  reviewReadOnly?: boolean;
  reviewRevision?: number;
  reviewOccurrences?: ReviewOccurrenceScope;
  reviewComments?: ReviewCommentScope;
  reviewDispute?: ReviewDisputeScope;
  reviewEngineering?: ReviewEngineeringScope;
  reviewEvolution?: EvolutionReviewContext;
  variationSelection?: string;
}

export interface ModelingGrant extends PlanScope {
  subject: string;
  task: string;
  client: string;
  mode: ModelingMode;
  expires: number;
  approver?: string;
  approveEach?: boolean;
  targets?: Targets;
  evidenceVersion?: string;
  goal?: string;
  selection?: string;
  target?: string;
}
type Execute = Extract<ModelingRequest, { name: 'execute' }>['arguments'];
type Approval = Extract<Result, { status: 'needs_approval' }>;
type Publication = WorkspacePublication &
  Pick<Extract<Result, { status: 'committed' }>, 'storyChanges'>;
type Proposal = {
  draft: Draft;
  operation: Publication;
  response: Approval;
  expires: number;
  digest: string;
  changes: ReturnType<typeof differences>;
  source: string;
  session: OpenState['session'];
  next: References;
  facts?: string[];
};
type PendingPublication = Pick<
  Proposal,
  'draft' | 'operation' | 'session' | 'next' | 'source'
>;
type WriteTurn = {
  options: ModelingPromptOptions;
  attempted?: boolean;
  reviewDraft?: string;
  candidate?: PendingPublication;
  proposal?: Proposal;
  conflict?: Result;
};
type Decision = {
  proposalRef: Approval['proposalRef'];
  digest: string;
  approver: string;
  approved: boolean;
};
const stale = (operationId: string, base: ModelingBase): Result => ({
  operationId,
  committed: false,
  status: 'stale',
  base,
  reason: 'baseline.changed',
});

/** Bind exactly one host task. Never hand the approval/undo capability to MCP. */
export async function openModelingWorkspace(
  root: string,
  authorize: () => ModelingGrant | undefined,
  now: () => number = Date.now,
  host?: {
    editor?: ActiveModelingEditor;
    authorizeEntitlement?: EntitlementPolicy;
    requireRehearsal?: boolean;
    checked?: (
      base: ModelingBase,
      result: Extract<Result, { status: 'previewed' }>,
      plan?: AuthoringPlan,
      document?: OpenState['snapshot']['document'],
    ) => void;
    read?: (
      request: ModelingRequest,
      result: Extract<ModelingResponse, { status: 'ok' }>,
      document: OpenState['snapshot']['document'],
      refs: References,
    ) => void;
    observe?: ObserveModelingStage;
  },
) {
  const initial = structuredClone(authorize());
  if (
    !initial ||
    !initial.subject ||
    !initial.client ||
    !initial.task ||
    initial.expires <= now()
  )
    throw Error('grant.invalid');
  const workspace = new Workspace(
    root,
    now,
    host?.editor,
    host?.authorizeEntitlement,
  );
  const owner = digest(initial.subject);
  const binding = digest([initial.subject, initial.client, initial.task]);
  const drafts = new Drafts(now);
  let closed = false;
  let proposal: Proposal | undefined;
  let writeTurn: WriteTurn | undefined;
  let lastDecision:
    | { key: string; receipt: Result; authority: string }
    | undefined;
  const decisions = new Map<string, { authority: string; approved: boolean }>();
  let refs = new References();
  let referenceKey = '';
  const checkpointGrants = new Map<string, string>();
  const memory = new Map<
    string,
    { fingerprint: string; result: Result; expires: number; authority: string }
  >();
  const inflight = new Map<
    string,
    { fingerprint: string; authority: string; result: Promise<Result> }
  >();
  function liveGrant() {
    if (closed) return;
    const value = authorize();
    if (
      !value ||
      value.expires <= now() ||
      digest([value.subject, value.client, value.task]) !== binding
    ) {
      close();
      return;
    }
    return value;
  }
  function grant() {
    const value = liveGrant();
    return value && structuredClone(value);
  }
  function close() {
    closed = true;
    proposal = undefined;
    lastDecision = undefined;
    decisions.clear();
    checkpointGrants.clear();
    drafts.clear();
    refs = new References();
    memory.clear();
  }
  function update(current: OpenState, g: ModelingGrant) {
    const key = digest([current.base, g.mode, g.contexts, g.targets ?? null]);
    if (key !== referenceKey) {
      refs = new References();
      referenceKey = key;
    }
    if (
      proposal &&
      (!drafts.current(proposal.draft) ||
        proposal.expires <= now() ||
        !proposal.operation.verify() ||
        proposal.session !== current.session ||
        !sameModelingBase(proposal.draft.base, current.base))
    ) {
      const id = proposal.operation.operationId;
      const cached = memory.get(id);
      if (cached)
        cached.result = sameModelingBase(proposal.draft.base, current.base)
          ? denied(id, 'proposal.expired')
          : stale(id, current.base);
      drafts.discard(proposal.draft.editId);
      proposal = undefined;
    }
  }
  // Keep the port available to report unknown without exposing a partial snapshot.
  try {
    await workspace.run(async (current) => {
      update(current, initial);
    });
  } catch (error) {
    if (!(error instanceof ModelTransactionUnknownError)) throw error;
  }
  function remember(result: Result, fingerprint: string, authority: string) {
    if (!closed && result.status !== 'unknown') {
      if (memory.size >= 1024) memory.delete(memory.keys().next().value!);
      memory.set(result.operationId, {
        fingerprint,
        authority,
        result,
        expires: now() + lifetime,
      });
    }
    return result;
  }
  function retire(
    op: Publication,
    reason: 'proposal.abandoned' | 'candidate.abandoned',
  ) {
    const cached = memory.get(op.operationId);
    if (cached) {
      cached.result = denied(op.operationId, reason);
      cached.expires = now() + lifetime;
    }
  }
  function visibleReceipt(
    result: Result,
    contexts?: ModelingGrant['contexts'],
  ) {
    if (
      result.status !== 'committed' ||
      !result.storyChanges ||
      (contexts ?? liveGrant()?.contexts) === 'all'
    )
      return result;
    // Operation receipts remain readable by their owner after a grant narrows,
    // but story metadata is only visible with story access.
    const { storyChanges: _, ...receipt } = result;
    return receipt;
  }
  function savedReceipt(current: OpenState, id: string, fingerprint?: string) {
    const saved = current.book.lookup(id, owner, fingerprint);
    if (saved?.status !== 'committed') return saved;
    const cached = memory.get(id)?.result;
    // Disk confirms the save; only this session can supply the matching diff.
    if (
      cached?.status === 'committed' &&
      cached.storyChanges &&
      cached.checkpoint.id === saved.checkpoint.id &&
      sameModelingBase(cached.base, saved.base)
    )
      return { ...saved, storyChanges: cached.storyChanges };
    return saved;
  }
  function previous(
    current: OpenState,
    id: string,
    authority: string,
    fingerprint?: string,
  ) {
    const saved = savedReceipt(current, id, fingerprint);
    if (saved) return saved;
    const item = memory.get(id);
    if (!item) return;
    if (item.expires <= now()) return unknown(id);
    if (
      item.authority !== authority ||
      (fingerprint && item.fingerprint !== fingerprint)
    )
      return denied(id, 'operation.reused');
    return item.result;
  }
  function authorized(authority: string, signal?: AbortSignal) {
    const current = grant();
    return (
      !signal?.aborted &&
      !!current &&
      current.mode !== 'R' &&
      digest(current) === authority
    );
  }
  async function publish(
    current: OpenState,
    op: Publication,
    next: References,
  ) {
    const result = await workspace.publish(current, op, host?.observe);
    if (result.status === 'committed') {
      const g = grant();
      if (g) {
        referenceKey = digest([
          result.base,
          g.mode,
          g.contexts,
          g.targets ?? null,
        ]);
        refs = next;
      }
      if (op.storyChanges) return { ...result, storyChanges: op.storyChanges };
    }
    return result;
  }
  async function execute(
    current: OpenState,
    args: Execute,
    g: ModelingGrant,
    authority: string,
    fingerprint: string,
    signal?: AbortSignal,
    turn?: WriteTurn,
  ): Promise<Result> {
    const { base, session, snapshot } = current;
    const { operationId } = args;
    const options = turn?.options;
    const decision = options?.review;
    const occurrenceScope = options?.reviewOccurrences;
    const commentScope = options?.reviewComments;
    const disputeScope = options?.reviewDispute;
    const engineering = options?.reviewEngineering;
    let evolution = options?.reviewEvolution;
    const scopedDraft =
      decision || commentScope || disputeScope || engineering || evolution;
    if (!authorized(authority, signal) || (turn && writeTurn !== turn))
      return denied(operationId, 'grant.revoked');
    if (turn && (turn.candidate || turn.proposal || turn.conflict)) {
      const result = denied(operationId, 'turn.single_candidate');
      if (args.intent === 'apply') turn.conflict ??= result;
      return result;
    }
    if (!sameModelingBase(base, args.base)) return stale(operationId, base);
    if (current.book.uncertain)
      return args.intent === 'apply'
        ? unknown(operationId)
        : denied(operationId, 'workspace.uncertain');
    if (proposal && args.intent === 'preview')
      return denied(operationId, 'proposal.pending');
    if (scopedDraft && 'editId' in args && turn?.reviewDraft !== args.editId)
      return denied(operationId, 'review.edit_required');
    const start = drafts.begin(args, g.evidenceVersion ?? 'initial');
    if (!start.ok) return start.response;
    if (proposal) {
      const old = proposal.operation.operationId;
      const cached = memory.get(old);
      if (cached) cached.result = denied(old, 'proposal.replaced');
      proposal = undefined;
    }
    const { draft } = start;
    if (turn && scopedDraft) turn.reviewDraft = draft.editId;
    const common = { operationId, committed: false as const };
    const edit = {
      ...common,
      editId: draft.editId,
      editVersion: draft.editVersion,
    };
    const guarded =
      args.intent === 'apply' &&
      (!!scopedDraft || host?.requireRehearsal || args.requireRehearsal);
    function invalid(diagnostics: ModelingDiagnostic[]): Result {
      const repeated = drafts.failure(draft, diagnostics, 'invalid');
      return {
        ...edit,
        status: 'invalid',
        diagnostics,
        ...(repeated && { repairBlocked: true as const }),
      };
    }
    function scopedDenial(reason: string): Result {
      drafts.discard(draft.editId);
      const result = denied(operationId, reason);
      if (turn && args.intent === 'apply') turn.conflict = result;
      return result;
    }
    function askForFacts(issues: ModelingDiagnostic[]): Result {
      drafts.failure(draft, issues, 'needs_facts');
      return {
        ...edit,
        status: 'needs_facts',
        questions: [
          ...new Set(issues.map(({ message, code }) => message ?? code)),
        ],
        candidates: issues.flatMap((issue) => issue.candidates ?? []),
        sources: [],
      };
    }
    const doc = session.getDocument();
    const assumption =
      decision &&
      doc.assumptions?.find(({ id }) => id === decision.assumptionId);
    if (
      decision &&
      (g.mode !== 'W' ||
        g.contexts !== 'all' ||
        !assumption ||
        assumption.status !== 'ai_assumed' ||
        !decision.choice.trim() ||
        decision.choice !== decision.choice.trim() ||
        assumption.currentChoice === decision.choice)
    ) {
      drafts.discard(draft.editId);
      return denied(operationId, 'review.choice_unavailable');
    }
    const local = session.version();
    const requested: RepresentationGrant[] = [];
    const facts: string[] = [];
    // Only domain permissions enter the engine. Tool metadata, approval rights
    // and the manual editor's host-command authority do not cross this boundary.
    const scope: PlanExecutionScope = {
      contexts: g.contexts,
      createContexts: g.createContexts,
      grants: g.grants,
    };
    const compileScope = {
      ...scope,
      subject: g.subject,
      handles: refs.handles(local, doc.manifest.id, g.subject),
      requestRepresentation:
        host?.editor && g.approver && g.mode === 'W' && args.intent === 'apply'
          ? (fact: RepresentationGrant, question: string) => {
              requested.push(fact);
              facts.push(question);
            }
          : undefined,
    };
    const compiled = measureStage(host?.observe, 'compile', operationId, () =>
      compileSource(draft.program, {
        model: doc,
        base: local,
        scope: compileScope,
      }),
    );
    if (compiled.status === 'needs_facts')
      return askForFacts(compiled.questions);
    if (compiled.status === 'invalid') return invalid(compiled.diagnostics);
    if (engineering) {
      const [entry] = compiled.plan.commands;
      const command = entry?.command;
      const matching =
        engineering.operation === 'edit_derivation'
          ? command?.op === 'change_rule' &&
            command.ref === engineering.ruleId &&
            command.expression !== undefined &&
            command.counterexamples === undefined
          : command?.op === 'rule' &&
            command.rule.kind === 'derivation' &&
            command.rule.target.entityRef === engineering.entityId &&
            command.rule.target.attribute === engineering.fieldName;
      if (compiled.plan.commands.length !== 1 || !matching)
        return scopedDenial('review.engineering_outside_scope');
    }
    if (
      evolution?.variationKind !== 'roleify_and_invert_dependency' &&
      compiled.plan.commands.some(
        ({ command }) => command.op === 'invert_dependency',
      )
    )
      return scopedDenial('review.inversion_not_authorized');
    const variation = compiled.plan.commands.find(
      ({ command }) => command.op === 'spawn_variation',
    )?.command;
    if (!evolution && variation?.op === 'spawn_variation') {
      if (variation.variationKind === 'roleify_and_invert_dependency')
        return scopedDenial('review.inversion_not_authorized');
      try {
        evolution = resolveEvolutionContext(
          doc,
          options?.variationSelection ?? variation.sourceStoryId,
          {
            kind: 'variation',
            ...(options?.variationSelection
              ? {}
              : { variationKind: variation.variationKind }),
          },
          refs.storyIndex(doc, base),
        );
      } catch (error) {
        if (
          !(error instanceof Error) ||
          error.message !== 'review.target_stale'
        )
          throw error;
        return scopedDenial('review.target_stale');
      }
    }
    let disputeChallenge: AuthoringPlan | undefined;
    let supplement: ChangePlan | undefined;
    if (disputeScope) {
      const review = prepareReviewDispute(
        refs.storyIndex(doc, base),
        compiled.plan,
        disputeScope,
      );
      if (review.status === 'outside_scope')
        return scopedDenial('review.dispute_outside_scope');
      if (review.status === 'evidence_unavailable') {
        const { origin } = review;
        if (origin.kind !== 'eml') throw Error('EML 计划缺少源码位置。');
        return askForFacts([
          {
            code: 'review.evidence_unavailable',
            message: '哪张现有凭证的具体字段能补足这项争议？',
            line: origin.line,
            column: origin.column,
          },
        ]);
      }
      if (review.status === 'challenge') disputeChallenge = review.plan;
      else supplement = review.plan;
    }
    const authored = disputeChallenge ?? compiled.plan;
    const requiredReplays = evolution && {
      flowIds: new Set([evolution.baseFlowId]),
      ...(evolution.variationKind === 'roleify_and_invert_dependency' && {
        inversionBaselineId: evolution.baseFlowId,
      }),
    };
    if (requiredReplays && evolution) {
      if (evolution.comparisonFlowId)
        requiredReplays.flowIds.add(evolution.comparisonFlowId);
      if (variation?.op === 'spawn_variation') {
        requiredReplays.flowIds.add(variation.storyId);
        if (variation.journeyId)
          requiredReplays.flowIds.add(variation.journeyId);
      }
    }
    const reviewFlows = assumption
      ? assumption.targetRefs.map(({ storyId }) => storyId)
      : requiredReplays && [...requiredReplays.flowIds];
    const plan = reviewFlows?.some((id) => !authored.affectedFlows.includes(id))
      ? {
          ...authored,
          affectedFlows: [
            ...new Set([...authored.affectedFlows, ...reviewFlows]),
          ],
        }
      : authored;
    const preflight = measureStage(
      host?.observe,
      'preflight',
      operationId,
      () => {
        // These grants belong only to this isolated candidate. They never enter
        // the task's authority, and publication needs two distinct decisions.
        const prepared = session.preparePlan(
          supplement ?? plan,
          supplement
            ? { ...scope, allowHostCommands: true }
            : requested.length
              ? { ...scope, grants: [...(g.grants ?? []), ...requested] }
              : scope,
          decision && { id: decision.assumptionId, choice: decision.choice },
        );
        if (prepared.status === 'invalid' || prepared.status === 'stale')
          return { status: prepared.status, prepared, delta: undefined };
        const delta = differences(
          doc,
          prepared.document,
          plan.affectedFlows,
          refs,
          g.mode === 'A' ? (g.targets ?? []) : undefined,
          assumption && decision && { assumption, choice: decision.choice },
          supplement && disputeScope?.disputeId,
        );
        const forbidden =
          !delta.allowed ||
          (g.contexts !== 'all' &&
            (plan.affectedFlows.length > 0 ||
              delta.changes.some((change) =>
                ['story', 'journey', 'dispute'].includes(change.kind),
              )));
        if (!forbidden && newReadRoleConflict(doc, prepared.document)) {
          const origin =
            plan.commands.find(
              ({ command }) =>
                command.op === 'story' ||
                command.op === 'journey' ||
                command.op === 'author_sources',
            )?.origin ?? plan.commands[0].origin;
          return {
            status: 'invalid' as const,
            prepared: {
              status: 'invalid' as const,
              diagnostics: [
                {
                  origin,
                  code: 'API_READ_ROLE_CONFLICT',
                  message: '查询步骤对同一角色同时允许和拒绝访问。',
                },
              ],
            },
            delta: undefined,
          };
        }
        return {
          status: forbidden ? 'denied' : prepared.status,
          prepared,
          delta,
        };
      },
    );
    const { prepared, delta } = preflight;
    if (prepared.status === 'invalid') {
      if (
        g.contexts !== 'all' &&
        prepared.diagnostics.some(
          ({ code }) =>
            code === 'story.input.required' ||
            code === 'story.observation.required',
        )
      ) {
        // Context-scoped access never includes stories, even when a visible
        // entity change invalidates a story without changing any story data.
        return scopedDenial('scope.denied');
      }
      if (
        decision &&
        prepared.diagnostics.some(({ origin }) => origin?.kind !== 'eml')
      ) {
        // The trusted decision tail has no EML line of its own.
        drafts.discard(draft.editId);
        return denied(operationId, 'review.correction_mismatch');
      }
      const missing: ModelingDiagnostic[] = [];
      const diagnostics = prepared.diagnostics.map(
        ({ origin, storyInput, ...issue }) => {
          if (origin?.kind !== 'eml') throw new Error('EML 计划缺少源码位置。');
          const diagnostic = {
            ...issue,
            line: origin.line,
            column: origin.column,
          };
          if (
            issue.code !== 'story.input.required' &&
            issue.code !== 'story.observation.required'
          )
            return diagnostic;
          const detail = describeMissingStoryInput(
            doc,
            issue.code === 'story.input.required' ? 'input' : 'observation',
            storyInput,
            storyInput?.field,
          );
          if (detail.sample) diagnostic.message = detail.message;
          else if (guarded)
            missing.push({ ...diagnostic, message: detail.message });
          return diagnostic;
        },
      );
      if (missing.length) return askForFacts(missing);
      return invalid(diagnostics);
    }
    if (prepared.status === 'stale' || !delta) {
      drafts.discard(draft.editId);
      return stale(operationId, base);
    }
    if (preflight.status === 'denied') {
      drafts.discard(draft.editId);
      return denied(operationId, 'scope.denied');
    }
    if (delta.reviewDecision || (decision && !delta.reviewMatches)) {
      drafts.discard(draft.editId);
      return denied(
        operationId,
        delta.reviewDecision
          ? 'review.host_only'
          : 'review.correction_mismatch',
      );
    }
    if (
      occurrenceScope &&
      delta.changes.length &&
      !preservesOtherReviewOccurrences(
        refs.storyIndex(doc, base),
        prepared.document,
        occurrenceScope,
      )
    )
      return scopedDenial('review.instance_shared');
    if (commentScope && delta.changes.length) {
      const reason = validateReviewComments(
        doc,
        prepared.document,
        commentScope,
      );
      if (reason) return scopedDenial(reason);
    }
    if (
      disputeScope &&
      !matchesReviewDispute(doc, prepared.document, disputeScope)
    )
      return scopedDenial('review.dispute_outside_scope');
    if (evolution) {
      const reason = validateEvolutionWrite(
        doc,
        prepared.document,
        plan,
        evolution,
      );
      if (reason) return scopedDenial(reason);
    }
    const { diff, impact, requiredApprovals } = delta;
    const approvals = g.approveEach ? impact : requiredApprovals;
    const candidate =
      (guarded || evolution || args.intent === 'preview') &&
      delta.changes.length &&
      plan.affectedFlows.length
        ? rehearseCandidate(
            doc,
            prepared.document,
            plan,
            base,
            operationId,
            host?.observe,
            requiredReplays,
            host?.authorizeEntitlement,
          )
        : undefined;
    if (args.intent === 'apply' && (guarded || evolution) && candidate) {
      const { questions, diagnostics } = candidate;
      if (questions.length) return askForFacts(questions);
      if (diagnostics.length) return invalid(diagnostics);
      if (candidate.requiredReplaysPassed === false)
        return scopedDenial('review.evolution_replay_failed');
    }
    if (delta.changes.length) {
      const diagnostics = validateCandidateCounterexamples(
        doc,
        prepared.document,
        plan,
      );
      if (diagnostics.length) return invalid(diagnostics);
    }
    const checked =
      host?.checked || args.intent === 'preview' || turn
        ? {
            ...common,
            status: 'previewed' as const,
            ...(candidate && { rehearsals: candidate.rehearsals }),
            diff,
            impact,
            requiredApprovals: approvals,
            gaps: pending(prepared.document, refs, g).map((p) => ({
              code: 'assumption.pending',
              ref: p.ref,
              message: p.title,
            })),
          }
        : undefined;
    if (checked) {
      host?.checked?.(
        base,
        checked,
        g.contexts === 'all' ? plan : undefined,
        prepared.document,
      );
      if (args.intent === 'preview') {
        drafts.discard(draft.editId);
        return checked;
      }
    }
    if (prepared.status === 'unchanged' || !delta.changes.length) {
      drafts.discard(draft.editId);
      const result = {
        ...common,
        status: 'unchanged' as const,
        base,
        refs: plan.reads.flatMap((id) => {
          const entity = doc.entities.find((e) => e.id === id);
          return entity ? [refs.issue(entityKind(entity.category), id)] : [];
        }),
      };
      current.book.record({
        owner,
        fingerprint,
        before: snapshot.sourceDigest,
        result,
        pending: false,
        expires: now() + lifetime,
      });
      return result;
    }
    const summary = impact
      .map((i) => i.summary)
      .slice(0, 6)
      .join('；');
    const next = new References();
    const expires = now() + 30 * 60_000;
    const coverage = candidate?.verifiedCoverage;
    let replayFlows: string[] | undefined;
    if (coverage) {
      const targets = new Set(plan.affectedFlows);
      for (const id of coverage.storyIds) targets.delete(id);
      for (const id of coverage.journeyIds) targets.add(id);
      replayFlows = [...targets];
    }
    const planDigest = () =>
      digest([
        base,
        draft.editId,
        draft.editVersion,
        supplement ?? plan,
        prepared.document,
        delta,
        authority,
        replayFlows ?? null,
      ]);
    const reviewed = planDigest();
    const op: Publication = {
      operationId,
      owner,
      fingerprint,
      document: prepared.document,
      changes: delta.changes.map((c) => next.issue(c.kind, c.key)),
      storyChanges: delta.storyChanges,
      affected: plan.affectedFlows,
      ...(replayFlows && { replayFlows }),
      verify: () =>
        authorized(authority, signal) &&
        now() < expires &&
        drafts.current(draft) &&
        planDigest() === reviewed,
      adopt: (id) => {
        prepared.publish(id, summary);
        checkpointGrants.set(id, authority);
      },
    };
    if (approvals.length || facts.length) {
      const response: Approval = {
        ...common,
        status: 'needs_approval',
        proposalRef: { kind: 'proposal', id: randomUUID() },
        summary,
        impact,
      };
      proposal = {
        next,
        response,
        operation: op,
        session,
        expires,
        draft,
        digest: facts.length ? digest([reviewed, facts]) : reviewed,
        ...(facts.length && { facts }),
        changes: delta,
        source: snapshot.sourceDigest,
      };
      if (turn) turn.proposal = proposal;
      return response;
    }
    if (turn) {
      turn.candidate = {
        draft,
        operation: op,
        session,
        next,
        source: snapshot.sourceDigest,
      };
      return checked!;
    }
    try {
      return await publish(current, op, next);
    } finally {
      drafts.discard(draft.editId);
    }
  }
  function runExecute(
    args: Execute,
    g: ModelingGrant,
    signal?: AbortSignal,
  ): Promise<Result> {
    const id = args.operationId;
    const turn = writeTurn;
    const options = turn?.options;
    if (options?.reviewReadOnly)
      return Promise.resolve(denied(id, 'review.discussion_only'));
    const fingerprint = digest(
      options && Object.keys(options).length ? [args, options] : args,
    );
    const authority = digest(g);
    const running = inflight.get(id);
    if (running) {
      if (
        running.fingerprint === fingerprint &&
        authority === running.authority
      )
        return running.result;
      const conflict = denied(id, 'operation.reused');
      if (turn && args.intent === 'apply') turn.conflict ??= conflict;
      return Promise.resolve(conflict);
    }
    if (turn) turn.attempted = true;
    const result = workspace
      .run(async (current) => {
        if (!authorized(authority, signal)) return denied(id, 'grant.revoked');
        update(current, g);
        if (
          (options?.reviewRevision !== undefined &&
            options.reviewRevision !== current.base.revision) ||
          (options?.review && options.review.revision !== current.base.revision)
        )
          return stale(id, current.base);
        const prior = previous(current, id, authority, fingerprint);
        if (prior) {
          if (
            turn &&
            args.intent === 'apply' &&
            prior.status === 'denied' &&
            prior.reason === 'operation.reused'
          )
            turn.conflict ??= prior;
          return args.intent === 'preview' && prior.status === 'unknown'
            ? denied(id, 'operation.expired')
            : prior;
        }
        const result = await execute(
          current,
          args,
          g,
          authority,
          fingerprint,
          signal,
          turn,
        );
        if (result.status === 'invalid') {
          for (const diagnostic of result.diagnostics) {
            const guide = diagnosticGuide(diagnostic.code);
            if (guide) diagnostic.guide = guide;
          }
        }
        return remember(result, fingerprint, authority);
      })
      .catch((error) => {
        if (error instanceof ModelTransactionUnknownError)
          return args.intent === 'apply'
            ? unknown(id)
            : denied(id, 'workspace.uncertain');
        throw error;
      })
      .finally(() => inflight.delete(id));
    inflight.set(id, { fingerprint, authority, result });
    return result;
  }
  function beginTurn(options: ModelingPromptOptions = {}): ModelingWriteTurn {
    if (writeTurn) throw Error('modeling.turn_active');
    const turn: WriteTurn = { options: structuredClone(options) };
    writeTurn = turn;
    // Kept off the tool list: a provider cannot publish or approve its draft.
    return {
      replayTargets() {
        const candidate = turn.candidate;
        if (writeTurn !== turn || !candidate || grant()?.contexts !== 'all')
          return [];
        const { document, affected } = candidate.operation;
        return replayFlowsFor(document, new Set(affected))
          .slice(0, 4)
          .map(({ kind, id, title }) => ({
            ref: { ...refs.issue(kind, id), kind },
            title,
          }));
      },
      deferReplay(request) {
        const candidate = turn.candidate;
        if (
          writeTurn !== turn ||
          !candidate ||
          grant()?.contexts !== 'all' ||
          !sameModelingBase(request.base, candidate.draft.base)
        )
          return;
        const key = refs.resolve(request.ref);
        if (!key) return;
        const { kind } = request.ref;
        const ref = candidate.next.issue(kind, key);
        return (base) => ({ mode: 'replay', base, ref: { ...ref, kind } });
      },
      async finish(outcome, signal) {
        if (writeTurn !== turn) throw Error('modeling.turn_inactive');
        try {
          const incomplete =
            turn.options.review && outcome === 'completed' && !signal.aborted
              ? denied(randomUUID(), 'review.edit_required')
              : undefined;
          if (!turn.attempted) return incomplete;
          const receipt = await workspace.run(async (current) => {
            const abandoned = turn.conflict || signal.aborted;
            const proposed = turn.proposal;
            if (
              proposed &&
              proposal === proposed &&
              (abandoned || outcome !== 'needs_approval')
            ) {
              proposal = undefined;
              drafts.discard(proposed.draft.editId);
              retire(proposed.operation, 'proposal.abandoned');
            }
            const staged = turn.candidate;
            if (!staged) return turn.conflict ?? incomplete;
            const { operation: op, draft, source, session, next } = staged;
            if (abandoned || outcome !== 'completed') {
              retire(op, 'candidate.abandoned');
              return turn.conflict;
            }
            const result =
              !sameModelingBase(draft.base, current.base) ||
              source !== current.snapshot.sourceDigest ||
              session !== current.session
                ? stale(op.operationId, current.base)
                : await publish(
                    current,
                    {
                      ...op,
                      verify: () => !signal.aborted && op.verify(),
                    },
                    next,
                  );
            const g = grant();
            if (g) remember(result, op.fingerprint, digest(g));
            return result;
          });
          return receipt && visibleReceipt(receipt);
        } catch (error) {
          if (!(error instanceof ModelTransactionUnknownError)) throw error;
          const candidate = turn.candidate;
          if (candidate && outcome === 'completed')
            return unknown(candidate.operation.operationId);
          return turn.conflict;
        } finally {
          if (turn.candidate) {
            const { draft, operation } = turn.candidate;
            drafts.discard(draft.editId);
            // Only a committed or terminal outcome may outlive a staged preview.
            if (
              memory.get(operation.operationId)?.result.status === 'previewed'
            )
              memory.delete(operation.operationId);
          }
          if (turn.reviewDraft && proposal?.draft.editId !== turn.reviewDraft)
            drafts.clear();
          writeTurn = undefined;
        }
      },
    };
  }
  const readDraftContext: DraftContextReader = async (request, signal) => {
    signal?.throwIfAborted();
    const g = grant();
    if (!g || g.mode === 'R') return { status: 'denied' };
    const authority = digest(g);
    const result = await workspace
      .run(async (current) => {
        signal?.throwIfAborted();
        if (!authorized(authority, signal))
          return { status: 'denied' } as const;
        update(current, g);
        const {
          base,
          snapshot: { document },
        } = current;
        if (
          !sameModelingBase(base, request.base) ||
          request.model.kind !== 'model' ||
          refs.resolve(request.model) !== document.manifest.id
        )
          return { status: 'stale' } as const;
        return {
          status: 'ok',
          reuse: collectDraftReuse(document, g.contexts, refs, request.brief),
        } as const;
      })
      .catch((error) => {
        if (!(error instanceof ModelTransactionUnknownError)) throw error;
        return { status: 'denied' } as const;
      });
    signal?.throwIfAborted();
    return authorized(authority, signal) ? result : { status: 'denied' };
  };
  const port = {
    // Additional host capabilities, not part of the serialized MCP contract.
    beginTurn,
    readDraftContext,
    bindAuthority() {
      const value = liveGrant();
      const bound = value && digest(value);
      return () => {
        if (!bound) return false;
        const live = liveGrant();
        return !!live && digest(live) === bound;
      };
    },
    bindDraftAuthority() {
      const value = liveGrant();
      if (!value) return () => false;
      const { evidenceVersion: _, grants, ...scope } = value;
      const boundScope = digest(scope);
      const boundGrants = new Set<string>();
      for (const grant of grants ?? []) boundGrants.add(digest(grant));
      return () => {
        const live = liveGrant();
        if (!live) return false;
        const { evidenceVersion: _, grants, ...scope } = live;
        // New trusted evidence can unblock this draft. A narrower grant must
        // not let a later turn resend source collected under the old scope.
        if (digest(scope) !== boundScope) return false;
        if (!boundGrants.size) return true;
        if (!grants || grants.length < boundGrants.size) return false;
        const remaining = new Set(boundGrants);
        for (const grant of grants) {
          if (remaining.delete(digest(grant)) && !remaining.size) return true;
        }
        return false;
      };
    },
    isAuthorized: () => !!liveGrant(),
    listTools() {
      const g = grant();
      return g ? modelingProtocol.listTools(g.mode) : [];
    },
    async call(name: string, args: unknown, signal?: AbortSignal) {
      const g = grant();
      if (!g) throw Error('grant.invalid');
      const parsed = modelingProtocol.parseRequest(g.mode, name, args);
      if (!parsed.ok) {
        if ('denied' in parsed) return parsed.denied;
        throw new ModelingMcpRequestError(
          parsed.error.code === 'unknown_tool'
            ? 'unknown_tool'
            : 'invalid_arguments',
          parsed.error.issues,
        );
      }
      const { request } = parsed;
      const authority = digest(g);
      let reading:
        | { document: OpenState['snapshot']['document']; refs: References }
        | undefined;
      const result =
        request.name === 'execute'
          ? await runExecute(request.arguments, g, signal)
          : await workspace
              .run(async (current) => {
                signal?.throwIfAborted();
                const live = grant();
                if (!live || digest(live) !== authority)
                  return { status: 'denied', reason: 'grant.revoked' };
                update(current, g);
                const {
                  base,
                  snapshot: { document: doc, sourcePaths },
                } = current;
                if (host?.read && g.contexts === 'all')
                  reading = { document: doc, refs };
                if (request.name === 'get_state') {
                  const entity = (id?: string) => {
                    const e = doc.entities.find((e) => e.id === id);
                    return e &&
                      (g.contexts === 'all' ||
                        g.contexts.includes(
                          e.category === 'context' ? e.id : e.contextRef,
                        ))
                      ? refs.issue(entityKind(e.category), e.id)
                      : null;
                  };
                  return {
                    status: 'ok',
                    base,
                    data: {
                      model: refs.issue('model', doc.manifest.id),
                      mode: g.mode,
                      selection: entity(g.selection),
                      target: entity(g.target),
                      goal: g.goal ?? null,
                      pending: pending(doc, refs, g),
                      guideVersion: MODELING_GUIDE_VERSION,
                    },
                  };
                }
                if (request.name === 'read_guide') {
                  return readGuide(request.arguments, base);
                }
                if (request.name === 'inspect') {
                  const query = request.arguments;
                  if (query.view === 'operation') {
                    const id = query.ref.id;
                    if (!z.uuid().safeParse(id).success)
                      return { status: 'denied', reason: 'operation.invalid' };
                    return measureStage(host?.observe, 'inspect', id, () => ({
                      status: 'ok',
                      base,
                      data: {
                        view: 'operation',
                        receipt: visibleReceipt(
                          previous(current, id, authority) ?? unknown(id),
                          g.contexts,
                        ),
                      },
                    }));
                  }
                  return measureAsyncStage(
                    host?.observe,
                    'inspect',
                    undefined,
                    () => inspect(root, doc, base, g, refs, query, sourcePaths),
                  );
                }
                if (request.name === 'review') {
                  const query = request.arguments;
                  if (query.view === 'pending') {
                    const items = pending(doc, refs, g);
                    if (g.contexts === 'all') {
                      for (const dispute of doc.disputes ?? []) {
                        if (
                          dispute.status === 'pending_review' &&
                          items.length < 20
                        )
                          items.push({
                            ref: refs.issue('dispute', dispute.id),
                            title: dispute.title,
                          });
                      }
                    }
                    if (proposal)
                      items.unshift({
                        ref: proposal.response.proposalRef,
                        title: proposal.response.summary,
                      });
                    return {
                      status: 'ok',
                      base,
                      data: { view: 'pending', items },
                    };
                  }
                  if (
                    query.ref.kind === 'proposal' &&
                    query.view === 'impact' &&
                    proposal?.response.proposalRef.id === query.ref.id
                  ) {
                    return {
                      status: 'ok',
                      base,
                      data: { view: 'impact', items: proposal.response.impact },
                    };
                  }
                  if (g.contexts === 'all' && query.view === 'impact') {
                    const id = refs.resolve(query.ref);
                    const assumption =
                      query.ref.kind === 'assumption' &&
                      doc.assumptions?.find((item) => item.id === id);
                    const dispute =
                      query.ref.kind === 'dispute' &&
                      doc.disputes?.find((item) => item.id === id);
                    if (assumption || dispute) {
                      const stories = new Set(
                        assumption
                          ? assumption.targetRefs.map(
                              (target) => target.storyId,
                            )
                          : dispute
                            ? [
                                dispute.fieldTarget?.targetStepRef.storyId,
                                ...dispute.evidenceChain.map(
                                  ({ stepRef }) => stepRef.storyId,
                                ),
                              ]
                            : [],
                      );
                      return {
                        status: 'ok',
                        base,
                        data: {
                          view: 'impact',
                          items: doc.stories
                            .filter((story) => stories.has(story.id))
                            .map((story) => ({
                              ref: refs.issue('story', story.id),
                              summary: story.title,
                            })),
                        },
                      };
                    }
                  }
                  const recorded = decisions.get(query.ref.id);
                  if (
                    query.ref.kind === 'proposal' &&
                    query.view === 'decision' &&
                    recorded?.authority === authority
                  ) {
                    return {
                      status: 'ok',
                      base,
                      data: {
                        view: 'decision',
                        ref: query.ref,
                        decision: recorded.approved ? 'approved' : 'rejected',
                      },
                    };
                  }
                  return {
                    status: 'stale',
                    base,
                    reason: 'review.unavailable',
                  };
                }
                if (request.name === 'rehearse') {
                  if (!sameModelingBase(base, request.arguments.base))
                    return {
                      status: 'stale',
                      base,
                      reason: 'baseline.changed',
                    };
                  if (g.contexts !== 'all')
                    return { status: 'denied', reason: 'scope.denied' };
                  const args = request.arguments;
                  return measureStage(
                    host?.observe,
                    'rehearse',
                    undefined,
                    () =>
                      rehearse(
                        doc,
                        args,
                        refs,
                        () => refs.storyIndex(doc, base),
                        host?.authorizeEntitlement,
                      ),
                  );
                }
                throw new ModelingMcpRequestError('unknown_tool');
              })
              .catch((error) => {
                if (!(error instanceof ModelTransactionUnknownError))
                  throw error;
                return { status: 'denied', reason: 'workspace.unknown' };
              });
      if (request.name !== 'execute') {
        const live = grant();
        if (!live || digest(live) !== authority)
          return { status: 'denied', reason: 'grant.revoked' };
      }
      // A local prompt may stage an apply; this is not an MCP apply receipt.
      if (
        writeTurn &&
        request.name === 'execute' &&
        request.arguments.intent === 'apply' &&
        result.status === 'previewed'
      ) {
        const validated = modelingProtocol.serializeResponse(
          {
            ...request,
            arguments: { ...request.arguments, intent: 'preview' },
          },
          result,
        );
        if (!validated.ok) throw Error(validated.error.code);
        return validated.result;
      }
      const wire = modelingProtocol.serializeResponse(
        request,
        result.status === 'committed' && 'storyChanges' in result
          ? visibleReceipt(result)
          : result,
      );
      if (!wire.ok)
        throw Error(wire.error.code + ': ' + JSON.stringify(wire.error.issues));
      if (reading && wire.result.status === 'ok')
        host?.read?.(request, wire.result, reading.document, reading.refs);
      return wire.result;
    },
  } satisfies ModelingPort & {
    beginTurn: typeof beginTurn;
    bindAuthority(): () => boolean;
    bindDraftAuthority(): () => boolean;
    readDraftContext: typeof readDraftContext;
  };
  async function decide(
    decision: Decision,
    signal?: AbortSignal,
  ): Promise<Result> {
    if (writeTurn) throw Error('modeling.turn_active');
    const key = digest([
      decision.proposalRef,
      decision.digest,
      decision.approver,
      decision.approved,
    ]);
    if (lastDecision?.key === key && authorized(lastDecision.authority, signal))
      return structuredClone(visibleReceipt(lastDecision.receipt));
    const candidate = proposal;
    if (
      !candidate ||
      candidate.response.proposalRef.id !== decision.proposalRef.id ||
      decision.proposalRef.kind !== 'proposal'
    )
      throw Error('proposal.unavailable');
    const { operation: op, draft } = candidate;
    const id = op.operationId;
    const g = grant();
    if (
      !g?.approver ||
      decision.approver !== g.approver ||
      decision.digest !== candidate.digest
    )
      return denied(id, 'proposal.invalid');
    const authority = digest(g);
    const approved = decision.approved;
    const receipt = await workspace
      .run(async (current) => {
        const saved = savedReceipt(current, id, op.fingerprint);
        if (saved) return saved;
        const fresh =
          sameModelingBase(draft.base, current.base) &&
          candidate.source === current.snapshot.sourceDigest &&
          candidate.session === current.session;
        const valid = () =>
          proposal === candidate &&
          op.verify() &&
          authorized(authority, signal);
        try {
          if (!fresh)
            return remember(stale(id, current.base), op.fingerprint, authority);
          if (!valid())
            return remember(
              denied(id, 'proposal.expired'),
              op.fingerprint,
              authority,
            );
          if (!approved) {
            const rejected = denied(id, 'proposal.rejected');
            current.book.record({
              owner,
              fingerprint: op.fingerprint,
              before: current.snapshot.sourceDigest,
              expires: now() + lifetime,
              pending: false,
              result: rejected,
            });
            return remember(rejected, op.fingerprint, authority);
          }
          if (candidate.facts) {
            // Rotate the reference even for a repeated click or a lost reply:
            // the fact-confirmation ticket can never authorize the edit.
            const response: Approval = {
              ...candidate.response,
              proposalRef: { kind: 'proposal', id: randomUUID() },
            };
            proposal = {
              ...candidate,
              facts: undefined,
              response,
              digest: digest([candidate.digest, response.proposalRef]),
            };
            return remember(response, op.fingerprint, authority);
          }
          return remember(
            await publish(current, { ...op, verify: valid }, candidate.next),
            op.fingerprint,
            authority,
          );
        } finally {
          if (proposal === candidate) {
            proposal = undefined;
            drafts.discard(draft.editId);
          }
        }
      })
      .catch((error) => {
        if (error instanceof ModelTransactionUnknownError) return unknown(id);
        throw error;
      });
    if (!closed && receipt.status !== 'unknown') {
      lastDecision = { key, receipt, authority };
      if (
        receipt.status === 'committed' ||
        (receipt.status === 'denied' && receipt.reason === 'proposal.rejected')
      ) {
        if (decisions.size >= 128)
          decisions.delete(decisions.keys().next().value!);
        decisions.set(decision.proposalRef.id, { authority, approved });
      }
    }
    return structuredClone(visibleReceipt(receipt));
  }
  async function undo(
    checkpoint: ModelingRef,
    base: ModelingBase,
    signal?: AbortSignal,
  ): Promise<Result> {
    const id = randomUUID();
    const g = grant();
    if (!g || g.mode === 'R' || checkpoint.kind !== 'checkpoint')
      return denied(id, 'undo.denied');
    const authority = digest(g);
    const receipt = await workspace.run(async (current) => {
      const session = current.session;
      const cp = session
        .getCheckpoints()
        .find((c) => c.turnId === checkpoint.id);
      if (
        !sameModelingBase(base, current.base) ||
        !cp ||
        cp.afterDocument !== session.getDocument() ||
        !session.canUndo()
      )
        return stale(id, current.base);
      if (checkpointGrants.get(cp.turnId) !== authority)
        return denied(id, 'undo.denied');
      const next = new References();
      const delta = differences(cp.afterDocument, cp.beforeDocument, [], next);
      const fingerprint = digest([checkpoint, base]);
      const result = await publish(
        current,
        {
          operationId: id,
          owner,
          fingerprint,
          document: cp.beforeDocument,
          changes: delta.changes.map((c) => next.issue(c.kind, c.key)),
          storyChanges: delta.storyChanges,
          affected: [],
          verify: () => authorized(authority, signal),
          adopt: () => {
            session.undo();
          },
        },
        next,
      );
      return remember(result, fingerprint, authority);
    });
    return visibleReceipt(receipt);
  }
  function proposalView() {
    const p = proposal;
    return p && p.operation.verify()
      ? structuredClone({
          proposalRef: p.response.proposalRef,
          operationId: p.operation.operationId,
          digest: p.digest,
          expires: p.expires,
          base: p.draft.base,
          diff: p.changes.diff,
          impact: p.response.impact,
          ...(p.facts && { facts: p.facts }),
        })
      : undefined;
  }
  async function locateMany(
    requested: readonly ModelingRef[],
    base: ModelingBase,
  ) {
    const g = grant();
    if (!g) return;
    return workspace.run(async (current) => {
      const live = grant();
      if (
        !live ||
        digest(live) !== digest(g) ||
        !sameModelingBase(base, current.base)
      )
        return;
      update(current, live);
      const doc = current.snapshot.document;
      const located = new Map<string, ModelingSourceLocation | undefined>();
      function resolve(ref: ModelingRef): ModelingSourceLocation | undefined {
        const key = refs.resolve(ref);
        if (!key) return;
        if (
          ['source', 'step', 'example'].includes(ref.kind) &&
          live?.contexts === 'all'
        ) {
          const source = refs.sourceStories(doc, base).occurrence(key);
          if (source) {
            const { path, item } = source;
            if (
              path.flow.type === 'business_story' &&
              path.flow.assembly?.status === 'NEEDS_REBIND'
            )
              return;
            return {
              kind: 'step',
              flowId: path.flow.id,
              stepRef: item.ref,
              title: item.step.activity,
            };
          }
          const occurrence = findOccurrence(
            refs.storyIndex(doc, base).flows,
            key,
          );
          if (occurrence) {
            const { flow, fact } = occurrence;
            if (
              flow.journey &&
              doc.businessStories?.find((s) => s.id === flow.flowId)?.assembly
                ?.status === 'NEEDS_REBIND'
            )
              return;
            if ('stepId' in fact)
              return {
                kind: 'step',
                flowId: flow.flowId,
                stepRef: fact.ref,
                title: fact.entityLabel,
              };
            return {
              kind: 'fixture',
              flowId: flow.flowId,
              stepRef: fact.ref,
              entityId: fact.entityId,
              title: fact.entityLabel,
            };
          }
        }
        const entity = doc.entities.find((e) => e.id === key);
        if (entity && ref.kind === entityKind(entity.category))
          return { kind: 'entity', entityId: key, title: entity.label };
        if (live?.contexts !== 'all') return;
        if (ref.kind === 'journey' || ref.kind === 'story') {
          const flow = refs.sourceStories(doc, base).root(key)?.source;
          if (
            flow &&
            (ref.kind === 'journey') ===
              (flow.type === 'business_story' && !!flow.assembly)
          )
            return { kind: 'flow', flowId: key, title: flow.title };
        }
        if (ref.kind === 'rule') {
          const rule = doc.rules.find((r) => r.id === key);
          if (rule) return { kind: 'rule', ruleId: key, title: rule.label };
        }
        return undefined;
      }
      return requested.map((ref) => {
        const key = `${ref.kind}:${ref.id}`;
        if (!located.has(key)) located.set(key, resolve(ref));
        return located.get(key);
      });
    });
  }
  return {
    port,
    decide,
    undo,
    close,
    proposal: proposalView,
    repairTarget(base: ModelingBase) {
      const g = grant();
      return g && g.mode !== 'R' ? drafts.repairTarget(base) : undefined;
    },
    /** Host-only user input; never modifies publication authority. */
    supplementDraft(base: ModelingBase, turnId: string, text: string) {
      const g = grant();
      if (g && g.mode !== 'R')
        drafts.supplement(base, g.evidenceVersion ?? 'initial', turnId, text);
    },
    async readProposal() {
      const g = grant();
      if (!g || !proposal) return;
      return workspace.run(async (current) => {
        update(current, g);
        return proposalView();
      });
    },
    locateMany,
    async locate(ref: ModelingRef, base: ModelingBase) {
      return (await locateMany([ref], base))?.[0];
    },
    async focus({ flowId, stepRef }: { flowId: string; stepRef?: string }) {
      const g = grant();
      if (!g || g.contexts !== 'all') return;
      return workspace.run(async (current) => {
        const live = grant();
        if (!live || digest(live) !== digest(g)) return;
        update(current, live);
        const doc = current.snapshot.document;
        const sources = refs.sourceStories(doc, current.base);
        const plan = sources.root(flowId);
        if (!plan) return;
        const path = sources.path(flowId);
        if (path) {
          const item =
            stepRef === undefined ? undefined : path.steps.get(stepRef);
          if (stepRef !== undefined && !item) return;
          const journey =
            path.flow.type === 'business_story' && path.flow.assembly;
          return {
            base: current.base,
            ref: item
              ? refs.issue('step', item.key)
              : refs.issue(journey ? 'journey' : 'story', flowId),
            title: path.flow.title,
          };
        }
        const flow = refs
          .storyIndex(doc, current.base)
          .flows.find((f) => f.flowId === flowId && f.source === 'authored');
        if (!flow) return;
        let step = flow.steps.find((s) => s.ref === stepRef);
        if (!step && flow.journey && stepRef?.startsWith('root#')) {
          const business = plan.source;
          if (business.type !== 'business_story') return;
          const root = business.assembly?.rootStoryRef;
          if (
            !business.scenes.some(
              (scene) =>
                scene.kind === 'fulfillment' &&
                scene.id === 'root' &&
                scene.storyRef === root,
            )
          )
            return;
          const slot = stepRef.slice(5);
          const binding = business.assembly?.roleBindings?.find(
            ({ slotStepRef }) =>
              slotStepRef === slot || slotStepRef === `${root}#${slot}`,
          );
          step = flow.steps.find((s) =>
            binding
              ? s.storyId === binding.providerStoryId &&
                s.stepId === binding.returnStepId &&
                s.callStack?.length === 1 &&
                s.callStack[0]?.parentStoryId === root &&
                s.callStack[0]?.slotStepId === slot
              : s.origin === 'local' && s.storyId === root && s.stepId === slot,
          );
        }
        if (stepRef !== undefined && !step) return;
        return {
          base: current.base,
          ref: step
            ? refs.issue('step', occurrenceKey(flow, step.ref))
            : refs.issue(flow.journey ? 'journey' : 'story', flow.flowId),
          title: flow.flowTitle,
        };
      });
    },
    abandon(editId: string) {
      drafts.discard(editId);
      if (proposal?.draft.editId === editId) {
        const id = proposal.operation.operationId;
        const cached = memory.get(id);
        if (cached) cached.result = denied(id, 'proposal.abandoned');
        proposal = undefined;
      }
    },
  };
}
