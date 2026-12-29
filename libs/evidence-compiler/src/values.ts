import type { Expression, Position } from '@evidence/language';
import {
  isAttributeName,
  isStoryValueOfType,
  isTimestampText,
  StoryStepIdSchema,
  type StoryStepAST,
  type AttributeAST,
  type AttributeSource,
  type EntityAST,
  type ValueType,
} from '@evidence/schema';
import { reject } from './diagnostics.js';
import type { CompositionValue } from './composition.js';
import type { SourceValue } from './storySources.js';
import type { RuleValue } from './rules.js';

export type Call = Extract<Expression, { kind: 'call' }>;
export type Options = Map<string, Value>;
export type Value =
  | string
  | number
  | boolean
  | { tag: 'entity'; entity: EntityAST }
  | { tag: 'record'; fields: Options }
  | { tag: 'list'; items: Value[] }
  | { tag: 'money' | 'duration'; amount: number }
  | { tag: 'type'; type: ValueType }
  | {
      tag: 'capability-output';
      type: ValueType;
      source: Extract<AttributeSource, { kind: 'capability-output' }>;
    }
  | { tag: 'field'; owner: EntityAST; attribute: AttributeAST }
  | { tag: 'rule' | 'relationship'; id: string }
  | { tag: 'effect' }
  | CompositionValue
  | SourceValue
  | RuleValue;

export function text(pos: Position, value: Value | undefined) {
  if (typeof value !== 'string' || !value.trim())
    reject(pos, 'type.text', '需要非空文本。');
  return value.trim();
}
export function entityAt<C extends EntityAST['category']>(
  pos: Position,
  value: Value | undefined,
  category: C,
  kind?: EntityAST['kind'],
): Extract<EntityAST, { category: C }>;
export function entityAt(pos: Position, value: Value | undefined): EntityAST;
export function entityAt(
  pos: Position,
  value: Value | undefined,
  category?: EntityAST['category'],
  kind?: EntityAST['kind'],
) {
  if (
    typeof value !== 'object' ||
    value.tag !== 'entity' ||
    (category && value.entity.category !== category) ||
    (kind && value.entity.kind !== kind)
  )
    reject(
      pos,
      'type.entity',
      category === 'role' && kind === 'party'
        ? '需要当事方角色（role.party）。用实际承担职责的角色，不用主体、权益资源或能力提供者；计算结果可用 CapabilityOutput 作为凭证字段来源。'
        : `需要${category ?? '业务对象'}${kind ? '.' + kind : ''}引用。`,
    );
  return value.entity;
}
export function record(
  pos: Position,
  value: Value | undefined,
  allowed?: readonly string[],
) {
  if (typeof value !== 'object' || value.tag !== 'record')
    reject(pos, 'type.record', '需要参数记录。');
  if (allowed)
    for (const key of value.fields.keys())
      if (!allowed.includes(key))
        reject(pos, 'field.unknown', `不支持参数 ${key}。`, [...allowed]);
  return value.fields;
}
export function list(at: Position, value: Value | undefined): Value[] {
  if (typeof value !== 'object' || value.tag !== 'list')
    reject(at, 'type.list', '需要显式的业务对象集合。');
  return value.items;
}

export function factId(at: Position, value: Value | undefined) {
  const id = text(at, value);
  if (!StoryStepIdSchema.safeParse(id).success)
    reject(
      at,
      'story.stepId',
      '步骤或实例名称须为小写字母、数字、点、横线或下划线。',
    );
  return id;
}

export function clock(at: Position, value: Value | undefined) {
  if (value === undefined) return;
  if (
    typeof value !== 'string' ||
    !isTimestampText(value) ||
    !/(?:Z|[+-]\d\d:\d\d)$/u.test(value)
  )
    reject(at, 'story.clock', '请使用明确包含时区偏移的 ISO 8601 时刻。');
  return value;
}

