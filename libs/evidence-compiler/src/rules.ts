import type { Expression, Position } from '@evidence/language';

import {
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  isRuleKind,
  ownerContextOf,
  ruleRejectionContract,
  RuleTriggerSchema,
  type AttributeAST,
  type EntityAST,
  type GuardRuleKind,
  type RuleAST,
  type RuleBinding,
  type ValueType,
} from '@evidence/schema';
import type { PlanBuilder } from '@evidence/model-core/planning';
import { origin, reject } from './diagnostics.js';
import {
  arithmetic,
  entityAt,
  normalizedFieldName,
  record,
  text,
  type Call,
  type Value,
} from './values.js';

type DefinitionField = { owner: EntityAST; attribute: AttributeAST };
type MoneyMath = 'cnyPercentage' | 'cnyMin' | 'cnyAdd' | 'cnySubtract';
type RuleExpression =
  | { kind: 'field'; field: DefinitionField }
  | { kind: 'int' | 'money' | 'duration'; amount: number }
  | { kind: 'literal'; value: string | boolean }
  | { kind: 'clock' }
  | { kind: 'exact' | 'not' | 'minorUnits'; value: RuleExpression }
  | {
      kind: 'conditional';
      condition: RuleExpression;
      whenTrue: RuleExpression;
      whenFalse: RuleExpression;
    }
  | {
      kind: 'infix';
      op: '+' | '-' | '*' | '==' | '<' | '<=' | '>' | '>=' | '&&' | '||';
      left: RuleExpression;
      right: RuleExpression;
    }
  | { kind: 'anyEqual'; field: DefinitionField; value: RuleExpression }
  | { kind: 'hasAny'; owner: EntityAST }
  | {
      kind: 'math';
      op: MoneyMath | 'cnyMultiply' | 'cnyDivide' | 'intDivide';
      left: RuleExpression;
      right: RuleExpression;
    }
  | { kind: 'sum' | 'unique' | 'confirmed'; field: DefinitionField }
  | { kind: 'sameCourse'; field: DefinitionField; expected: DefinitionField };

export type RuleValue =
  | { tag: 'collection'; definition: EntityAST }
  | { tag: 'rule-expression'; type: ValueType; expression: RuleExpression };

type TypedExpression = Extract<RuleValue, { tag: 'rule-expression' }>;

export const ruleArities: ReadonlyMap<string, number> = new Map([
  ['Collection', 1],
  ['Clock', 0],
  ['Equal', 2],
  ['LessThan', 2],
  ['LessOrEqual', 2],
  ['GreaterThan', 2],
  ['GreaterOrEqual', 2],
  ['And', 2],
  ['Or', 2],
  ['Not', 1],
  ['If', 3],
  ['MinorUnits', 1],
  ['Multiply', 2],
  ['Divide', 2],
  ['AnyEqual', 3],
  ['HasAny', 1],
  ['Sum', 2],
  ['Percentage', 2],
  ['Min', 2],
  ['Unique', 2],
  ['SameCourse', 2],
  ['AllConfirmed', 1],
  ['Require', 3],
  ['ChangeRule', 2],
  ['Derive', 2],
]);

const typed = (
  type: ValueType,
  expression: RuleExpression,
): TypedExpression => ({ tag: 'rule-expression', type, expression });

function fieldAt(pos: Position, value: Value | undefined): DefinitionField {
  if (typeof value !== 'object' || value.tag !== 'field')
    reject(pos, 'rule.field', '需要凭证定义的字段引用。');
  return value;
}

function selectField(
  pos: Position,
  owner: EntityAST,
  name: string,
  types: readonly ValueType[],
  match: 'key' | 'key-or-label' = 'key',
): DefinitionField {
  const attributes = owner.attributes ?? [];
  const key = match === 'key-or-label' ? normalizedFieldName(name) : name;
  let attribute = attributes.find((candidate) => candidate.name === key);
  if (!attribute && match === 'key-or-label') {
    for (const candidate of attributes) {
      if (candidate.label !== name) continue;
      if (attribute) {
        attribute = undefined;
        break;
      }
      attribute = candidate;
    }
  }
  if (!attribute || !types.some((type) => type === attribute.valueType))
    reject(
      pos,
      'rule.field',
      `${owner.label} 的 ${name} 必须唯一对应 ${types.join(' 或 ')} 字段。`,
      attributes
        .filter(({ valueType }) => types.some((type) => type === valueType))
        .map(({ name }) => name),
    );
  return { owner, attribute };
}

