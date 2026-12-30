import {
  EVIDENCE_TIME_ATTRIBUTES,
  isAttributeName,
  type AttributeAST,
  type EntityAST,
  type ContextEntityAST,
  type RoleEntityAST,
  type ParticipantEntityAST,
  type EvidenceEntityAST,
  type ValueType,
} from '@evidence/schema';
import type { CommandOrigin, ReferenceOutcome } from '../changePlan.js';
import type { PlanBuilder } from './planBuilder.js';
import { reject } from './diagnostics.js';

export interface FieldDefinition {
  name: string;
  type: ValueType;
  label?: string;
  meaning?: string;
  source?: Extract<AttributeAST['source'], { kind: 'capability-output' }>;
}
type Fields = readonly FieldDefinition[];
function field(
  name: string,
  valueType: ValueType,
  label: string,
  timeRole?: AttributeAST['timeRole'],
): AttributeAST {
  return {
    name,
    label,
    meaning: label,
    valueType,
    required: true,
    keyData: true,
    ...(name === 'id' && valueType === 'id'
      ? {}
      : { source: { kind: 'fact' } }),
    ...(timeRole && { timeRole }),
  };
}

const timeLabels = {
  start: '开始时间',
  deadline: '截止时间',
  occurrence: '发生时间',
};
function times(kind: EvidenceEntityAST['kind']) {
  return Object.entries(EVIDENCE_TIME_ATTRIBUTES[kind]).map(([role, name]) => {
    const clock = role as keyof typeof timeLabels;
    return field(name, 'timestamp', timeLabels[clock], clock);
  });
}

function extendFields(
  pos: CommandOrigin,
  attributes: AttributeAST[],
  fields: Fields,
  existing: readonly AttributeAST[] = attributes,
) {
  const names = new Set(existing.map((a) => a.name));
  for (const { name, type, label = name, meaning, source } of fields) {
    if (
      !isAttributeName(name) ||
      name === 'constructor' ||
      name === 'prototype'
    )
      reject(pos, 'field.invalid', '字段名必须能转换成合法的业务属性。');
    if (name === 'id' && (type !== 'id' || source !== undefined))
      reject(pos, 'field.identity', '凭证的 id 属性必须使用 Id()。');
    if (names.has(name))
      reject(pos, 'field.duplicate', `属性 ${name} 重复或覆盖标准时标。`);
    names.add(name);
    const attribute = field(name, type, label);
    if (meaning !== undefined) attribute.meaning = meaning;
    if (source) attribute.source = source;
    attributes.push(attribute);
  }
  return attributes;
}
function derive(
  plan: PlanBuilder,
  pos: CommandOrigin,
  target: EntityAST,
  attribute: string,
  expression: string,
  source?: EntityAST,
) {
  if (target.category === 'context')
    return reject(pos, 'type.entity', '上下文没有可派生的业务属性。');
  const label = `${target.label}·${attribute}`;
  plan.createRule(pos, {
    type: 'rule',
    kind: 'derivation',
    label,
    description: label,
    contextRef: target.contextRef,
    target: { entityRef: target.id, attribute },
    ...(source
      ? { bindings: { origin: { ref: source.id } } }
      : { bindings: {}, declaredValue: true as const }),
    expression,
    resultType: source ? 'timestamp' : 'money',
  });
}

function currencies(
  plan: PlanBuilder,
  pos: CommandOrigin,
  target: EntityAST,
  attributes: AttributeAST[],
) {
  if (target.category !== 'evidence') return;
  for (const attr of attributes) {
    if (attr.valueType !== 'money') continue;
    const label = `${target.label}·${attr.label} 币种`;
    plan.createRule(pos, {
      type: 'rule',
      kind: 'invariant',
      contextRef: target.contextRef,
      trigger: { event: 'on_emit', subjectRef: target.id },
      bindings: { receipt: { ref: target.id } },
      expression: `receipt.${attr.name}.currency == "CNY"`,
      label,
      description: label,
      resultType: 'bool',
    });
  }
}
export function createProduct(
  plan: PlanBuilder,
  pos: CommandOrigin,
  {
    label,
    domain,
    price,
    access,
  }: {
    label: string;
    domain: ContextEntityAST;
    /** CNY minor units. */ price?: number;
    access?: ParticipantEntityAST['access'];
  },
) {
  if (price !== undefined && (!Number.isSafeInteger(price) || price < 0))
    reject(pos, 'type.money', '价格须为非负人民币金额，单位为分。');
  const e = plan.create(pos, label, {
    category: 'participant',
    kind: 'thing',
    contextRef: domain.id,
    ...(access && { access }),
    ...(price !== undefined && {
      // The declared quote is stored as an evaluable value, not a key calculation.
      attributes: [{ ...field('price', 'money', '售价'), keyData: false }],
    }),
  });
  if (price !== undefined)
    derive(
      plan,
      pos,
      e,
      'price',
      `{"currency":dyn("CNY"), "minorUnits":dyn(${price})}`,
    );
  return e;
}

