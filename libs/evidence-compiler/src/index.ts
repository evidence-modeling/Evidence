import {
  parseProgram,
  type Diagnostic,
  type Expression,
  type Program,
} from '@evidence/language';
import {
  ContextKindSchema,
  RoleKindSchema,
  digestCanonicalJson,
  type DomainModelDocument,
  type EntityAST,
} from '@evidence/schema';
import type {
  ChangePlan,
  ModelVersion,
  PlanScope,
} from '@evidence/model-core/change-plan';
import { CompileError, PlanBuilder, reject } from './plan.js';
import {
  arithmetic,
  entityAt,
  fieldName,
  measure,
  record,
  text,
  type Call,
  type Value,
} from './values.js';
import { contract, deadline, fulfillment, product } from './fulfillment.js';

export interface CompileScope extends PlanScope {
  /** Host-owned inspection results, never a UUID supplied by the program. */
  handles?: ReadonlyMap<
    string,
    { base: ModelVersion; modelId: string; subject: string; entityId: string }
  >;
  subject?: string;
}
export interface CompileRequest {
  program: Program;
  model: DomainModelDocument;
  base: ModelVersion;
  scope: CompileScope;
}
export type CompileResult =
  | { status: 'ready'; plan: ChangePlan }
  | { status: 'invalid'; diagnostics: Diagnostic[] }
  | { status: 'needs_facts'; questions: Diagnostic[] };

const arities = new Map<string, number>([
  ['Text', 0],
  ['Timestamp', 0],
  ['MoneyType', 1],
  ['CNY', 1],
  ['Hours', 1],
  ['Minutes', 1],
  ['FindParty', 1],
  ['FindContext', 1],
  ['FindRole', 2],
  ['Ref', 1],
  ['Party', 2],
  ['Person', 2],
  ['Product', 2],
  ['Context', 2],
  ['Role', 3],
  ['Change', 2],
  ['Assign', 2],
  ['Represent', 3],
  ['Reference', 2],
  ['Sign', 2],
  ['Contract', 3],
  ['Request', 3],
  ['Confirmation', 3],
  ['Deadline', 2],
]);

function builtin(
  plan: PlanBuilder,
  scope: CompileScope,
  call: Call,
  args: Value[],
): Value {
  const [a, b, c] = args;
  const ref = (entity: EntityAST): Value => ({ tag: 'entity', entity });
  const effect: Value = { tag: 'effect' };
  switch (call.name) {
    case 'CNY':
    case 'Hours':
    case 'Minutes':
      return measure(call, a);
    case 'Text':
      return { tag: 'type', type: 'string' };
    case 'Timestamp':
      return { tag: 'type', type: 'timestamp' };
    case 'MoneyType':
      if (a !== 'CNY') reject(call, 'money.currency', '仅支持 CNY。');
      return { tag: 'type', type: 'money' };
    case 'FindContext':
      return ref(plan.find(call.args[0], 'context', text(call, a)));
    case 'FindParty':
      return ref(
        plan.find(
          call.args[0],
          'participant',
          text(call, a),
          undefined,
          'party',
        ),
      );
    case 'FindRole':
      return ref(
        plan.find(
          call.args[1],
          'role',
          text(call, b),
          entityAt(call.args[0], a, 'context').id,
        ),
      );
    case 'Ref': {
      const handle = scope.handles?.get(text(call, a));
      if (
        !handle ||
        !scope.subject ||
        handle.subject !== scope.subject ||
        handle.modelId !== plan.model.manifest.id ||
        handle.base.digest !== plan.base.digest ||
        handle.base.revision !== plan.base.revision
      )
        reject(call, 'reference.invalid', '引用无效、过期或不属于本次授权。');
      return ref(plan.resolve(call, handle.entityId));
    }
    case 'Context': {
      const kind = ContextKindSchema.safeParse(
        record(call, b, ['kind']).get('kind'),
      );
      if (!kind.success)
        reject(
          call,
          'context.kind',
          '请指定有效的上下文类型。',
          ContextKindSchema.options,
        );
      return ref(
        plan.create(call, text(call, a), {
          category: 'context',
          kind: kind.data,
        }),
      );
    }
    case 'Party':
    case 'Person':
    case 'Product': {
      const fields = record(
        call,
        b,
        call.name === 'Product' ? ['domain', 'price'] : ['domain'],
      );
      const contextRef = entityAt(
        call,
        fields.get('domain'),
        'context',
        'domain',
      ).id;
      const label = text(call, a);
      return ref(
        call.name === 'Product'
          ? product(plan, call, label, contextRef, fields.get('price'))
          : plan.create(call, label, {
              category: 'participant',
              kind: 'party',
              contextRef,
            }),
      );
    }
    case 'Role': {
      const kind = RoleKindSchema.safeParse(
        record(call, c, ['kind']).get('kind'),
      );
      if (!kind.success)
        reject(
          call,
          'role.kind',
          '请指定有效的角色类型。',
          RoleKindSchema.options,
        );
      return ref(
        plan.create(call, text(call, b), {
          category: 'role',
          kind: kind.data,
          contextRef: entityAt(call.args[0], a, 'context').id,
        }),
      );
    }
    case 'Change':
      return ref(
        plan.rename(
          call,
          entityAt(call, a),
          text(call, record(call, b, ['label']).get('label')),
        ),
      );
    case 'Assign':
    case 'Reference':
    case 'Sign': {
      plan.link(
        call,
        call.name === 'Assign'
          ? 'plays_role'
          : call.name === 'Sign'
            ? 'signs'
            : 'references',
        entityAt(call.args[0], a),
        entityAt(call.args[1], b),
      );
      return effect;
    }
    case 'Represent':
      plan.represent(
        call,
        entityAt(call.args[0], a, 'participant', 'party'),
        entityAt(call.args[1], b, 'participant', 'party'),
        entityAt(call.args[2], c, 'role', 'party'),
      );
      return effect;
    case 'Contract':
      return ref(
        contract(
          plan,
          call,
          text(call, b),
          entityAt(call.args[0], a, 'context', 'contract'),
          c,
        ),
      );
    case 'Request':
    case 'Confirmation':
      return ref(
        fulfillment(
          plan,
          call,
          text(call, b),
          entityAt(call.args[0], a, 'evidence'),
          record(call, c),
          call.name === 'Request',
        ),
      );
    case 'Deadline':
      deadline(
        plan,
        call,
        entityAt(call.args[0], a, 'evidence', 'fulfillment_request'),
        record(call, b, ['after', 'within']),
      );
      return effect;
    default:
      return reject(call, 'builtin.unknown', `未知内置操作 ${call.name}。`);
  }
}

