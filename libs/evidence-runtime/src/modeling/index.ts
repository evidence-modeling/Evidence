import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { compileSource } from '@evidence/compiler';
import {
  ModelingMcpRequestError,
  type ModelingPort,
} from '@evidence/mcp/modeling';
import type { PlanScope } from '@evidence/model-core/change-plan';
import { ModelTransactionUnknownError } from '@evidence/model-io';
import { digestCanonicalJson as digest } from '@evidence/schema';
import {
  negotiateModelingProtocol,
  sameModelingBase,
  type ModelingBase,
  type ModelingMode,
  type ModelingRequest,
  type ModelingExecuteResponse as Result,
  type ModelingRef,
} from '@evidence/protocol/modeling';
import { Drafts, type Draft } from './drafts.js';
import { inspect, entityKind, pending, References } from './inspect.js';
import { differences, type Targets } from './changes.js';
import { rehearse } from './rehearse.js';
import { denied, unknown, lifetime } from './receipts.js';
import { Workspace, type OpenState, type Publication } from './workspace.js';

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
  budget?: { inputTokens: number; outputTokens: number; generations: number };
}
type Execute = Extract<ModelingRequest, { name: 'execute' }>['arguments'];
type Approval = Extract<Result, { status: 'needs_approval' }>;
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
const tools = new Set(['get_state', 'inspect', 'execute', 'rehearse']);