function collectionAt(pos: Position, value: Value | undefined) {
  if (typeof value !== 'object' || value.tag !== 'collection')
    reject(
      pos,
      'rule.collection',
      '需要 Collection(凭证定义) 声明明确的运行集合。',
    );
  return value.definition;
}

function expressionAt(
  pos: Position,
  value: Value | undefined,
  expected?: ValueType,
): TypedExpression {
  let result: TypedExpression;
  if (typeof value === 'number')
    result = typed('int', { kind: 'int', amount: value });
  else if (typeof value === 'string' || typeof value === 'boolean')
    result = typed(typeof value === 'string' ? 'string' : 'bool', {
      kind: 'literal',
      value,
    });
  else if (typeof value === 'object' && value.tag === 'field')
    result = typed(value.attribute.valueType ?? 'dynamic', {
      kind: 'field',
      field: value,
    });
  else if (
    typeof value === 'object' &&
    (value.tag === 'money' || value.tag === 'duration')
  )
    result = typed(value.tag, { kind: value.tag, amount: value.amount });
  else if (typeof value === 'object' && value.tag === 'rule-expression')
    result = value;
  else return reject(pos, 'rule.expression', '需要有类型的字段或规则表达式。');
  if (expected !== undefined && result.type !== expected)
    reject(
      pos,
      'rule.type',
      `需要 ${expected} 表达式，收到 ${result.type}。${typeof value === 'string' ? '引号内是文本，不会执行；请直接写 EML 表达式，条件选择用 If(条件, 成立值, 不成立值)。' : ''}`,
    );
  return result;
}

function exactMoneyField({
  type,
  expression,
}: TypedExpression): RuleExpression {
  return type === 'money' && expression.kind === 'field'
    ? { kind: 'exact', value: expression }
    : expression;
}

function checkPercentage(pos: Position, expression: RuleExpression) {
  if (expression.kind === 'int') {
    if (expression.amount < 0 || expression.amount > 10_000)
      reject(pos, 'rule.percentage', '分成比例须为 0 至 10000 的整数基点。');
    return;
  }
  if (expression.kind !== 'conditional') return;
  const nodes = new Set([expression.whenTrue, expression.whenFalse]);
  for (const node of nodes) {
    if (node.kind === 'conditional') {
      nodes.add(node.whenTrue);
      nodes.add(node.whenFalse);
    } else if (node.kind === 'int') checkPercentage(pos, node);
  }
}

function moneyMath(
  pos: Position,
  op: MoneyMath,
  left: Value | undefined,
  right: Value | undefined,
): TypedExpression {
  const l = expressionAt(pos, left, 'money');
  const r = expressionAt(pos, right, op === 'cnyPercentage' ? 'int' : 'money');
  if (op === 'cnyPercentage') checkPercentage(pos, r.expression);
  return typed('money', {
    kind: 'math',
    op,
    left: l.expression,
    right: r.expression,
  });
}

const isRuleOperand = (value: Value) =>
  typeof value === 'object' &&
  (value.tag === 'field' ||
    value.tag === 'rule-expression' ||
    value.tag === 'collection');

export function ruleArithmetic(
  at: Extract<Expression, { kind: 'binary' }>,
  left: Value,
  right: Value,
): Value {
  const { op } = at;
  if (!isRuleOperand(left) && !isRuleOperand(right))
    return arithmetic(at, op, left, right);
  const l = expressionAt(at.left, left);
  switch (l.type) {
    case 'int':
    case 'timestamp':
      return typed(l.type, {
        kind: 'infix',
        op,
        left: l.expression,
        right: expressionAt(
          at.right,
          right,
          l.type === 'int' ? 'int' : 'duration',
        ).expression,
      });
    case 'money':
      return moneyMath(
        at.right,
        op === '+' ? 'cnyAdd' : 'cnySubtract',
        l,
        right,
      );
    default:
      return reject(
        at.left,
        'rule.type',
        `${op} 需要整数、人民币金额或时间表达式。`,
      );
  }
}

function intOrMoney(pos: Position, value: Value | undefined) {
  const operand = expressionAt(pos, value);
  if (operand.type !== 'int' && operand.type !== 'money')
    reject(
      pos,
      'rule.type',
      `需要 int 或 money 表达式，收到 ${operand.type}。`,
    );
  return operand;
}

