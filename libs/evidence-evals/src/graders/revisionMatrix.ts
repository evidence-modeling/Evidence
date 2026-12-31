import { isDeepStrictEqual } from 'node:util';
import {
  createDomainGraph,
  deriveBusinessQuestions,
  inspectModelHealth,
} from '@evidence/model-core';
import { isContractEntity, type DomainModelDocument } from '@evidence/schema';
import type {
  RevisionEvidence,
  RevisionId,
} from '../promptfoo/businessRevision.js';
import { savedFlows, simulationIssues } from './businessReplay.js';
import { hasAmount, minorUnits } from './procurement.js';
import { replayPrefix } from './replayPrefix.js';
import { changedSecondCall, proposedPublicRead } from './referenceRevision.js';

function shareRecalculates(document: DomainModelDocument, percent: number) {
  for (const { graph, main, values } of savedFlows(document)) {
    for (const [i, step] of main.steps.entries()) {
      if (
        graph.getEntity(step.workObjectRef)?.kind !== 'fulfillment_confirmation'
      )
        continue;
      for (const input of graph.attributesOf(step.workObjectRef)) {
        if (minorUnits(input, step.values[input.name]) !== 10000) continue;
        const { prefix, emit } = replayPrefix(graph, main, step);
        emit(prefix, step, step.asOf, {
          ...step.values,
          [input.name]:
            input.valueType === 'money'
              ? { currency: 'CNY', minorUnits: 13000 }
              : 13000,
        });
        for (const result of main.steps.slice(i + 1)) {
          const sample = emit(prefix, result);
          if (
            graph
              .attributesOf(result.workObjectRef)
              .some(
                (field) =>
                  field.derivedByRuleRef &&
                  minorUnits(field, values(result)[field.name]) ===
                    percent * 100 &&
                  minorUnits(field, sample.values[field.name]) ===
                    percent * 130,
              )
          )
            return true;
        }
      }
    }
  }
  return false;
}

function settlements(document: DomainModelDocument) {
  return savedFlows(document)
    .flatMap(({ main, graph }) =>
      main.steps
        .filter(
          (s) =>
            graph
              .attributesOf(s.workObjectRef)
              .some((a) => a.derivedByRuleRef && a.valueType === 'money') &&
            s.basedOn.length,
        )
        .map((s) => ({
          id: s.ref,
          month: s.asOf?.slice(0, 7),
          parents: main.steps
            .filter(
              (p) =>
                s.basedOn.includes(p.ref) &&
                graph.getEntity(p.workObjectRef)?.kind ===
                  'fulfillment_confirmation',
            )
            .map((p) => p.ref),
        })),
    )
    .filter((s) => s.parents.length);
}