/** Bind exactly one host task. Never hand the approval/undo capability to MCP. */
export async function openModelingWorkspace(
  root: string,
  version: unknown,
  authorize: () => ModelingGrant | undefined,
  now: () => number = Date.now,
) {
  const negotiated = negotiateModelingProtocol(version);
  if (!negotiated.ok) throw Error(negotiated.error.code);
  const { protocol } = negotiated;
  const initial = structuredClone(authorize());
  if (
    !initial ||
    !initial.subject ||
    !initial.client ||
    !initial.task ||
    initial.expires <= now()
  )
    throw Error('grant.invalid');
  const workspace = new Workspace(root, now);
  const owner = digest(initial.subject);
  const binding = digest([initial.subject, initial.client, initial.task]);
  const drafts = new Drafts(now);
  let closed = false;
  let proposal: Proposal | undefined;
  let lastDecision:
    | { key: string; receipt: Result; authority: string }
    | undefined;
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
  function grant() {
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
    return structuredClone(value);
  }
  function close() {
    closed = true;
    proposal = undefined;
    lastDecision = undefined;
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
  function previous(
    current: OpenState,
    id: string,
    authority: string,
    fingerprint?: string,
  ) {
    const saved = current.book.lookup(id, owner, fingerprint);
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
    const result = await workspace.publish(current, op);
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
  ): Promise<Result> {
    const { base, session, snapshot } = current;
    const { operationId } = args;
    if (!authorized(authority, signal))
      return denied(operationId, 'grant.revoked');
    if (!sameModelingBase(base, args.base)) return stale(operationId, base);
    if (current.book.uncertain)
      return args.intent === 'apply'
        ? unknown(operationId)
        : denied(operationId, 'workspace.uncertain');
    if (proposal && args.intent === 'preview')
      return denied(operationId, 'proposal.pending');
    const start = drafts.begin(args, g.evidenceVersion ?? 'initial');
    if (!start.ok) return start.response;
    if (proposal) {
      const old = proposal.operation.operationId;
      const cached = memory.get(old);
      if (cached) cached.result = denied(old, 'proposal.replaced');
      proposal = undefined;
    }
    const { draft } = start;
    const common = { operationId, committed: false as const };
    const edit = {
      ...common,
      editId: draft.editId,
      editVersion: draft.editVersion,
    };
    const doc = session.getDocument();
    const local = session.version();
    const scope = {
      ...g,
      handles: refs.handles(local, doc.manifest.id, g.subject),
    };
    const compiled = compileSource(draft.program, {
      model: doc,
      base: local,
      scope,
    });
    if (compiled.status === 'needs_facts') {
      drafts.failure(draft, compiled.questions, compiled.status);
      return {
        ...edit,
        status: 'needs_facts',
        questions: compiled.questions.map((q) => q.message),
        sources: [],
        candidates: compiled.questions.flatMap((q) => q.candidates ?? []),
      };
    }
    if (compiled.status === 'invalid') {
      drafts.failure(draft, compiled.diagnostics, compiled.status);
      return { ...edit, status: 'invalid', diagnostics: compiled.diagnostics };
    }
    const { plan } = compiled;
    const prepared = session.preparePlan(plan, scope);
    if (prepared.status === 'invalid') {
      drafts.failure(draft, prepared.diagnostics, prepared.status);
      return { ...edit, status: 'invalid', diagnostics: prepared.diagnostics };
    }
    if (prepared.status === 'stale') return stale(operationId, base);
    const delta = differences(
      doc,
      prepared.document,
      plan.affectedFlows,
      refs,
      g.mode === 'A' ? (g.targets ?? []) : undefined,
    );
    if (
      !delta.allowed ||
      (g.contexts !== 'all' &&
        (plan.affectedFlows.length ||
          delta.changes.some((c) =>
            ['story', 'journey', 'dispute'].includes(c.kind),
          )))
    ) {
      drafts.discard(draft.editId);
      return denied(operationId, 'scope.denied');
    }
    const { diff, impact, requiredApprovals } = delta;
    const approvals = g.approveEach ? impact : requiredApprovals;
    if (args.intent === 'preview') {
      drafts.discard(draft.editId);
      return {
        ...common,
        status: 'previewed',
        diff,
        impact,
        requiredApprovals: approvals,
        gaps: pending(prepared.document, refs, g).map((p) => ({
          code: 'assumption.pending',
          ref: p.ref,
          message: p.title,
        })),
      };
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
    const planDigest = () =>
      digest([
        base,
        draft.editId,
        draft.editVersion,
        plan,
        prepared.document,
        delta,
        authority,
      ]);
    const reviewed = planDigest();
    const op: Publication = {
      operationId,
      owner,
      fingerprint,
      document: prepared.document,
      changes: delta.changes.map((c) => next.issue(c.kind, c.key)),
      affected: plan.affectedFlows,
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
    if (approvals.length) {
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
        digest: reviewed,
        changes: delta,
        source: snapshot.sourceDigest,
      };
      return response;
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
    const fingerprint = digest(args),
      authority = digest(g);
    const running = inflight.get(id);
    if (running)
      return running.fingerprint === fingerprint &&
        authority === running.authority
        ? running.result
        : Promise.resolve(denied(id, 'operation.reused'));
    const result = workspace
      .run(async (current) => {
        if (!authorized(authority, signal)) return denied(id, 'grant.revoked');
        update(current, g);
        const prior = previous(current, id, authority, fingerprint);
        if (prior)
          return args.intent === 'preview' && prior.status === 'unknown'
            ? denied(id, 'operation.expired')
            : prior;
        return remember(
          await execute(current, args, g, authority, fingerprint, signal),
          fingerprint,
          authority,
        );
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
  const port: ModelingPort = {
    listTools() {
      const g = grant();
      return g
        ? protocol.listTools(g.mode).filter((t) => tools.has(t.name))
        : [];
    },
    async call(name, args, signal) {
      const g = grant();
      if (!g) throw Error('grant.invalid');
      if (!tools.has(name)) throw new ModelingMcpRequestError('unknown_tool');
      const parsed = protocol.parseRequest(g.mode, name, args);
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
                      guideVersion: 'EML-1',
                      budget: {
                        ...(g.budget ?? {
                          inputTokens: 0,
                          outputTokens: 0,
                          generations: 0,
                        }),
                        automaticRepairs: drafts.remaining(),
                      },
                    },
                  };
                }
                if (request.name === 'inspect') {
                  const query = request.arguments;
                  if (query.view === 'operation') {
                    const id = query.ref.id;
                    if (!z.uuid().safeParse(id).success)
                      return { status: 'denied', reason: 'operation.invalid' };
                    return {
                      status: 'ok',
                      base,
                      data: {
                        view: 'operation',
                        receipt:
                          previous(current, id, authority) ?? unknown(id),
                      },
                    };
                  }
                  return inspect(root, doc, base, g, refs, query, sourcePaths);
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
                  return rehearse(doc, request.arguments, refs);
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
      const wire = protocol.serializeResponse(request, result);
      if (!wire.ok)
        throw Error(wire.error.code + ': ' + JSON.stringify(wire.error.issues));
      return wire.result;
    },
  };
  async function decide(
    decision: Decision,
    signal?: AbortSignal,
  ): Promise<Result> {
    const key = digest([
      decision.proposalRef,
      decision.digest,
      decision.approver,
      decision.approved,
    ]);
    if (lastDecision?.key === key && authorized(lastDecision.authority, signal))
      return structuredClone(lastDecision.receipt);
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
        const saved = current.book.lookup(id, owner, op.fingerprint);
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
          if (!valid() || !approved) {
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
    if (!closed && receipt.status !== 'unknown')
      lastDecision = { key, receipt, authority };
    return structuredClone(receipt);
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
    return workspace.run(async (current) => {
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
      return publish(
        current,
        {
          operationId: id,
          owner,
          fingerprint: digest([checkpoint, base]),
          document: cp.beforeDocument,
          changes: delta.changes.map((c) => next.issue(c.kind, c.key)),
          affected: [],
          verify: () => authorized(authority, signal),
          adopt: () => {
            session.undo();
          },
        },
        next,
      );
    });
  }
  return {
    port,
    decide,
    undo,
    close,
    proposal() {
      const p = proposal;
      return p && p.operation.verify()
        ? structuredClone({
            proposalRef: p.response.proposalRef,
            digest: p.digest,
            expires: p.expires,
            base: p.draft.base,
            diff: p.changes.diff,
            impact: p.response.impact,
          })
        : undefined;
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