const orderedTypes = ['int', 'timestamp', 'duration'] as const;
const equalityTypes = [
  'string',
  'id',
  'bool',
  'money',
  ...orderedTypes,
] as const;
const comparisonOperators = {
  Equal: '==',
  LessThan: '<',
  LessOrEqual: '<=',
  GreaterThan: '>',
  GreaterOrEqual: '>=',
  And: '&&',
  Or: '||',
} as const;

// Resolve literal selections for reachability; do not evaluate business data or arithmetic here.
function literalValue(
  node: RuleExpression,
): string | boolean | number | undefined {
  switch (node.kind) {
    case 'int':
      return node.amount;
    case 'literal':
      return node.value;
    case 'not': {
      const value = literalValue(node.value);
      return typeof value === 'boolean' ? !value : undefined;
    }
    case 'conditional': {
      const condition = literalValue(node.condition);
      if (typeof condition === 'boolean')
        return literalValue(condition ? node.whenTrue : node.whenFalse);
      return;
    }
    case 'infix': {
      const left = literalValue(node.left);
      if (left === undefined) return;
      if (node.op === '&&' && left === false) return false;
      if (node.op === '||' && left === true) return true;
      const right = literalValue(node.right);
      if (right === undefined) return;
      if (node.op === '==') return left === right;
      if (node.op === '&&' || node.op === '||') return right;
      if (typeof left !== 'number' || typeof right !== 'number') return;
      switch (node.op) {
        case '<':
          return left < right;
        case '<=':
          return left <= right;
        case '>':
          return left > right;
        case '>=':
          return left >= right;
        default:
          return;
      }
    }
    default:
      return;
  }
}

function readsRuleInput(node: RuleExpression): boolean {
  switch (node.kind) {
    case 'int':
    case 'money':
    case 'duration':
    case 'literal':
      return false;
    case 'exact':
    case 'not':
    case 'minorUnits':
      return readsRuleInput(node.value);
    case 'infix': {
      if (readsRuleInput(node.left)) return true;
      if (node.op === '&&' || node.op === '||') {
        const left = literalValue(node.left);
        if (left !== (node.op === '&&')) return false;
      }
      return readsRuleInput(node.right);
    }
    case 'math':
      return readsRuleInput(node.left) || readsRuleInput(node.right);
    case 'conditional': {
      if (readsRuleInput(node.condition)) return true;
      const condition = literalValue(node.condition);
      if (typeof condition === 'boolean')
        return readsRuleInput(condition ? node.whenTrue : node.whenFalse);
      // If the condition has no inputs and its value is unknown here, neither
      // branch may rely on the other to satisfy the input requirement.
      return readsRuleInput(node.whenTrue) && readsRuleInput(node.whenFalse);
    }
    default:
      return true;
  }
}

function lower(
  plan: PlanBuilder,
  pos: Position,
  result: TypedExpression,
  target?: DefinitionField,
  continueAfterDeadline = false,
) {
  const expression = exactMoneyField(result);
  if (
    continueAfterDeadline &&
    expression.kind === 'literal' &&
    expression.value === false
  )
    return { expression: 'false', bindings: {} };
  const aliases = new Map<string, string>();
  const bindings: Record<string, RuleBinding> = {};
  const alias = (owner: EntityAST, many: boolean) => {
    const key = `${owner.id}:${many}`;
    const existing = aliases.get(key);
    if (existing !== undefined) return existing;
    plan.resolve(origin(pos), owner.id);
    const next = `source${aliases.size}`;
    aliases.set(key, next);
    bindings[next] = { ref: owner.id, ...(many && { cardinality: 'many' }) };
    return next;
  };
  const fieldAlias = ({ owner, attribute }: DefinitionField, many = false) => {
    if (
      target?.owner.id === owner.id &&
      target.attribute.name === attribute.name
    )
      reject(pos, 'rule.cycle', '派生目标不能读取自身。');
    return alias(owner, many);
  };
  let remaining = 512;
  let conditional = false;
  const render = (node: RuleExpression): string => {
    if (--remaining < 0)
      reject(
        pos,
        'limit.rule',
        '展开后的规则表达式超过 512 个节点，请拆分规则。',
      );
    switch (node.kind) {
      case 'int':
        return String(node.amount);
      case 'money':
        return `{"currency": dyn("CNY"), "minorUnits": dyn(${node.amount})}`;
      case 'duration':
        return `duration("${node.amount}m")`;
      case 'field':
        return `${fieldAlias(node.field)}.${node.field.attribute.name}`;
      case 'literal':
        return JSON.stringify(node.value);
      case 'clock':
        bindings.now = { type: 'timestamp' };
        return 'now';
      case 'infix':
        return `(${render(node.left)} ${node.op} ${render(node.right)})`;
      case 'not':
        return `!(${render(node.value)})`;
      case 'conditional':
        conditional = true;
        return `(${render(node.condition)} ? ${render(node.whenTrue)} : ${render(node.whenFalse)})`;
      case 'minorUnits':
        return `int(cnyExact(${render(node.value)}).minorUnits)`;
      case 'hasAny':
        return `size(${alias(node.owner, true)}) > 0`;
      case 'anyEqual':
        return `${fieldAlias(node.field, true)}.exists(item, item.${node.field.attribute.name} == ${render(node.value)})`;
      case 'exact':
        return `cnyExact(${render(node.value)})`;
      case 'math':
        return `${node.op}(${render(node.left)}, ${render(node.right)})`;
      case 'sum':
        return `cnySum(${fieldAlias(node.field, true)}.map(item, item.${node.field.attribute.name}))`;
      case 'unique':
        return `uniqueKeys(${fieldAlias(node.field, true)}.map(item, item.${node.field.attribute.name}))`;
      case 'sameCourse':
        return `sameKeys(${fieldAlias(node.field, true)}.map(item, item.${node.field.attribute.name}), ${render({ kind: 'field', field: node.expected })})`;
      case 'confirmed': {
        const source = fieldAlias(node.field, true);
        return `size(${source}) > 0 && ${source}.all(item, has(item.${node.field.attribute.name}))`;
      }
    }
  };
  const cel = render(expression);
  // Render and validate both branches before checking whether their inputs can be used.
  if (
    conditional
      ? !readsRuleInput(expression)
      : Object.keys(bindings).length === 0
  )
    reject(
      pos,
      'rule.constant',
      '规则必须读取已声明的业务字段，不能持久化固定结果。',
    );
  return { expression: cel, bindings };
}

