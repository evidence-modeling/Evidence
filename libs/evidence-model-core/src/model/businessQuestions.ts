import {
  canonicalStepRef,
  compareText,
  digestCanonicalJson,
  isEvidenceEntity,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  ownerContextOf,
  type EntityAST,
} from '@evidence/schema';
import type { DomainGraph } from './graph.js';
import { inspectModelHealth, type ModelHealthIssue } from './modelHealth.js';

const healthQuestionPriority = {
  unpaired_fulfillment_stub: 0,
  unhedged_breach_chain: 2,
  dead_end_request: 3,
  missing_breach_rule: 4,
  direct_foreign_confirmation: 5,
  unbound_role_socket: 5,
  missing_channel_subject: 7,
  vacant_responsibility: 8,
  unbound_party_role: 8,
  untraced_key_amount: 9,
} as const satisfies Partial<Record<ModelHealthIssue['code'], number>>;

type BusinessQuestionCode =
  | keyof typeof healthQuestionPriority
  | 'missing_fulfillment_confirmation'
  | 'counterparty_obligation'
  | 'foreign_evidence_provider'
  | 'unsigned_channel_offer';

export interface BusinessQuestionStep {
  readonly storyId: string;
  readonly storyTitle: string;
  readonly entityId: string;
  readonly stepId: string;
  readonly stepRef: string;
  readonly sequence: number;
}

export interface BusinessQuestion {
  readonly id: string;
  readonly code: BusinessQuestionCode;
  readonly title: string;
  readonly question: string;
  readonly entityId: string;
  readonly entityLabel: string;
  readonly relatedEntityIds: readonly string[];
  readonly contextRef?: string;
  readonly contextLabel?: string;
  readonly steps: readonly BusinessQuestionStep[];
  readonly fingerprint: string;
}

interface Candidate {
  readonly id: string;
  readonly code: BusinessQuestionCode;
  readonly priority: number;
  readonly title: string;
  readonly question: string;
  readonly entity: EntityAST;
  readonly related?: readonly string[];
}

