import {
  canonicalStepRef,
  compareText,
  digestCanonicalJson,
  isEvidenceEntity,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  ownerContextOf,
  timeAttributeOf,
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

interface BusinessQuestionAnswer {
  readonly id: string;
  readonly label: string;
  readonly recommended?: boolean;
}

const remedies = [
  { id: 'compensate', label: '按约启动补偿' },
  { id: 'negotiate', label: '由双方另行协商处置' },
] as const;

const questionAnswers: Record<
  BusinessQuestionCode,
  readonly BusinessQuestionAnswer[]
> = {
  missing_fulfillment_confirmation: [
    { id: 'counterparty-confirmation', label: '由另一方确认完成' },
    { id: 'provider-confirmation', label: '由履行方提交完成凭证' },
    { id: 'independent-proof', label: '由独立凭证证明完成' },
  ],
  counterparty_obligation: [
    { id: 'deliver', label: '另一方还应按约交付' },
    { id: 'other-obligation', label: '另一方还有其他约定义务' },
    { id: 'no-obligation', label: '合同没有约定后续义务' },
  ],
  dead_end_request: [
    { id: 'continue', label: '仍需继续履行原约定' },
    ...remedies,
  ],
  unhedged_breach_chain: [
    { id: 'continue', label: '继续要求履行原补偿' },
    { id: 'escalate', label: '进入约定的争议处理' },
    { id: 'negotiate', label: '由双方另行协商处置' },
  ],
  missing_breach_rule: [
    { id: 'unfulfilled', label: '未履行约定义务时触发' },
    { id: 'rejected', label: '履行结果未达到约定标准时触发' },
    { id: 'business-review', label: '由约定的业务方核实后触发' },
  ],
  unpaired_fulfillment_stub: [
    { id: 'existing-request', label: '确认一项已有的履约请求' },
    { id: 'unmodeled-request', label: '对应的履约请求还未记录' },
    { id: 'supporting-proof', label: '这是辅助凭证，只用于核对事实' },
  ],
  foreign_evidence_provider: [
    { id: 'external', label: '由独立第三方或渠道提供' },
    { id: 'fixed', label: '这是这项业务的固定事实依据' },
  ],
  direct_foreign_confirmation: [
    { id: 'fixed', label: '这是固定的事实依据' },
    { id: 'replaceable', label: '可以由符合条件的其他方提供' },
  ],
  unbound_role_socket: [
    { id: 'existing', label: '复用已有的外部凭证' },
    { id: 'external', label: '由外部提供方按约出具' },
  ],
  missing_channel_subject: [
    { id: 'existing', label: '渠道办理的是已有的业务标的' },
    { id: 'new', label: '渠道办理的是尚未记录的业务标的' },
    { id: 'service', label: '渠道只协商服务' },
  ],
  vacant_responsibility: [
    { id: 'requester', label: '由提出请求的一方负责' },
    { id: 'fulfiller', label: '由履行义务的一方负责' },
    { id: 'third-party', label: '由约定的第三方负责' },
  ],
  unbound_party_role: [
    { id: 'existing', label: '由已知的参与方担任' },
    { id: 'per-case', label: '每笔业务按实际参与方决定' },
  ],
  untraced_key_amount: [
    { id: 'agreement', label: '金额按合同条款计算' },
    { id: 'evidence', label: '金额以实际业务凭证为准' },
    { id: 'negotiated', label: '金额由双方另行核定' },
  ],
  unsigned_channel_offer: [
    { id: 'signed', label: '双方已按这轮报价签约' },
    { id: 'negotiating', label: '双方仍在协商条款' },
    { id: 'closed', label: '这轮协商已结束，双方未签约' },
  ],
};

const deadlineAnswers: readonly BusinessQuestionAnswer[] = [
  { id: 'continue-after-deadline', label: '到期后仍需继续履约' },
  { id: 'expire', label: '到期自动结束' },
  ...remedies,
];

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
  readonly answers: readonly BusinessQuestionAnswer[];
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
  readonly answers?: readonly BusinessQuestionAnswer[];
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
    const hasDeadline =
      code === 'dead_end_request' &&
      isFulfillmentRequest(subject) &&
      !!timeAttributeOf(subject, 'deadline');
    candidates.push({
      id: issue.id,
      code,
      priority: healthQuestionPriority[code],
      title: issue.title,
      question: hasDeadline
        ? `「${subject.label}」超过约定期限仍未履行时，双方如何处理？`
        : `关于「${subject.label}」，${
            code === 'direct_foreign_confirmation'
              ? '这张外部凭证由独立第三方或渠道提供，还是已有业务中的固定事实依据？'
              : issue.question
          }`,
      entity,
      related: [subject.id, ...issue.relatedNodeIds],
      answers: hasDeadline ? deadlineAnswers : undefined,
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
        priority: timeAttributeOf(request, 'deadline') ? 4 : 0,
        title: '履约完成依据',
        question: `如何确认「${request.label}」已履行？谁能出示完成的依据？`,
        entity: request,
        related: proofs.map(({ id }) => id),
        answers:
          proofs.length === 1
            ? [
                {
                  id: 'existing-proof',
                  label: `先用「${proofs[0]!.label}」核对是否完成`,
                  recommended: true,
                },
                ...questionAnswers.missing_fulfillment_confirmation,
              ]
            : undefined,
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
    .map(({ id, code, title, question, entity, related, answers }) => {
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
        answers: answers ?? questionAnswers[code],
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
