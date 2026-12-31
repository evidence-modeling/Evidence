import {
  compareText,
  evidenceTimeRolesOf,
  isContractContext,
  isEvidenceEntity,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  timeAttributeOf,
  type EntityAST,
  type RelationshipAST,
} from '@evidence/schema';
import { isAllowedPlaysRoleEndpoints } from '../validation/validateRelationship.js';
import { buildKeyDataLedger } from '../keyData/keyDataLedger.js';
import { quantitativeKeyDataKind } from '../keyData/quantitativeKeyData.js';
import type { DomainGraph } from './graph.js';
import { storyExecutionIndex } from '../story/storySources.js';
import {
  requestExceptions,
  type RequestException,
} from './requestExceptions.js';
import {
  negativeCoverageGaps,
  type NegativeCoverageGap,
} from './negativeCoverage.js';

export const HEALTH_DIMENSIONS = {
  fulfillment: '履约与异常处置',
  boundary: '领域与标的物',
  variation: '协作与变化点',
  responsibility: '权责与时标',
} as const;

type Dimension = keyof typeof HEALTH_DIMENSIONS;
type Severity = 'priority' | 'review' | 'notice';
const WEIGHT: Record<Severity, number> = { priority: 3, review: 2, notice: 1 };

type Rule = readonly [Dimension, Severity, string, string];
const RULES = {
  missing_story_step: [
    'fulfillment',
    'notice',
    '凭证尚未出现在故事中',
    '哪一步业务活动会产生这份凭证？',
  ],
  dead_end_request: [
    'fulfillment',
    'priority',
    '履约请求未记录异常处置',
    '请核对违约条件成立时的处置约定，也可以确认没有额外履约义务。',
  ],
  unhedged_breach_chain: [
    'fulfillment',
    'review',
    '补偿失败的处置未记录',
    '这项补偿也未按约完成时，双方约定如何处置？',
  ],
  missing_breach_rule: [
    'fulfillment',
    'notice',
    '已记录处置，违约触发条件尚无判定规则',
    '请核对哪项事实会触发这条分支，约定明确后再补充判定规则。',
  ],
  missing_fulfillment_confirmation: [
    'fulfillment',
    'review',
    '履约请求尚未关联完成凭证',
    '如何确认这项请求已履行？请核对已有凭证和出具方，不要把辅助凭证直接当作确认。',
  ],
  counterparty_obligation: [
    'fulfillment',
    'notice',
    '可核对合同另一方的后续义务',
    '仅在合同另有约定时补充另一方的履约请求。约定不清时，请先登记待确认口径。',
  ],
  foreign_evidence_provider: [
    'variation',
    'review',
    '外部凭证的提供方尚未明确',
    '请核对这份凭证由谁出具，区分固定业务依据和可替换的第三方能力。',
  ],
  unsigned_channel_offer: [
    'boundary',
    'notice',
    '报价可以止于本轮，不要求签约',
    '若本次业务还包含成交，请核对实际采纳的报价和合同；未成交无需补签约。',
  ],
  unpaired_fulfillment_stub: [
    'fulfillment',
    'review',
    '履约确认未关联请求',
    '这张确认证明了哪项既有主张已经满足？',
  ],
  orphan_subject_matter: [
    'boundary',
    'notice',
    '领域对象未被业务凭证引用',
    '确认它是独立的领域对象，还是某张凭证的标的物；无需为独立对象补连线。',
  ],
  missing_subject_matter: [
    'boundary',
    'notice',
    '履约对未显式关联标的物',
    '这项履约的交付对象是什么？是否需要与已有领域对象关联？',
  ],
  missing_channel_subject: [
    'boundary',
    'notice',
    '渠道入口未关联标的物',
    '引用这条渠道选取的领域标的物；若只协商服务，请明确声明。',
  ],
  direct_foreign_confirmation: [
    'variation',
    'review',
    '跨合同确认存在直接引用',
    '这是固定的事实追溯，还是可能由多个提供方满足的能力？只有后者才评估角色化。',
  ],
  unbound_role_socket: [
    'variation',
    'review',
    '正在使用的凭证角色未绑定提供方',
    '哪张已知的外部凭证可满足这项业务能力？',
  ],
  vacant_responsibility: [
    'responsibility',
    'priority',
    '履约凭证责任角色未明确',
    '这份凭证代表谁的主张或交付？',
  ],
  unbound_party_role: [
    'responsibility',
    'review',
    '参与方角色尚未绑定扮演者',
    '该角色由哪个已知参与方扮演？若角色由业务实例动态决定，不必虚构固定主体。',
  ],
  untraced_key_amount: [
    'responsibility',
    'notice',
    '关键金额或费率尚未注明来源',
    '请核对金额或费率按哪份前序凭证或哪项派生规则确定，或者是否由本凭证首次记录。',
  ],
  temporal_semantic_mismatch: [
    'responsibility',
    'notice',
    '履约时标需要澄清',
    '请核对履约请求的开始和截止时间，以及履约确认的发生时间。',
  ],
} as const satisfies Record<string, Rule>;