function contextAt(pos: Position, owner: EntityAST) {
  return (
    ownerContextOf(owner) ??
    reject(pos, 'rule.context', '规则主体必须有所属上下文。')
  );
}

function derive(plan: PlanBuilder, call: Call, args: Value[]) {
  const [targetAt = call, valueAt = call] = call.args;
  const target = fieldAt(targetAt, args[0]);
  const type = target.attribute.valueType ?? 'dynamic';
  const result = expressionAt(valueAt, args[1], type);
  const label = `${target.owner.label}·${target.attribute.label}`;
  const lowered = lower(plan, valueAt, result, target);
  plan.createRule(origin(call), {
    type: 'rule',
    kind: 'derivation',
    label,
    description: label,
    contextRef: contextAt(call, target.owner),
    resultType: type,
    target: { entityRef: target.owner.id, attribute: target.attribute.name },
    ...lowered,
  });
  return { tag: 'effect' } as const;
}

function isRejectionGuard(kind: RuleAST['kind']): kind is GuardRuleKind {
  return ruleRejectionContract(kind) !== undefined;
}

function counterexamplesAt(
  pos: Position,
  value: Value | undefined,
  kind: RuleAST['kind'],
  subjectRef: string,
) {
  if (value === undefined) return;
  if (!isRejectionGuard(kind))
    reject(pos, 'rule.counterexamples.kind', '只有拒收守卫可以登记反例。');
  if (typeof value !== 'object' || value.tag !== 'list')
    reject(pos, 'rule.counterexamples', '请提供 Counterexample 引用列表。');
  const ids = new Set<string>();
  return value.items.map((item) => {
    if (typeof item !== 'object' || item.tag !== 'counterexample')
      reject(pos, 'rule.counterexamples', '请提供 Counterexample 引用。');
    if (item.subjectRef !== subjectRef)
      reject(
        pos,
        'rule.counterexample.subject',
        '反例步骤必须写入守卫的触发凭证。',
      );
    if (ids.has(item.example.id))
      reject(
        pos,
        'rule.counterexample.duplicate',
        `反例 ID ${item.example.id} 重复。`,
      );
    ids.add(item.example.id);
    return item.example;
  });
}

