import type { Position } from '@evidence/language';
import type { ReferenceOutcome } from '@evidence/model-core/change-plan';
import {
  TerminalRemedyKind,
  type ContextEntityAST,
  type EvidenceEntityAST,
  type ParticipantAccess,
} from '@evidence/schema';
import {
  createProduct,
  createContract,
  createChannel,
  createSupportingEvidence,
  declareFields as planFields,
  createFulfillment,
  setDeadline,
  type FieldDefinition,
  type PlanBuilder,
} from '@evidence/model-core/planning';
import { origin, reject } from './diagnostics.js';
import {
  entityAt,
  fieldName,
  list,
  factId,
  record,
  text,
  type Options,
  type Value,
} from './values.js';

export function fields(
  pos: Position,
  options: Options,
  reserved: readonly string[] = [],
) {
  const definitions: FieldDefinition[] = [];
  for (const [key, value] of options) {
    if (reserved.includes(key)) continue;
    const metadata =
      typeof value === 'object' && value.tag === 'record'
        ? record(pos, value, ['type', 'label', 'meaning'])
        : undefined;
    const declared = metadata ? metadata.get('type') : value;
    if (
      typeof declared !== 'object' ||
      (declared.tag !== 'type' && declared.tag !== 'capability-output')
    )
      reject(pos, 'type.field', `请为 ${key} 指定字段类型或能力输出。`);
    const meaning = metadata?.get('meaning');
    definitions.push({
      name: fieldName(pos, key),
      label: metadata ? text(pos, metadata.get('label')) : key,
      type: declared.type,
      ...(meaning !== undefined && { meaning: text(pos, meaning) }),
      ...(declared.tag === 'capability-output' && { source: declared.source }),
    });
  }
  return definitions;
}
function partyRole(pos: Position, value: Value | undefined) {
  return entityAt(pos, value, 'role', 'party');
}
export function product(
  plan: PlanBuilder,
  pos: Position,
  label: string,
  domain: ContextEntityAST,
  price: Value | undefined,
  access?: ParticipantAccess[],
) {
  if (
    price !== undefined &&
    (typeof price !== 'object' || price.tag !== 'money')
  )
    reject(pos, 'type.money', '价格须为非负人民币金额，单位为分。');
  return createProduct(plan, origin(pos), {
    label,
    domain,
    price: price?.amount,
    access,
  });
}
export function contract(
  plan: PlanBuilder,
  pos: Position,
  label: string,
  context: ContextEntityAST,
  value: Value,
) {
  const options = record(pos, value);
  return createContract(plan, origin(pos), {
    label,
    context,
    buyer: partyRole(pos, options.get('buyer')),
    seller: partyRole(pos, options.get('seller')),
    subject: entityAt(pos, options.get('subject'), 'participant', 'thing'),
    fields: fields(pos, options, ['buyer', 'seller', 'subject']),
  });
}
export function channel(
  plan: PlanBuilder,
  pos: Position,
  label: string,
  context: ContextEntityAST,
  options: Options,
) {
  const kind = options.get('kind');
  if (kind !== 'rfp' && kind !== 'proposal')
    reject(
      pos,
      'channel.kind',
      '渠道凭证种类须为 rfp（征稿/询价）或 proposal（方案/评议）。',
    );
  const subjectMatter = options.get('subjectMatter');
  if (subjectMatter !== undefined && subjectMatter !== 'service')
    reject(pos, 'channel.subject', '渠道标的仅可显式声明为 service。');

  return createChannel(plan, origin(pos), {
    label,
    context,
    kind,
    subjectMatter,
    responsible: partyRole(pos, options.get('responsible')),
    fields: fields(pos, options, ['kind', 'responsible', 'subjectMatter']),
  });
}
export function referenceOutcome(
  plan: PlanBuilder,
  pos: Position,
  source: Value,
  request: EvidenceEntityAST,
  value: Value,
) {
  const options = record(pos, value, [
    'flowKind',
    'terminalRemedyKind',
    'breachRule',
    'notes',
    'responsible',
  ]);
  const flowKind = options.get('flowKind');
  if (
    flowKind !== 'automatic_expiry' &&
    flowKind !== 'escalation' &&
    flowKind !== 'breach_compensation'
  )
    reject(
      pos,
      'relationship.flowKind',
      '请选择自动失效、终局处置或违约补偿。',
    );
  const remedy = options.get('terminalRemedyKind');
  const terminal = TerminalRemedyKind.schema.safeParse(remedy);
  if (
    flowKind === 'escalation'
      ? !terminal.success || terminal.data === 'auto_expire'
      : remedy !== undefined
  )
    reject(
      pos,
      'relationship.remedy',
      '仅 escalation 需指定非自动失效的终局处置。',
    );
  const outcome: ReferenceOutcome = {
    flowKind,
    breachRule: text(pos, options.get('breachRule')),
    notes: text(pos, options.get('notes')),
    ...(flowKind === 'automatic_expiry'
      ? { terminalRemedyKind: 'auto_expire' }
      : terminal.success && { terminalRemedyKind: terminal.data }),
  };
  const responsible = options.get('responsible');
  if (typeof source === 'string' && flowKind !== 'breach_compensation') {
    createSupportingEvidence(plan, origin(pos), {
      anchor: request,
      label: text(pos, source),
      responsible:
        responsible === undefined ? undefined : partyRole(pos, responsible),
      outcome,
    });
    return;
  }
  if (responsible !== undefined)
    reject(pos, 'relationship.responsible', '已有凭证沿用原责任角色。');
  const from = entityAt(
    pos,
    source,
    'evidence',
    flowKind === 'breach_compensation'
      ? 'fulfillment_request'
      : 'other_evidence',
  );
  plan.link(origin(pos), 'references', from, request, outcome);
}