type JsonObject = StoryStepAST['values'];
type JsonValue = JsonObject[string];
export function json(at: Position, value: Value): JsonValue {
  if (typeof value !== 'object') return value;
  switch (value.tag) {
    case 'money':
      return { currency: 'CNY', minorUnits: value.amount };
    case 'list':
      return value.items.map((item) => json(at, item));
    case 'record':
      return Object.fromEntries(
        [...value.fields].map(([key, item]) => [key, json(at, item)]),
      );
    default:
      return reject(
        at,
        'type.fact',
        '实例字段只接受已知事实值，不接受定义或待计算的规则。',
      );
  }
}

export function values(
  at: Position,
  value: Value | undefined,
  entity: EntityAST,
): JsonObject {
  if (value === undefined) return {};
  const result = new Map<string, JsonValue>();
  for (const [selector, sample] of record(at, value)) {
    const name = fieldName(at, selector);
    const attr = entity.attributes?.find(
      (candidate) => candidate.name === name,
    );
    if (!attr)
      reject(
        at,
        'field.unknown',
        `「${entity.label}」没有字段 ${selector}。`,
        entity.attributes?.map(({ name }) => name),
      );
    if (result.has(name)) reject(at, 'field.duplicate', `字段 ${name} 重复。`);
    const raw = json(at, sample);
    if (!isStoryValueOfType(raw, attr.valueType))
      reject(
        at,
        'story.value',
        `「${entity.label}」的 ${name} 需要 ${attr.valueType} 类型的事实。`,
      );
    result.set(name, raw);
  }
  return Object.fromEntries(result);
}

export function changeValues(
  at: Position,
  options: Options,
  entity: EntityAST,
  old: JsonObject | undefined,
) {
  const next = { ...old, ...values(at, options.get('values'), entity) };
  if (options.has('remove'))
    for (const key of list(at, options.get('remove'))) {
      const name = fieldName(at, text(at, key));
      if (!Object.hasOwn(next, name))
        reject(
          at,
          'field.unknown',
          `原步骤没有样本 ${name}。`,
          Object.keys(next),
        );
      delete next[name];
    }
  return next;
}

export function normalizedFieldName(name: string) {
  const field = name.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
  if (
    field !== 'constructor' &&
    field !== 'prototype' &&
    isAttributeName(field)
  )
    return field;
  return undefined;
}

export function fieldName(pos: Position, name: string) {
  return (
    normalizedFieldName(name) ??
    reject(pos, 'field.invalid', '字段名必须能转换成合法的业务属性。')
  );
}

const MAX_SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);

export function arithmetic(
  pos: Position,
  op: '+' | '-',
  left: Value,
  right: Value,
): Value {
  const compute = (x: number, y: number) => {
    const n = op === '+' ? BigInt(x) + BigInt(y) : BigInt(x) - BigInt(y);
    if (n < -MAX_SAFE_INTEGER || n > MAX_SAFE_INTEGER)
      reject(pos, 'number.overflow', '结果超过安全整数范围。');
    return Number(n);
  };
  if (typeof left === 'number' && typeof right === 'number')
    return compute(left, right);
  if (
    typeof left === 'object' &&
    typeof right === 'object' &&
    (left.tag === 'money' || left.tag === 'duration') &&
    right.tag === left.tag
  )
    return { tag: left.tag, amount: compute(left.amount, right.amount) };
  return reject(
    pos,
    'type.arithmetic',
    '仅支持同类型的整数、人民币金额或时长相加减。',
  );
}
export function measure(pos: Call, n: Value): Value {
  if (typeof n !== 'number' || n < 0)
    reject(pos, 'type.integer', '需要非负整数。');
  if (pos.name === 'CNY') return { tag: 'money', amount: n };
  const amount = n * (pos.name === 'Hours' ? 60 : 1);
  if (!Number.isSafeInteger(amount) || amount > 5259600000)
    reject(pos, 'duration.overflow', '时长超过 CEL 可表示范围。');
  return { tag: 'duration', amount };
}