export function createContract(
  plan: PlanBuilder,
  pos: CommandOrigin,
  {
    label,
    context,
    buyer,
    seller,
    subject,
    fields = [],
  }: {
    label: string;
    context: ContextEntityAST;
    buyer: RoleEntityAST;
    seller: RoleEntityAST;
    subject: ParticipantEntityAST;
    fields?: Fields;
  },
) {
  if (plan.resolve(pos, context.id, 'context').kind !== 'contract')
    reject(pos, 'type.entity', '需要context.contract引用。');
  const roleRefs = [
    plan.partyRole(pos, buyer.id, context.id),
    plan.partyRole(pos, seller.id, context.id),
  ];
  if (buyer.id === seller.id)
    reject(pos, 'contract.roles', '买卖双方必须是两个不同的角色。');
  if (plan.resolve(pos, subject.id, 'participant').kind !== 'thing')
    reject(pos, 'type.entity', '需要participant.thing引用。');
  const sale = plan.create(pos, label, {
    category: 'evidence',
    kind: 'contract',
    contextRef: context.id,
    roleRefs,
    attributes: extendFields(pos, times('contract'), fields),
  });
  plan.link(pos, 'references', sale, subject);
  currencies(plan, pos, sale, sale.attributes ?? []);
  return sale;
}
export function createChannel(
  plan: PlanBuilder,
  pos: CommandOrigin,
  {
    label,
    context,
    kind,
    issuer,
    subjectMatter,
    fields = [],
  }: {
    label: string;
    context: ContextEntityAST;
    kind: 'rfp' | 'proposal';
    issuer: RoleEntityAST;
    subjectMatter?: 'service';
    fields?: Fields;
  },
) {
  if (plan.resolve(pos, context.id, 'context').kind !== 'pre_contract')
    reject(pos, 'type.entity', '需要context.pre_contract引用。');
  const attributes = extendFields(pos, times(kind), fields);
  const e = plan.create(pos, label, {
    category: 'evidence',
    kind,
    contextRef: context.id,
    responsibleRoleRef: issuer.id,
    ...(subjectMatter && { subjectMatter }),
    attributes,
  });
  currencies(plan, pos, e, attributes);
  return e;
}
export function createSupportingEvidence(
  plan: PlanBuilder,
  pos: CommandOrigin,
  {
    anchor,
    label,
    issuer,
    outcome,
    fields = [],
  }: {
    anchor: EvidenceEntityAST;
    label: string;
    issuer?: RoleEntityAST;
    outcome?: ReferenceOutcome;
    fields?: Fields;
  },
) {
  anchor = plan.resolve(pos, anchor.id, 'evidence');
  const responsibleRoleRef = issuer?.id ?? anchor.responsibleRoleRef;
  if (!responsibleRoleRef)
    reject(pos, 'evidence.issuer', '请明确留存原件的本地当事方角色。');
  const attributes = extendFields(pos, times('other_evidence'), fields);
  const original = plan.create(pos, label, {
    category: 'evidence',
    kind: 'other_evidence',
    contextRef: anchor.contextRef,
    responsibleRoleRef,
    attributes,
  });
  if (outcome) plan.link(pos, 'references', original, anchor, outcome);
  else plan.link(pos, 'references', anchor, original);
  currencies(plan, pos, original, attributes);
  return original;
}