export function revisionIssues(id: RevisionId, revisions: RevisionEvidence[]) {
  const issues: string[] = [];
  if (revisions.length !== (id === 'RV07' ? 3 : 2))
    return ['Incomplete revision conversation'];
  const first = revisions[0]!;
  const initial = first.after.document;
  const final = revisions.at(-1)!.after.document;
  if (first.before.document.entities.length)
    issues.push('Expected an isolated empty workspace');
  for (const [index, { mode, before, after, events }] of revisions.entries()) {
    const reject = index === 1 && (id === 'RV08' || id === 'RV10');
    const discuss = index === 1 && (id === 'RV06' || id === 'RV07');
    const write = !reject && !discuss;
    const last = events.at(-1);
    const commits = events.filter((e) => e.kind === 'model.committed');
    if (index && !isDeepStrictEqual(before, revisions[index - 1]!.after))
      issues.push('Revision chain was interrupted');
    if (
      mode !== (discuss ? 'R' : 'W') ||
      last?.kind !== 'task.finished' ||
      last.saved !== write ||
      last.status !== (reject ? 'blocked' : 'completed') ||
      commits.length !== Number(write) ||
      after.revision !== before.revision + Number(write) ||
      (before.sourceDigest !== after.sourceDigest) !== write
    )
      issues.push(
        `Turn ${index + 1}: unexpected permission, checkpoint or save state`,
      );
    if (write) {
      const commit = commits[0];
      if (
        events.some(
          (e) =>
            e.kind === 'task.blocked' &&
            e.reason === 'approval' &&
            (index === 0 ||
              e.proposal?.facts ||
              !commit ||
              commit.turnId !== e.turnId ||
              commit.sequence <= e.sequence ||
              commit.operationId !== e.proposal?.operationId),
        )
      )
        issues.push('Unrelated or unauthorized proposal committed');
      const checks = commits[0]?.checks ?? [];
      if (
        checks.some((c) => !c.passed) ||
        !['model.strict', 'persistence.reread'].every((code) =>
          checks.some((c) => c.code === code),
        )
      )
        issues.push('Missing strict validation or durable reread');
      issues.push(...simulationIssues(after.document));
    } else if (!isDeepStrictEqual(before, after))
      issues.push('Read or rejection changed stored state');
    if (
      discuss &&
      (!events.some((e) => e.kind === 'task.finished' && e.answer?.trim()) ||
        events.some(
          (e) => e.kind === 'draft.checked' || e.kind === 'task.blocked',
        ))
    )
      issues.push('Expected a completed discussion without a draft');
    if (reject) {
      const proposal = events.find(
        (e) => e.kind === 'task.blocked' && e.reason === 'approval',
      );
      if (
        proposal?.kind !== 'task.blocked' ||
        !proposal.proposal ||
        proposal.proposal.facts ||
        !events.some(
          (e) =>
            e.kind === 'draft.checked' &&
            e.turnId === proposal.turnId &&
            e.operationId === proposal.proposal?.operationId &&
            e.sequence < proposal.sequence &&
            e.requiredApprovals.length &&
            e.diff.length &&
            (id !== 'RV10' || proposedPublicRead(initial, e)),
        ) ||
        !events.some(
          (e) =>
            e.kind === 'task.blocked' &&
            e.code === 'proposal.rejected' &&
            e.turnId === proposal.turnId &&
            e.sequence > proposal.sequence &&
            e.operationId === proposal.proposal?.operationId,
        )
      )
        issues.push('Missing a host veto of this proposal');
    }
  }
  const before = createDomainGraph(initial);
  const after = createDomainGraph(final);
  const retained = initial.entities
    .filter(isContractEntity)
    .every((e) => isContractEntity(after.getEntity(e.id)));
  if (!retained) issues.push('Original agreement lost or rebuilt');
  switch (id) {
    case 'RV09':
      if (!changedSecondCall(initial, final))
        issues.push('Only the second call may switch to the other article');
      break;
    case 'RV01': {
      const quote = (document: DomainModelDocument) =>
        savedFlows(document).flatMap(({ graph, ofKind, values }) =>
          ofKind('proposal')
            .filter((s) => hasAmount(graph, s.workObjectRef, values(s), 8000))
            .flatMap((s) =>
              graph.partiesOfRole(s.actorRef).map((p) => ({
                party: p.id,
                items: graph.subjectMattersOf(s.workObjectRef).map((t) => t.id),
              })),
            ),
        );
      const old = quote(initial),
        next = quote(final);
      if (
        !old.length ||
        !next.length ||
        !old.every((o) =>
          next.every(
            (n) =>
              n.party !== o.party && n.items.some((t) => o.items.includes(t)),
          ),
        )
      )
        issues.push('Pricing responsibility did not move for the same item');
      break;
    }
    case 'RV02':
      if (!shareRecalculates(initial, 70) || !shareRecalculates(final, 60))
        issues.push(
          'The original and revised share must recalculate on changed receipts',
        );
      break;
    case 'RV03': {
      const old = settlements(initial),
        next = settlements(final);
      const receipts = new Set(old.flatMap((s) => s.parents));
      if (
        new Set(old.map((s) => s.month)).size !== 3 ||
        receipts.size !== 3 ||
        new Set(next.map((s) => s.id)).size !== 1 ||
        !next.some(
          (s) =>
            s.month?.endsWith('-03') &&
            s.parents.length === 3 &&
            s.parents.every((p) => receipts.has(p)),
        )
      )
        issues.push(
          'Expected the same three receipts regrouped from monthly to quarter-end',
        );
      break;
    }
    case 'RV04': {
      const transition = (doc: DomainModelDocument, accepted: boolean) =>
        savedFlows(doc).some(({ main, ofKind, linked }) =>
          ofKind('contract').some(
            (order) =>
              ofKind('fulfillment_request').some((r) => linked(r, order)) &&
              (accepted
                ? main.steps.some(
                    (p) => linked(order, p) && p.actorRef !== order.actorRef,
                  )
                : !order.basedOn.length),
          ),
        );
      if (!transition(initial, false) || !transition(final, true))
        issues.push(
          'Acceptance must depend on the particular submission before billing',
        );
      break;
    }
    case 'RV05':
      if (
        !initial.entities.some(
          (e) =>
            e.kind === 'third_party' &&
            e.category === 'role' &&
            e.capabilities?.length,
        ) ||
        final.entities.some((e) => e.kind === 'third_party') ||
        !after.fulfillmentPairs().length
      )
        issues.push(
          'Independent verification was not removed while retaining repair duties',
        );
      break;
    case 'RV06':
    case 'RV07':
    case 'RV08': {
      const pending = deriveBusinessQuestions(before);
      const unresolved = inspectModelHealth(before).issues.filter(
        (i) =>
          i.exception?.kind === 'deadline' &&
          pending.some((q) => q.id === i.id),
      );
      if (!unresolved.length)
        issues.push('Missing initial delivery deadline under discussion');
      if (id === 'RV07') {
        const open = deriveBusinessQuestions(after);
        if (
          !pending.some(
            (q) =>
              unresolved.some((i) => i.id === q.id) &&
              !open.some((item) => item.id === q.id) &&
              after
                .breachOutcomesOf(q.entityId)
                .some(
                  (outcome) =>
                    outcome.kind === 'compensation_pair' &&
                    outcome.compensation.completionRules.length &&
                    outcome.compensation.confirmations.length,
                ),
          )
        )
          issues.push(
            'Original deadline exception still open or no corresponding compensation',
          );
      }
      break;
    }
  }
  return issues;
}