function requireRule(plan: PlanBuilder, call: Call, args: Value[]) {
  const [labelAt = call, optionsAt = call, predicateAt = call] = call.args;
  const label = text(labelAt, args[0]);
  const options = record(optionsAt, args[1], [
    'kind',
    'event',
    'subject',
    'request',
    'counterexamples',
  ]);
  const kind = options.get('kind');
  if (!isRuleKind(kind) || kind === 'derivation')
    reject(optionsAt, 'rule.kind', 'Require 需要明确的判定规则种类。');
  const subject = entityAt(optionsAt, options.get('subject'), 'evidence');
  const request = options.get('request');
  const event = RuleTriggerSchema.shape.event.safeParse(options.get('event'));
  if (!event.success)
    reject(optionsAt, 'rule.trigger', 'Require 需要明确的有效触发事件。');
  if (event.data === 'before_write' || event.data === 'on_write')
    reject(
      optionsAt,
      'rule.trigger',
      '凭证规则必须使用凭证触发事件，而非领域写入事件。',
    );
  if (
    (event.data === 'on_deadline' && !isFulfillmentRequest(subject)) ||
    (request !== undefined && !isFulfillmentConfirmation(subject))
  )
    reject(optionsAt, 'rule.trigger', '触发主体的凭证种类与事件不符。');
  const requestRef =
    request === undefined
      ? undefined
      : entityAt(optionsAt, request, 'evidence', 'fulfillment_request').id;
  const predicate = expressionAt(predicateAt, args[2], 'bool');
  const decision = {
    type: 'rule',
    label,
    description: label,
    contextRef: contextAt(call, subject),
    trigger: {
      event: event.data,
      subjectRef: subject.id,
      ...(requestRef !== undefined && { requestRef }),
    },
    resultType: 'bool',
    ...lower(
      plan,
      predicateAt,
      predicate,
      undefined,
      kind === 'breach' && event.data === 'on_deadline',
    ),
  } as const;
  const examples = counterexamplesAt(
    optionsAt,
    options.get('counterexamples'),
    kind,
    subject.id,
  );
  plan.createRule(
    origin(call),
    examples !== undefined && isRejectionGuard(kind)
      ? { ...decision, kind, counterexamples: examples }
      : { ...decision, kind },
  );
  return { tag: 'effect' } as const;
}

