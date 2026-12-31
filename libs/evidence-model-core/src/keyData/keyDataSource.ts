import {
  isContractEntity,
  type AttributeAST,
  type EntityAST,
} from '@evidence/schema';
import { isDomainParticipant } from '../queries/domainParticipant.js';

const labels = {
  derived: '派生规则（Derived）',
  'capability-output': '能力操作输出',
  'contract-term': '合同参数（Contract Term）',
  'domain-source': '领域对象（Domain Source）',
  'negotiation-source': '协商来源（Negotiation Source）',
  'preceding-evidence': '前序凭证（Preceding Evidence）',
  'result-fact': '结果事实（Result Fact）',
  'request-input': '请求形成事实（Request Input）',
  'needs-decision': '待决（Decision Owed）',
  other: '未归类（Other）',
} satisfies Record<string, string>;

export type KeyDataSourceKind = keyof typeof labels;
export const KEY_DATA_SOURCE_LABELS = { ...labels };

export const isKeyDataDecisionOwed = (kind: KeyDataSourceKind): boolean =>
  kind === 'needs-decision';

export const classifyKeyDataSource = (
  entity: Pick<EntityAST, 'category' | 'kind'>,
  attribute: Pick<
    AttributeAST,
    'name' | 'derivedByRuleRef' | 'source' | 'timeRole'
  > & { valueType?: AttributeAST['valueType'] },
  entities?: Pick<ReadonlyMap<string, EntityAST>, 'get'>,
): KeyDataSourceKind => {
  if (attribute.derivedByRuleRef !== undefined) {
    return 'derived';
  }
  const source = attribute.source;
  if (source?.kind === 'capability-output') return 'capability-output';
  if (
    entity.category === 'evidence' &&
    (entity.kind === 'rfp' || entity.kind === 'proposal') &&
    (!source || source.kind === 'fact')
  )
    return 'negotiation-source';
  if (
    source?.kind === 'fact' ||
    (source === undefined &&
      entity.category === 'evidence' &&
      (attribute.timeRole !== undefined ||
        (attribute.name === 'id' && attribute.valueType === 'id')))
  ) {
    if (entity.category === 'evidence' && entity.kind === 'contract')
      return 'contract-term';
    return entity.kind === 'fulfillment_request'
      ? 'request-input'
      : 'result-fact';
  }
  if (source?.kind === 'reference') {
    const provider = entities?.get(source.entityRef);
    if (isContractEntity(provider)) return 'contract-term';
    if (entities && isDomainParticipant(provider, entities))
      return 'domain-source';
    return 'preceding-evidence';
  }

  if (entity.category === 'evidence' && entity.kind === 'contract') {
    return 'contract-term';
  }

  if (entity.category === 'participant') {
    return 'domain-source';
  }

  if (
    entity.category === 'evidence' &&
    (entity.kind === 'fulfillment_confirmation' ||
      entity.kind === 'other_evidence')
  ) {
    return attribute.timeRole === 'occurrence'
      ? 'result-fact'
      : 'needs-decision';
  }

  if (entity.category === 'evidence' && entity.kind === 'fulfillment_request') {
    return attribute.timeRole === 'start' ? 'request-input' : 'needs-decision';
  }

  return 'other';
};