export function supportingEvidence(
  plan: PlanBuilder,
  pos: Position,
  anchor: EvidenceEntityAST,
  label: string,
  options: Options,
) {
  const responsible = options.get('responsible');
  return createSupportingEvidence(plan, origin(pos), {
    label,
    anchor,
    responsible:
      responsible === undefined ? undefined : partyRole(pos, responsible),
    fields: fields(pos, options, ['responsible']),
  });
}
export function declareFields(
  plan: PlanBuilder,
  pos: Position,
  entity: EvidenceEntityAST,
  options: Options,
) {
  return planFields(plan, origin(pos), entity, fields(pos, options));
}
export function deliveryOf(
  pos: Position,
  value: Value | undefined,
  parent?: EvidenceEntityAST,
) {
  const delivery = record(pos, value, [
    ...(parent ? [] : ['request']),
    'resource',
    'requestUse',
    'resultUse',
    'sharedUses',
    'invariantRefs',
  ]);
  const request = parent ?? entityAt(pos, delivery.get('request'), 'evidence');
  if (request.kind !== 'fulfillment_request')
    reject(pos, 'confirmation.delivery', '交付确认须直接引用开通请求。');
  return {
    requestRef: request.id,
    resourceRef: entityAt(pos, delivery.get('resource'), 'participant').id,
    requestUse: factId(pos, delivery.get('requestUse')),
    resultUse: factId(pos, delivery.get('resultUse')),
    ...(delivery.has('sharedUses') && {
      sharedUses: list(pos, delivery.get('sharedUses')).map((item) =>
        factId(pos, item),
      ),
    }),
    ...(delivery.has('invariantRefs') && {
      invariantRefs: list(pos, delivery.get('invariantRefs')).map((item) =>
        text(pos, item),
      ),
    }),
  };
}
export function fulfillment(
  plan: PlanBuilder,
  pos: Position,
  label: string,
  parent: EvidenceEntityAST,
  options: Options,
  request: boolean,
) {
  const responsible = partyRole(pos, options.get('responsible'));
  if (!request) {
    const delivery = options.has('delivery')
      ? deliveryOf(pos, options.get('delivery'), parent)
      : undefined;
    const option = options.get('callbacks');
    const callbacks =
      typeof option === 'object' && option.tag === 'list'
        ? option.items
        : undefined;
    if (callbacks?.length === 0)
      reject(
        pos,
        'confirmation.callback',
        'callbacks 须为非空第三方角色列表。',
      );
    return createFulfillment(plan, origin(pos), {
      kind: 'fulfillment_confirmation',
      parent,
      label,
      responsible,
      ...(delivery && { delivery }),
      callbacks: callbacks?.map((role) =>
        entityAt(pos, role, 'role', 'third_party'),
      ),
      fields: fields(pos, options, [
        'responsible',
        'delivery',
        ...(callbacks ? ['callbacks'] : []),
      ]),
    });
  }
  const basis = options.get('basedOn');
  return createFulfillment(plan, origin(pos), {
    kind: 'fulfillment_request',
    parent,
    label,
    responsible,
    debtor: partyRole(pos, options.get('debtor')),
    basedOn:
      basis === undefined
        ? undefined
        : entityAt(pos, basis, 'evidence', 'fulfillment_confirmation'),
    fields: fields(pos, options, ['responsible', 'debtor', 'basedOn']),
  });
}
export function deadline(
  plan: PlanBuilder,
  pos: Position,
  request: EvidenceEntityAST,
  options: Options,
) {
  const after = options.get('after');
  const within = options.get('within');
  if (typeof after !== 'object' || after.tag !== 'field')
    reject(pos, 'deadline.source', '起算依据必须是时间字段。');
  if (typeof within !== 'object' || within.tag !== 'duration')
    reject(pos, 'deadline.duration', '时限必须为有效的正时长。');
  setDeadline(plan, origin(pos), {
    request,
    after: { owner: after.owner, name: after.attribute.name },
    minutes: within.amount,
  });
}