export interface ModelHealthIssue {
  readonly id: string;
  readonly code: keyof typeof RULES | NegativeCoverageGap['code'];
  readonly dimension: Dimension;
  readonly severity: Severity;
  readonly title: string;
  readonly message: string;
  readonly question: string;
  readonly targetNodeId: string;
  readonly relatedNodeIds: readonly string[];
  readonly exception?: RequestException;
  /** Open a clarification on the evidence or the request's declared flow step. */
  readonly inquiry?: { nodeId: string; kind: 'trace' | 'story' };
}

export interface HealthDimensionSummary {
  readonly score: number | null;
  readonly checks: number;
  readonly issueCount: number;
}

export interface ModelHealthReport {
  readonly overallScore: number | null;
  readonly dimensions: Readonly<Record<Dimension, HealthDimensionSummary>>;
  readonly issues: readonly ModelHealthIssue[];
}

const isPrimary = (edge: RelationshipAST): boolean =>
  edge.kind === 'references' && (edge.flowKind ?? 'primary') === 'primary';

/** Advisory only: the absence of a modeled fact is not a business violation. */
export const inspectModelHealth = (graph: DomainGraph): ModelHealthReport => {
  const budget = () => ({ total: 0, missed: 0, checks: 0, issueCount: 0 });
  const dimensions = {
    fulfillment: budget(),
    boundary: budget(),
    variation: budget(),
    responsibility: budget(),
  };
  const issues: ModelHealthIssue[] = [];
  const check = (
    code: keyof typeof RULES,
    entity: EntityAST,
    missing: boolean,
    options: {
      ref?: string;
      related?: readonly string[];
      inquiry?: ModelHealthIssue['inquiry'];
      exception?: RequestException;
      question?: string;
      advisory?: boolean;
    } = {},
  ) => {
    const [dimension, severity, title, question] = RULES[code];
    const stats = dimensions[dimension];
    const weight = options.advisory ? 0 : WEIGHT[severity];
    if (!options.advisory) stats.checks++;
    stats.total += weight;
    if (!missing) return;
    stats.issueCount++;
    stats.missed += weight;
    issues.push({
      id: `${code}:${options.ref ?? entity.id}`,
      code,
      dimension,
      severity,
      title,
      message: options.exception
        ? `${title}：${options.question}`
        : `「${entity.label}」：${title}。`,
      question: options.question ?? question,
      ...(options.exception && { exception: options.exception }),
      targetNodeId: entity.id,
      relatedNodeIds: options.related ?? [],
      ...(options.inquiry && { inquiry: options.inquiry }),
    });
  };
  const evidenceInContract = (entity: EntityAST | undefined) =>
    isEvidenceEntity(entity) &&
    entity.contextRef !== undefined &&
    isContractContext(graph.getEntity(entity.contextRef));
  const unresolved = new Set(
    buildKeyDataLedger(graph.document).decisionOwed.map(
      ({ entityRef, attribute }) => `${entityRef}#${attribute}`,
    ),
  );
  const subjects = new Set<string>();
  const evidenceWithSubject = new Set<string>();
  for (const entity of graph.entities()) {
    if (!isEvidenceEntity(entity)) continue;
    for (const subject of graph.subjectMattersOf(entity.id)) {
      subjects.add(subject.id);
      evidenceWithSubject.add(entity.id);
    }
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
        evidence.kind === 'proposal' &&
        !responses.length &&
        !signingContracts.length
      )
        check('unsigned_channel_offer', evidence, true, {
          advisory: true,
          related: predecessors.map(({ id }) => id),
          inquiry: { nodeId: evidence.id, kind: 'trace' },
        });
      if (
        predecessors.length ||
        (context.rootRefs && !context.rootRefs.includes(evidence.id))
      )
        continue;
      check(
        'missing_channel_subject',
        evidence,
        evidence.subjectMatter !== 'service' &&
          !evidenceWithSubject.has(evidence.id),
      );
    }
  }
  for (const edge of graph.relationships()) {
    if (!isPrimary(edge)) continue;
    const host = graph.getEntity(edge.sourceRef);
    const target = graph.getEntity(edge.targetRef);
    if (
      (isFulfillmentRequest(host) || isFulfillmentConfirmation(host)) &&
      host.contextRef &&
      isEvidenceEntity(target) &&
      target.kind === 'other_evidence' &&
      target.contextRef &&
      host.contextRef !== target.contextRef &&
      !(
        target.responsibleRoleRef && graph.getEntity(target.responsibleRoleRef)
      ) &&
      !graph.playedEvidenceRolesOf(target.id).length
    )
      check('foreign_evidence_provider', host, true, {
        ref: edge.id,
        related: [target.id],
        advisory: true,
        question: `「${target.label}」由谁出具？这是固定业务依据，还是可替换的第三方能力？`,
        inquiry: { nodeId: host.id, kind: 'trace' },
      });
    if (
      isFulfillmentConfirmation(host) &&
      isFulfillmentConfirmation(target) &&
      evidenceInContract(host) &&
      evidenceInContract(target)
    ) {
      check(
        'direct_foreign_confirmation',
        host,
        host.contextRef !== target.contextRef,
        {
          ref: edge.id,
          related: [target.id],
          inquiry: { nodeId: host.id, kind: 'trace' },
        },
      );
    }
  }

  const covered = new Set(
    storyExecutionIndex(graph.document).issueStories.flatMap((story) =>
      story.steps.map((step) => step.workObjectRef),
    ),
  );
  const linkedConfirmations = new Set<string>();
  const pairs = graph.fulfillmentPairs();
  const requestsByContext = Map.groupBy(
    pairs,
    ({ request }) => request.contextRef,
  );
  for (const pair of pairs) {
    const {
      request,
      confirmations,
      confirmationRoles,
      proofs,
      contract,
      obligorRoleRef,
    } = pair;
    const trace = { inquiry: { nodeId: request.id, kind: 'trace' } } as const;
    for (const { code, ref, missing, exception, question } of requestExceptions(
      graph,
      pair,
    ))
      check(code, request, missing, {
        ref,
        exception,
        question,
        inquiry: { nodeId: request.id, kind: 'story' },
      });
    if (!confirmations.length && !confirmationRoles.length)
      check('missing_fulfillment_confirmation', request, true, {
        ...trace,
        advisory: true,
        related: proofs.map(({ id }) => id),
      });
    if (
      contract &&
      obligorRoleRef &&
      !requestsByContext
        .get(request.contextRef)
        ?.some(
          ({ request: peer }) => peer.responsibleRoleRef === obligorRoleRef,
        )
    ) {
      const recorded = confirmations
        .filter(({ id }) => covered.has(id))
        .sort((a, b) => compareText(a.id, b.id))[0];
      if (recorded)
        check('counterparty_obligation', recorded, true, {
          ref: request.id,
          advisory: true,
          related: [request.id, contract.id, obligorRoleRef],
          inquiry: { nodeId: recorded.id, kind: 'trace' },
        });
    }
    for (const confirmation of confirmations)
      linkedConfirmations.add(confirmation.id);
    if (
      (confirmations.length > 0 || confirmationRoles.length > 0) &&
      evidenceInContract(request)
    )
      check(
        'missing_subject_matter',
        request,
        ![request, ...confirmations, ...proofs].some(({ id }) =>
          evidenceWithSubject.has(id),
        ),
        trace,
      );
  }

  for (const entity of graph.entities()) {
    if (
      isEvidenceEntity(entity) &&
      evidenceInContract(entity) &&
      graph.evidenceStageOf(entity) === 'fulfillment'
    ) {
      const amounts = (entity.attributes ?? []).filter((attribute) => {
        const kind = quantitativeKeyDataKind(attribute);
        return kind === 'amount' || kind === 'rate';
      });
      if (amounts.length) {
        check(
          'untraced_key_amount',
          entity,
          amounts.some(({ name }) => unresolved.has(`${entity.id}#${name}`)),
          {
            inquiry: { nodeId: entity.id, kind: 'trace' },
          },
        );
      }
    }
    if (
      isEvidenceEntity(entity) &&
      (entity.kind === 'fulfillment_request' ||
        entity.kind === 'fulfillment_confirmation')
    ) {
      const trace = { inquiry: { nodeId: entity.id, kind: 'trace' } } as const;
      check('missing_story_step', entity, !covered.has(entity.id), trace);
      if (entity.kind === 'fulfillment_confirmation')
        check(
          'unpaired_fulfillment_stub',
          entity,
          !linkedConfirmations.has(entity.id),
          trace,
        );
      check(
        'vacant_responsibility',
        entity,
        entity.responsibleRoleRef === undefined,
        trace,
      );
      const roles = evidenceTimeRolesOf(entity);
      check(
        'temporal_semantic_mismatch',
        entity,
        roles.some((role) => !timeAttributeOf(entity, role)) ||
          (entity.attributes ?? []).some(
            ({ timeRole }) =>
              timeRole !== undefined && !roles.includes(timeRole),
          ),
        trace,
      );
    } else if (entity.category === 'participant' && entity.kind === 'thing') {
      check('orphan_subject_matter', entity, !subjects.has(entity.id));
    } else if (entity.category === 'role') {
      const incoming = graph.incoming(entity.id);
      if (entity.kind === 'party') {
        const contract = graph.rootContractOf(entity.contextRef);
        if (!contract?.roleRefs?.includes(entity.id)) continue;
        check(
          'unbound_party_role',
          entity,
          !incoming.some((edge) => {
            const player = graph.getEntity(edge.sourceRef);
            return (
              edge.kind === 'plays_role' &&
              player?.category === 'participant' &&
              player.kind === 'party'
            );
          }),
          { inquiry: { nodeId: contract.id, kind: 'trace' } },
        );
      } else if (entity.kind === 'evidence') {
        const consumer = incoming
          .filter(isPrimary)
          .map((edge) => graph.getEntity(edge.sourceRef))
          .find(
            (host) =>
              isEvidenceEntity(host) && host.contextRef === entity.contextRef,
          );
        if (!consumer) continue;
        check(
          'unbound_role_socket',
          entity,
          !incoming.some((edge) => {
            const provider = graph.getEntity(edge.sourceRef);
            return (
              edge.kind === 'plays_role' &&
              provider !== undefined &&
              isAllowedPlaysRoleEndpoints(provider, entity)
            );
          }),
          {
            related: [consumer.id],
            inquiry: { nodeId: consumer.id, kind: 'trace' },
          },
        );
      }
    }
  }

  // Coverage notices guide authoring without changing the health score.
  const coverage = negativeCoverageGaps(graph);
  dimensions.fulfillment.issueCount += coverage.length;
  for (const {
    id,
    code,
    title,
    message,
    suggestion,
    targetNodeId,
  } of coverage) {
    issues.push({
      id,
      code,
      dimension: 'fulfillment',
      severity: 'notice',
      title,
      message,
      question: suggestion,
      targetNodeId,
      relatedNodeIds: [],
      inquiry: { nodeId: targetNodeId, kind: 'trace' },
    });
  }

  const score = (total: number, missed: number) =>
    total === 0 ? null : Math.round((100 * (total - missed)) / total);
  const summarize = ({
    total,
    missed,
    checks,
    issueCount,
  }: ReturnType<typeof budget>) => ({
    score: score(total, missed),
    checks,
    issueCount,
  });
  const stats = Object.values(dimensions);
  return {
    overallScore: score(
      stats.reduce((sum, d) => sum + d.total, 0),
      stats.reduce((sum, d) => sum + d.missed, 0),
    ),
    dimensions: {
      fulfillment: summarize(dimensions.fulfillment),
      boundary: summarize(dimensions.boundary),
      variation: summarize(dimensions.variation),
      responsibility: summarize(dimensions.responsibility),
    },
    issues: issues.sort(
      (a, b) =>
        WEIGHT[b.severity] - WEIGHT[a.severity] ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    ),
  };
};
