import {
  EVIDENCE_TIME_ATTRIBUTES,
  type AttributeAST,
  type EntityAST,
  type EvidenceEntityAST,
  type ValueType,
} from '@evidence/schema';
import type { Position } from '@evidence/language';
import { PlanBuilder, reject } from './plan.js';
import {
  entityAt,
  fieldName,
  record,
  type Options,
  type Value,
} from './values.js';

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
    source: { kind: 'fact' },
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
function derive(
  plan: PlanBuilder,
  pos: Position,
  target: EntityAST,
  attribute: string,
  expression: string,
  source?: EntityAST,
) {
  if (target.category === 'context')
    return reject(pos, 'type.entity', '上下文没有可派生的业务属性。');
  const label = `${target.label}·${attribute}`;
  plan.emit(
    pos,
    {
      op: 'rule',
      rule: {
        type: 'rule',
        kind: 'derivation',
        label,
        description: label,
        contextRef: target.contextRef,
        target: { entityRef: target.id, attribute },
        bindings: source ? { origin: { ref: source.id } } : {},
        expression,
        resultType: source ? 'timestamp' : 'money',
      },
    },
    target.id,
  );
}

export function product(
  plan: PlanBuilder,
  pos: Position,
  label: string,
  contextRef: string,
  price: Value | undefined,
) {
  if (
    price !== undefined &&
    (typeof price !== 'object' || price.tag !== 'money' || price.amount < 0)
  )
    reject(pos, 'type.money', '价格须为非负人民币金额，单位为分。');
  const e = plan.create(pos, label, {
    category: 'participant',
    kind: 'thing',
    contextRef,
    ...(price !== undefined && {
      attributes: [field('price', 'money', '售价')],
    }),
  });
  if (price !== undefined)
    derive(
      plan,
      pos,
      e,
      'price',
      `{"currency":dyn("CNY"), "minorUnits":dyn(${price.amount})}`,
    );
  return e;
}
function partyRole(pos: Position, value: Value | undefined, context: string) {
  const role = entityAt(pos, value, 'role', 'party');
  if (role.category !== 'role' || role.contextRef !== context)
    reject(pos, 'role.foreign', '不能使用其他上下文的角色。');
  return role.id;
}
export function contract(
  plan: PlanBuilder,
  pos: Position,
  label: string,
  ctx: EntityAST,
  options: Value,
) {
  const fields = record(pos, options, ['buyer', 'seller', 'subject']);
  const buyer = partyRole(pos, fields.get('buyer'), ctx.id);
  const seller = partyRole(pos, fields.get('seller'), ctx.id);
  if (buyer === seller)
    reject(pos, 'contract.roles', '买卖双方必须是两个不同的角色。');
  const subject = entityAt(pos, fields.get('subject'), 'participant', 'thing');
  const sale = plan.create(pos, label, {
    category: 'evidence',
    kind: 'contract',
    contextRef: ctx.id,
    roleRefs: [buyer, seller],
    attributes: times('contract'),
  });
  plan.link(pos, 'references', sale, subject);
  return sale;
}

function evidenceFields(pos: Position, options: Options, request: boolean) {
  const attributes = times(
    request ? 'fulfillment_request' : 'fulfillment_confirmation',
  );
  const names = new Set(attributes.map((a) => a.name));
  for (const [key, value] of options) {
    if (
      key === 'issuer' ||
      (request && (key === 'debtor' || key === 'basedOn'))
    )
      continue;
    if (typeof value !== 'object' || value.tag !== 'type')
      reject(pos, 'type.field', `请为 ${key} 指定字段类型。`);
    const name = fieldName(pos, key);
    if (names.has(name))
      reject(pos, 'field.duplicate', `属性 ${name} 重复或覆盖标准时标。`);
    names.add(name);
    attributes.push(field(name, value.type, key));
  }
  return attributes;
}
function currencies(
  plan: PlanBuilder,
  pos: Position,
  target: EntityAST,
  attributes: AttributeAST[],
) {
  if (target.category !== 'evidence') return;
  for (const attr of attributes) {
    if (attr.valueType !== 'money') continue;
    const label = `${target.label}·${attr.label} 币种`;
    plan.emit(
      pos,
      {
        op: 'rule',
        rule: {
          type: 'rule',
          kind: 'invariant',
          contextRef: target.contextRef,
          trigger: { event: 'on_emit', subjectRef: target.id },
          bindings: { receipt: { ref: target.id } },
          expression: `receipt.${attr.name}.currency == "CNY"`,
          label,
          description: label,
          resultType: 'bool',
        },
      },
      target.id,
    );
  }
}
export function fulfillment(
  plan: PlanBuilder,
  pos: Position,
  label: string,
  parent: EntityAST,
  options: Options,
  request: boolean,
) {
  if (
    parent.category !== 'evidence' ||
    (request
      ? parent.kind !== 'contract'
      : parent.kind !== 'fulfillment_request' &&
        parent.kind !== 'fulfillment_confirmation')
  )
    reject(
      pos,
      'type.evidence',
      '请求必须引用合同，确认必须引用请求或前序确认。',
    );
  const contextRef = parent.contextRef;
  const issuer = partyRole(pos, options.get('issuer'), contextRef);
  const attributes = evidenceFields(pos, options, request);
  let basis: EntityAST | undefined;
  if (request) {
    const debtor = partyRole(pos, options.get('debtor'), contextRef);
    if (
      issuer === debtor ||
      !parent.roleRefs?.includes(issuer) ||
      !parent.roleRefs.includes(debtor)
    )
      reject(pos, 'request.roles', '请求方和履约方必须是合同的不同当事方。');
    if (options.has('basedOn')) {
      basis = entityAt(
        pos,
        options.get('basedOn'),
        'evidence',
        'fulfillment_confirmation',
      );
      if (basis.category !== 'evidence' || basis.contextRef !== contextRef)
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
    kind: request ? 'fulfillment_request' : 'fulfillment_confirmation',
    contextRef,
    responsibleRoleRef: issuer,
    attributes,
  });
  plan.link(pos, 'references', e, parent);
  if (basis) plan.link(pos, 'references', e, basis);
  currencies(plan, pos, e, attributes);
  return e;
}

export function deadline(
  plan: PlanBuilder,
  pos: Position,
  request: EntityAST,
  options: Options,
) {
  const after = options.get('after');
  const within = options.get('within');
  if (
    typeof after !== 'object' ||
    after.tag !== 'field' ||
    after.attribute.valueType !== 'timestamp'
  )
    reject(pos, 'deadline.source', '起算依据必须是时间字段。');
  if (
    typeof within !== 'object' ||
    within.tag !== 'duration' ||
    within.amount <= 0 ||
    within.amount > 5259600000
  )
    reject(pos, 'deadline.duration', '时限必须为有效的正时长。');
  const { owner, attribute } = after;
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
    `origin.${attribute.name} + duration("${within.amount}m")`,
    owner,
  );
}