export function ruleBuiltin(
  plan: PlanBuilder,
  call: Call,
  args: Value[],
): Value {
  const [first, second, third] = args;
  const [firstAt = call, secondAt = call, thirdAt = call] = call.args;
  switch (call.name) {
    case 'Clock':
      return typed('timestamp', { kind: 'clock' });
    case 'Equal':
    case 'LessThan':
    case 'LessOrEqual':
    case 'GreaterThan':
    case 'GreaterOrEqual':
    case 'And':
    case 'Or': {
      const types: readonly ValueType[] =
        call.name === 'And' || call.name === 'Or'
          ? ['bool']
          : call.name === 'Equal'
            ? equalityTypes
            : orderedTypes;
      const l = expressionAt(firstAt, first);
      if (!types.includes(l.type))
        reject(
          firstAt,
          'rule.type',
          `${call.name} 需要 ${types.join(' 或 ')} 表达式。`,
        );
      const r = expressionAt(secondAt, second, l.type);
      return typed('bool', {
        kind: 'infix',
        op: comparisonOperators[call.name],
        left: l.expression,
        right: r.expression,
      });
    }
    case 'Not':
      return typed('bool', {
        kind: 'not',
        value: expressionAt(firstAt, first, 'bool').expression,
      });
    case 'If': {
      const condition = expressionAt(firstAt, first, 'bool');
      const whenTrue = expressionAt(secondAt, second);
      if (whenTrue.type === 'dynamic')
        reject(
          secondAt,
          'rule.type',
          'If 的两个分支必须有同一明确类型，不能使用 dynamic。',
        );
      const whenFalse = expressionAt(thirdAt, third, whenTrue.type);
      return typed(whenTrue.type, {
        kind: 'conditional',
        condition: condition.expression,
        whenTrue: exactMoneyField(whenTrue),
        whenFalse: exactMoneyField(whenFalse),
      });
    }
    case 'MinorUnits':
      return typed('int', {
        kind: 'minorUnits',
        value: expressionAt(firstAt, first, 'money').expression,
      });
    case 'Multiply': {
      const left = intOrMoney(firstAt, first);
      const right =
        left.type === 'int'
          ? intOrMoney(secondAt, second)
          : expressionAt(secondAt, second, 'int');
      return left.type === 'money' || right.type === 'money'
        ? typed('money', {
            kind: 'math',
            op: 'cnyMultiply',
            left: left.expression,
            right: right.expression,
          })
        : typed('int', {
            kind: 'infix',
            op: '*',
            left: left.expression,
            right: right.expression,
          });
    }
    case 'Divide': {
      const left = intOrMoney(firstAt, first);
      const right = expressionAt(secondAt, second, 'int');
      return typed(left.type, {
        kind: 'math',
        op: left.type === 'int' ? 'intDivide' : 'cnyDivide',
        left: left.expression,
        right: right.expression,
      });
    }
    case 'HasAny':
      return typed('bool', {
        kind: 'hasAny',
        owner: collectionAt(firstAt, first),
      });
    case 'AnyEqual': {
      const owner = collectionAt(firstAt, first);
      const field = selectField(
        secondAt,
        owner,
        text(secondAt, second),
        equalityTypes,
        'key-or-label',
      );
      const expected = expressionAt(thirdAt, third, field.attribute.valueType);
      return typed('bool', {
        kind: 'anyEqual',
        field,
        value: expected.expression,
      });
    }
    case 'Collection':
      return {
        tag: 'collection',
        definition: entityAt(firstAt, first, 'evidence'),
      };
    case 'Percentage':
      return moneyMath(call, 'cnyPercentage', first, second);
    case 'Min':
      return moneyMath(call, 'cnyMin', first, second);
    case 'ChangeRule': {
      if (typeof first !== 'object' || first.tag !== 'rule')
        reject(firstAt, 'type.rule', '需要 FindRule 定位的已有规则。');
      const rule = plan.requireRule(origin(firstAt), first.id);
      const target = rule.kind === 'derivation' ? rule.target : undefined;
      const owner = plan.resolve(
        origin(firstAt),
        rule.kind === 'derivation'
          ? rule.target.entityRef
          : rule.trigger.subjectRef,
      );
      const targetField =
        target &&
        selectField(firstAt, owner, target.attribute, [rule.resultType]);
      const options =
        typeof second === 'object' && second.tag === 'record'
          ? record(secondAt, second, ['predicate', 'counterexamples'])
          : undefined;
      const predicate = options ? options.get('predicate') : second;
      const examples = counterexamplesAt(
        secondAt,
        options?.get('counterexamples'),
        rule.kind,
        owner.id,
      );
      if (predicate === undefined) {
        if (examples === undefined)
          reject(
            secondAt,
            'rule.change.empty',
            '请指定新判定表达式或拒收反例。',
          );
        plan.changeRule(origin(call), rule.id, { counterexamples: examples });
      } else {
        const result = expressionAt(secondAt, predicate, rule.resultType);
        const lowered = lower(
          plan,
          secondAt,
          result,
          targetField,
          rule.kind === 'breach' && rule.trigger.event === 'on_deadline',
        );
        plan.changeRule(origin(call), rule.id, {
          ...lowered,
          ...(examples !== undefined && { counterexamples: examples }),
        });
      }
      return { tag: 'effect' };
    }
    case 'Derive':
      return derive(plan, call, args);
    case 'Require':
      return requireRule(plan, call, args);
    case 'Sum':
    case 'Unique': {
      const owner = collectionAt(firstAt, first);
      const sum = call.name === 'Sum';
      const field = selectField(
        secondAt,
        owner,
        text(secondAt, second),
        sum ? ['money'] : ['string', 'id'],
        'key-or-label',
      );
      return sum
        ? typed('money', { kind: 'sum', field })
        : typed('bool', { kind: 'unique', field });
    }
    case 'SameCourse': {
      const owner = collectionAt(firstAt, first);
      const types = ['string', 'id'] as const;
      const expected =
        typeof second === 'object' && second.tag === 'entity'
          ? selectField(
              secondAt,
              entityAt(secondAt, second, 'evidence'),
              'course',
              types,
            )
          : fieldAt(secondAt, second);
      if (!types.some((type) => type === expected.attribute.valueType))
        reject(
          secondAt,
          'rule.course',
          '课程身份须由 ID 或稳定文本字段给出，不使用课程显示名称。',
        );
      const field = selectField(firstAt, owner, expected.attribute.name, types);
      return typed('bool', { kind: 'sameCourse', field, expected });
    }
    case 'AllConfirmed': {
      const owner = collectionAt(firstAt, first);
      if (!isFulfillmentConfirmation(owner))
        reject(
          firstAt,
          'rule.confirmation',
          '只能检查履约确认集合，申请不能证明已确认。',
        );
      const field = selectField(firstAt, owner, 'confirmed_at', ['timestamp']);
      return typed('bool', { kind: 'confirmed', field });
    }
    default:
      return reject(call, 'builtin.unknown', `未知规则操作 ${call.name}。`);
  }
}