export function compile({
  model,
  base,
  scope,
  program,
}: CompileRequest): CompileResult {
  const locals = new Map<string, Value>();
  const plan = new PlanBuilder(model, base, scope);
  function evaluate(expr: Expression): Value {
    switch (expr.kind) {
      case 'literal':
        return expr.value;
      case 'identifier':
      case 'field': {
        const root = locals.get(expr.name);
        if (root === undefined)
          reject(expr, 'name.unknown', `未定义变量 ${expr.name}。`);
        if (expr.kind === 'identifier')
          return typeof root === 'object' && root.tag === 'entity'
            ? { tag: 'entity', entity: plan.resolve(expr, root.entity.id) }
            : root;
        let value: Value = root;
        for (const segment of expr.path) {
          if (typeof value === 'object' && value.tag === 'record') {
            const field: Value | undefined = value.fields.get(segment);
            if (field === undefined)
              reject(expr, 'field.unknown', `不存在字段 ${segment}。`);
            value = field;
          } else {
            const owner = entityAt(expr, value);
            const name = fieldName(expr, segment);
            const attribute = owner.attributes?.find((a) => a.name === name);
            if (!attribute)
              reject(
                expr,
                'field.unknown',
                `「${owner.label}」没有属性 ${segment}。`,
                owner.attributes?.map((a) => a.name),
              );
            value = { tag: 'field', owner, attribute };
          }
        }
        return value;
      }
      case 'list':
        return { tag: 'list', items: expr.items.map(evaluate) };
      case 'record':
        return {
          tag: 'record',
          fields: new Map(expr.fields.map((f) => [f.name, evaluate(f.value)])),
        };
      case 'binary':
        return arithmetic(
          expr,
          expr.op,
          evaluate(expr.left),
          evaluate(expr.right),
        );
      case 'call': {
        const arity = arities.get(expr.name);
        if (arity === undefined)
          reject(expr, 'builtin.unknown', `未知内置操作 ${expr.name}。`);
        if (expr.args.length !== arity)
          reject(expr, 'builtin.arity', `${expr.name} 需要 ${arity} 个参数。`);
        return builtin(plan, scope, expr, expr.args.map(evaluate));
      }
    }
  }
  try {
    if (base.digest !== digestCanonicalJson(model))
      reject({ line: 1, column: 1 }, 'base.stale', '模型已改变，请重新读取。');
    for (const statement of program.statements) {
      if (statement.name && arities.has(statement.name))
        reject(statement, 'name.reserved', '局部变量不能遮蔽内置操作。');
      const value = evaluate(statement.expression);
      if (statement.name) {
        if (typeof value === 'object' && value.tag === 'effect')
          reject(statement, 'type.effect', '该操作不返回业务对象。');
        locals.set(statement.name, value);
      }
    }
    return { status: 'ready', plan: plan.finish() };
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    return error.needsFacts
      ? { status: 'needs_facts', questions: [error.diagnostic] }
      : { status: 'invalid', diagnostics: [error.diagnostic] };
  }
}

export function compileSource(
  source: string,
  request: Omit<CompileRequest, 'program'>,
): CompileResult {
  const parsed = parseProgram(source);
  return parsed.status === 'parsed'
    ? compile({ ...request, program: parsed.program })
    : parsed;
}