export function declareFields(
  plan: PlanBuilder,
  pos: CommandOrigin,
  entity: EvidenceEntityAST,
  definitions: Fields,
) {
  if (!definitions.length)
    reject(pos, 'field.empty', '需要至少一个有类型的新字段。');
  const current = plan.resolve(pos, entity.id, 'evidence');
  const fields = extendFields(pos, [], definitions, current.attributes);
  const updated = plan.declareFields(pos, current, fields);
  currencies(plan, pos, updated, fields);
  return updated;
}
export function createFulfillment(
  plan: PlanBuilder,
  pos: CommandOrigin,
  input: {
    label: string;
    parent: EvidenceEntityAST;
    issuer: RoleEntityAST;
    fields?: Fields;
  } & (
    | {
        kind: 'fulfillment_request';
        debtor: RoleEntityAST;
        basedOn?: EvidenceEntityAST;
      }
    | {
        kind: 'fulfillment_confirmation';
        callbacks?: readonly RoleEntityAST[];
        delivery?: EvidenceEntityAST['delivery'];
      }
  ),
) {
  const { label, kind, fields = [] } = input;
  const parent = plan.resolve(pos, input.parent.id, 'evidence');
  const request = kind === 'fulfillment_request';
  if (
    request
      ? parent.kind !== 'contract'
      : parent.kind !== 'fulfillment_request' &&
        parent.kind !== 'fulfillment_confirmation'
  )
    reject(
      pos,
      'type.evidence',
      '请求必须引用合同，确认必须引用请求或前序确认。',
    );
  const contextRef = parent.contextRef;

  const issuer = plan.partyRole(pos, input.issuer.id, contextRef);
  const attributes = extendFields(pos, times(kind), fields);
  let basis: EvidenceEntityAST | undefined;
  if (input.kind === 'fulfillment_request') {
    const debtor = plan.partyRole(pos, input.debtor.id, contextRef);
    if (
      issuer === debtor ||
      !parent.roleRefs?.includes(issuer) ||
      !parent.roleRefs.includes(debtor)
    )
      reject(pos, 'request.roles', '请求方和履约方必须是合同的不同当事方。');

    if (input.basedOn) {
      basis = plan.resolve(pos, input.basedOn.id, 'evidence');
      if (
        basis.kind !== 'fulfillment_confirmation' ||
        basis.contextRef !== contextRef
      )
        reject(pos, 'request.basis', '依据必须是同一合同的确认。');
    }
  } else if (
    parent.kind === 'fulfillment_request' &&
    parent.responsibleRoleRef === issuer
  ) {
    reject(
      pos,
      'confirmation.intermediate',
      '请求方不能同时签发对端的履约确认。请明确对端的履约凭证，再基于它出具收讫确认。',
      undefined,
      true,
    );
  }
  const e = plan.create(pos, label, {
    category: 'evidence',
    kind,
    contextRef,
    responsibleRoleRef: issuer,
    ...(input.kind === 'fulfillment_confirmation' &&
      input.delivery && { delivery: input.delivery }),
    ...(input.kind === 'fulfillment_confirmation' &&
      input.callbacks && {
        callbackRoleRefs: input.callbacks.map((role) => role.id),
      }),
    attributes,
  });
  plan.link(pos, 'references', e, parent);
  if (basis) plan.link(pos, 'references', e, basis);
  currencies(plan, pos, e, attributes);
  return e;
}

export function setDeadline(
  plan: PlanBuilder,
  pos: CommandOrigin,
  {
    request,
    after,
    minutes,
  }: {
    request: EvidenceEntityAST;
    after: { owner: EntityAST; name: string };
    minutes: number;
  },
) {
  request = plan.resolve(pos, request.id, 'evidence');
  if (request.kind !== 'fulfillment_request')
    reject(pos, 'type.entity', '需要evidence.fulfillment_request引用。');
  const owner = plan.resolve(pos, after.owner.id);
  const attribute = owner.attributes?.find((a) => a.name === after.name);
  if (attribute?.valueType !== 'timestamp')
    reject(pos, 'deadline.source', '起算依据必须是时间字段。');
  if (!Number.isSafeInteger(minutes) || minutes <= 0 || minutes > 5259600000)
    reject(pos, 'deadline.duration', '时限必须为有效的正时长。');
  if (
    owner.id === request.id
      ? attribute.timeRole !== 'start'
      : owner.kind !== 'fulfillment_confirmation' ||
        !plan.linked(request.id, 'references', owner.id)
  )
    reject(
      pos,
      'deadline.basis',
      '时限只能从请求开始时刻或已引用的上游确认起算。',
    );
  derive(
    plan,
    pos,
    request,
    'expired_at',
    `origin.${attribute.name} + duration("${minutes}m")`,
    owner,
  );
}
