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
  const fields = record(pos, options);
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
    attributes: extendFields(pos, times('contract'), fields, [
      'buyer',
      'seller',
      'subject',
    ]),
  });
  plan.link(pos, 'references', sale, subject);
  currencies(plan, pos, sale, sale.attributes ?? []);
  return sale;
}

export function channel(
  plan: PlanBuilder,
  pos: Position,
  label: string,
  context: EntityAST,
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
  const attributes = extendFields(pos, times(kind), options, [
    'kind',
    'issuer',
    'subjectMatter',
  ]);
  const e = plan.create(pos, label, {
    category: 'evidence',
    kind,
    contextRef: context.id,
    responsibleRoleRef: partyRole(pos, options.get('issuer'), context.id),
    ...(subjectMatter && { subjectMatter }),
    attributes,
  });
  currencies(plan, pos, e, attributes);
  return e;
}

export function supportingEvidence(
  plan: PlanBuilder,
  pos: Position,
  anchor: EntityAST,
  label: string,
  options: Options,
) {
  if (anchor.category !== 'evidence')
    reject(pos, 'type.entity', '支撑凭证需要一个已解析的业务凭证作为锚点。');
  const issuer = options.get('issuer');
  const responsibleRoleRef =
    issuer === undefined
      ? anchor.responsibleRoleRef
      : partyRole(pos, issuer, anchor.contextRef);
  if (!responsibleRoleRef)
    reject(pos, 'evidence.issuer', '请明确留存原件的本地当事方角色。');
  const attributes = extendFields(pos, times('other_evidence'), options, [
    'issuer',
  ]);
  const original = plan.create(pos, label, {
    category: 'evidence',
    kind: 'other_evidence',
    contextRef: anchor.contextRef,
    responsibleRoleRef,
    attributes,
  });
  plan.link(pos, 'references', anchor, original);
  currencies(plan, pos, original, attributes);
  return original;
}

export function declareFields(
  plan: PlanBuilder,
  pos: Position,
  entity: EntityAST,
  options: Options,
) {
  if (!options.size) reject(pos, 'field.empty', '需要至少一个有类型的新字段。');
  const fields = extendFields(pos, [], options, [], entity.attributes);
  const updated = plan.declareFields(pos, entity, fields);
  currencies(plan, pos, updated, fields);
  return updated;
}

function extendFields(
  pos: Position,
  attributes: AttributeAST[],
  options: Options,
  reserved: readonly string[],
  existing: readonly AttributeAST[] = attributes,
) {
  const names = new Set(existing.map((a) => a.name));
  for (const [key, value] of options) {
    if (reserved.includes(key)) continue;
    if (typeof value !== 'object' || value.tag !== 'type')
      reject(pos, 'type.field', `请为 ${key} 指定字段类型。`);
    const name = fieldName(pos, key);
    if (name === 'id' && value.type !== 'id')
      reject(pos, 'field.identity', '凭证的 id 属性必须使用 Id()。');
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
  const attributes = extendFields(
    pos,
    times(request ? 'fulfillment_request' : 'fulfillment_confirmation'),
    options,
    request ? ['issuer', 'debtor', 'basedOn'] : ['issuer'],
  );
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