/** Discover discussion topics from current evidence and its modeled relationships. */
export function deriveBusinessQuestions(
  graph: DomainGraph,
): BusinessQuestion[] {
  const candidates: Candidate[] = [];
  const stepsByEntity = new Map<
    string,
    { location: BusinessQuestionStep; fact: unknown }[]
  >();
  for (const story of graph.document.stories) {
    for (const step of story.steps) {
      if (!step.workObjectRef) continue;
      const entry = {
        location: {
          storyId: story.id,
          storyTitle: story.title,
          entityId: step.workObjectRef,
          stepId: step.id,
          stepRef: canonicalStepRef(story.id, step.id),
          sequence: step.sequence,
        },
        fact: step,
      };
      const indexed = stepsByEntity.get(step.workObjectRef);
      if (indexed) indexed.push(entry);
      else stepsByEntity.set(step.workObjectRef, [entry]);
    }
  }

  const terminalRequests = new Set<string>();
  const pairs = graph.fulfillmentPairs();
  for (const { request } of pairs) {
    if (
      graph.automaticExpirationsOf(request.id).length ||
      graph
        .incoming(request.id)
        .some(
          (edge) =>
            edge.kind === 'references' &&
            edge.flowKind === 'escalation' &&
            isEvidenceEntity(graph.getEntity(edge.sourceRef)),
        )
    )
      terminalRequests.add(request.id);
  }

  const health = inspectModelHealth(graph);
  for (const issue of health.issues) {
    if (!Object.hasOwn(healthQuestionPriority, issue.code)) continue;
    const code = issue.code as keyof typeof healthQuestionPriority;
    if (
      terminalRequests.has(issue.targetNodeId) &&
      (code === 'dead_end_request' ||
        code === 'unhedged_breach_chain' ||
        code === 'missing_breach_rule')
    )
      continue;
    const entity = graph.getEntity(issue.inquiry?.nodeId ?? issue.targetNodeId);
    const subject = graph.getEntity(issue.targetNodeId);
    if (!entity || !subject) continue;
    candidates.push({
      id: issue.id,
      code,
      priority: healthQuestionPriority[code],
      title: issue.title,
      question: `关于「${subject.label}」，${
        code === 'direct_foreign_confirmation'
          ? '这张外部凭证由独立第三方或渠道提供，还是已有业务中的固定事实依据？'
          : issue.question
      }`,
      entity,
      related: [subject.id, ...issue.relatedNodeIds],
    });
  }

  const requestsByContext = Map.groupBy(
    pairs,
    ({ request }) => request.contextRef,
  );
  for (const {
    request,
    contract,
    obligorRoleRef,
    confirmations,
    confirmationRoles,
    proofs,
  } of pairs) {
    if (
      !confirmations.length &&
      !confirmationRoles.length &&
      !terminalRequests.has(request.id)
    ) {
      candidates.push({
        id: `missing_fulfillment_confirmation:${request.id}`,
        code: 'missing_fulfillment_confirmation',
        priority: 0,
        title: '履约完成依据',
        question: `如何确认「${request.label}」已履行？谁能出示完成的依据？`,
        entity: request,
        related: proofs.map(({ id }) => id),
      });
    }

    if (!contract || !obligorRoleRef) continue;
    let recorded;
    for (const confirmation of confirmations) {
      if (
        stepsByEntity.has(confirmation.id) &&
        (!recorded || compareText(confirmation.id, recorded.id) < 0)
      )
        recorded = confirmation;
    }
    const peers = requestsByContext.get(request.contextRef) ?? [];
    if (
      recorded &&
      !peers.some(
        ({ request: peer }) => peer.responsibleRoleRef === obligorRoleRef,
      )
    ) {
      candidates.push({
        id: `counterparty_obligation:${request.id}`,
        code: 'counterparty_obligation',
        priority: 1,
        title: '合同另一方的履约',
        question: `「${recorded.label}」之后，合同另一方还约定了哪些交付或后续义务？`,
        entity: recorded,
        related: [request.id, contract.id, obligorRoleRef],
      });
    }
  }

  for (const edge of graph.relationships()) {
    if (
      edge.kind !== 'references' ||
      (edge.flowKind ?? 'primary') !== 'primary'
    )
      continue;
    const host = graph.getEntity(edge.sourceRef);
    const proof = graph.getEntity(edge.targetRef);
    if (
      (!isFulfillmentRequest(host) && !isFulfillmentConfirmation(host)) ||
      !host.contextRef ||
      !isEvidenceEntity(proof) ||
      proof.kind !== 'other_evidence' ||
      !proof.contextRef ||
      host.contextRef === proof.contextRef ||
      (proof.responsibleRoleRef && graph.getEntity(proof.responsibleRoleRef)) ||
      graph.playedEvidenceRolesOf(proof.id).length
    )
      continue;
    candidates.push({
      id: `foreign_evidence_provider:${edge.id}`,
      code: 'foreign_evidence_provider',
      priority: 5,
      title: '外部凭证的提供方',
      question: `「${proof.label}」由谁提供？它来自独立第三方或渠道，还是「${host.label}」的固定业务依据？`,
      entity: host,
      related: [proof.id],
    });
  }

  for (const context of graph.entities()) {
    if (context.category !== 'context' || context.kind !== 'pre_contract')
      continue;
    for (const {
      evidence,
      predecessors,
      responses,
      signingContracts,
    } of graph.negotiationRounds(context.id)) {
      if (
        evidence.kind !== 'proposal' ||
        responses.length ||
        signingContracts.length
      )
        continue;
      candidates.push({
        id: `unsigned_channel_offer:${evidence.id}`,
        code: 'unsigned_channel_offer',
        priority: 6,
        title: '报价与签约渠道',
        question: `「${evidence.label}」这一轮报价后来通过哪个渠道签约，采用了哪份合同条款？如果没有成交，这轮协商如何结束？`,
        entity: evidence,
        related: predecessors.map(({ id }) => id),
      });
    }
  }

  return candidates
    .sort((a, b) => a.priority - b.priority || compareText(a.id, b.id))
    .map(({ id, code, title, question, entity, related }) => {
      const relatedEntityIds = [...new Set(related)]
        .filter((ref) => ref !== entity.id && graph.getEntity(ref))
        .sort(compareText);
      const refs = [entity.id, ...relatedEntityIds];
      const contextRef = ownerContextOf(entity);
      const contextLabel = contextRef
        ? graph.getEntity(contextRef)?.label
        : undefined;
      const steps = refs.flatMap((ref) => stepsByEntity.get(ref) ?? []);
      const edges = new Map(
        refs
          .flatMap((ref) => [...graph.outgoing(ref), ...graph.incoming(ref)])
          .map((edge) => [edge.id, edge]),
      );
      const rules = new Map(
        refs
          .flatMap((ref) => graph.rulesAffecting(ref))
          .map((rule) => [rule.id, rule]),
      );
      const fingerprint = digestCanonicalJson({
        id,
        entities: refs.map((ref) => graph.getEntity(ref)),
        context: contextRef && graph.getEntity(contextRef),
        edges: [...edges.values()].sort((a, b) => compareText(a.id, b.id)),
        rules: [...rules.values()].sort((a, b) => compareText(a.id, b.id)),
        steps: steps
          .toSorted((a, b) =>
            compareText(a.location.stepRef, b.location.stepRef),
          )
          .map(({ location, fact }) => [location.stepRef, fact]),
      });
      return {
        id,
        code,
        title,
        question,
        entityId: entity.id,
        entityLabel: entity.label,
        relatedEntityIds,
        contextRef,
        contextLabel,
        steps: steps.map(({ location }) => location),
        fingerprint,
      };
    });
}
