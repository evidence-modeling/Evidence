import {
  parseProgram,
  type Diagnostic,
  type Expression,
  type Program,
} from '@evidence/language';
import {
  ContextKindSchema,
  RelationshipKindSchema,
  RoleKindSchema,
  type DomainModelDocument,
  type EntityAST,
} from '@evidence/schema';
import type {
  AuthoringPlan,
  ModelVersion,
} from '@evidence/model-core/change-plan';
import {
  createPlanBuilder,
  PlanBuildError,
  type PlanningScope,
  type PlanBuilder,
} from '@evidence/model-core/planning';
import { origin, reject, diagnosticOf } from './diagnostics.js';
import {
  entityAt,
  fieldName,
  measure,
  record,
  text,
  type Call,
  type Value,
} from './values.js';
import {
  channel,
  contract,
  deadline,
  declareFields,
  deliveryOf,
  fulfillment,
  product,
  referenceOutcome,
  supportingEvidence,
} from './fulfillment.js';
import { Composition, compositionArity } from './composition.js';
import { resource, resourceAccess } from './resource.js';
import {
  capabilities,
  capabilityOutput,
  type CapabilityBudget,
} from './capabilities.js';
import { ruleArities, ruleArithmetic, ruleBuiltin } from './rules.js';

export interface CompileHandle {
  kind: 'entity' | 'story';
  key: string;
  base: ModelVersion;
  modelId: string;
  subject: string;
}

export interface CompileScope extends PlanningScope {
  handles?: ReadonlyMap<string, CompileHandle>;
  subject?: string;
}
export interface CompileRequest {
  program: Program;
  model: DomainModelDocument;
  base: ModelVersion;
  scope: CompileScope;
}
export type CompileResult =
  | { status: 'ready'; plan: AuthoringPlan }
  | { status: 'invalid'; diagnostics: Diagnostic[] }
  | { status: 'needs_facts'; questions: Diagnostic[] };

const arities = new Map<string, number>([
  ['Text', 0],
  ['Timestamp', 0],
  ['Integer', 0],
  ['Bool', 0],
  ['Id', 0],
  ['Key', 1],
  ['MoneyType', 1],
  ['CNY', 1],
  ['Hours', 1],
  ['Minutes', 1],
  ['FindParty', 1],
  ['FindProduct', 1],
  ['FindContext', 1],
  ['FindRole', 2],
  ['FindEvidence', 2],
  ['FindLink', 3],
  ['FindRule', 2],
  ['Ref', 1],
  ['Party', 2],
  ['Person', 2],
  ['Product', 2],
  ['Resource', 2],
  ['Context', 2],
  ['Role', 3],
  ['CapabilityOutput', 3],
  ['Change', 2],
  ['Assign', 2],
  ['Represent', 3],
  ['RevokeRepresentation', 3],
  ['Remove', 1],
  ['Reference', 2],
  ['Sign', 2],
  ['Contract', 3],
  ['Channel', 3],
  ['DeclareFields', 2],
  ['SupportingEvidence', 3],
  ['Request', 3],
  ['Confirmation', 3],
  ['Deadline', 2],
]);

function builtin(
  plan: PlanBuilder,
  call: Call,
  args: Value[],
  capabilityBudget: CapabilityBudget,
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
    case 'Integer':
      return { tag: 'type', type: 'int' };
    case 'Bool':
      return { tag: 'type', type: 'bool' };
    case 'Id':
      return { tag: 'type', type: 'id' };
    case 'Key':
      return entityAt(call, a).key;
    case 'MoneyType':
      if (a !== 'CNY') reject(call, 'money.currency', '仅支持 CNY。');
      return { tag: 'type', type: 'money' };
    case 'FindContext':
      return ref(plan.find(origin(call.args[0]), 'context', text(call, a)));
    case 'FindParty':
      return ref(
        plan.find(
          origin(call.args[0]),
          'participant',
          text(call, a),
          undefined,
          'party',
        ),
      );
    case 'FindProduct':
      return ref(
        plan.find(
          origin(call.args[0]),
          'participant',
          text(call, a),
          undefined,
          'thing',
        ),
      );
    case 'FindRole':
    case 'FindEvidence':
      return ref(
        plan.find(
          origin(call.args[1]),
          call.name === 'FindRole' ? 'role' : 'evidence',
          text(call, b),
          entityAt(call.args[0], a, 'context').id,
        ),
      );
    case 'FindLink': {
      const kind = RelationshipKindSchema.safeParse(a);
      if (!kind.success)
        reject(call.args[0], 'relationship.kind', '需要有效的关系类型。');
      return {
        tag: 'relationship',
        id: plan.findLink(
          origin(call),
          kind.data,
          entityAt(call.args[1], b),
          entityAt(call.args[2], c),
        ).id,
      };
    }
    case 'FindRule':
      return {
        tag: 'rule',
        id: plan.findRule(
          origin(call),
          entityAt(call.args[0], a, 'context').id,
          text(call.args[1], b),
        ).id,
      };
    case 'Remove': {
      if (
        typeof a === 'object' &&
        (a.tag === 'relationship' || a.tag === 'rule')
      ) {
        plan.remove(origin(call), a.tag, a.id);
        return effect;
      }
      plan.remove(origin(call), 'entity', entityAt(call.args[0], a).id);
      return effect;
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
        plan.createContext(origin(call), {
          label: text(call, a),
          kind: kind.data,
        }),
      );
    }
    case 'Resource':
      return ref(resource(plan, call, text(call, a), b));
    case 'Party':
    case 'Person':
    case 'Product': {
      const fields = record(
        call,
        b,
        call.name === 'Product' ? ['domain', 'price', 'access'] : ['domain'],
      );
      const domain = entityAt(call, fields.get('domain'), 'context', 'domain');
      const label = text(call, a);
      return ref(
        call.name === 'Product'
          ? product(
              plan,
              call,
              label,
              domain,
              fields.get('price'),
              resourceAccess(call, fields.get('access')),
            )
          : plan.createParty(origin(call), { label, domain }),
      );
    }
    case 'Role': {
      const options = record(call.args[2], c, ['kind', 'capabilities']);
      const kind = RoleKindSchema.safeParse(options.get('kind'));
      if (!kind.success)
        reject(
          call,
          'role.kind',
          '请指定有效的角色类型。',
          RoleKindSchema.options,
        );
      return ref(
        plan.createRole(origin(call), {
          label: text(call, b),
          kind: kind.data,
          context: entityAt(call.args[0], a, 'context'),
          capabilities: options.has('capabilities')
            ? capabilities(
                call.args[2],
                options.get('capabilities'),
                capabilityBudget,
              )
            : undefined,
        }),
      );
    }
    case 'CapabilityOutput':
      return capabilityOutput(plan, call, a, b, c);
    case 'Change': {
      const entity = entityAt(call, a);
      const options = record(call, b, ['label', 'access', 'delivery']);
      if (options.size !== 1)
        reject(
          call,
          'change.field',
          '每条 Change 只修改一项：label、access 或 delivery。',
        );
      const access = options.get('access');
      if (access !== undefined)
        return ref(
          plan.changePolicy(origin(call), entity.id, {
            access: access === false ? null : resourceAccess(call, access)!,
          }),
        );
      const delivery = options.get('delivery');
      if (delivery !== undefined)
        return ref(
          plan.changePolicy(origin(call), entity.id, {
            delivery: delivery === false ? null : deliveryOf(call, delivery),
          }),
        );
      return ref(
        plan.rename(origin(call), entity, text(call, options.get('label'))),
      );
    }
    case 'Assign':
    case 'Reference':
    case 'Sign': {
      if (call.name === 'Reference' && c !== undefined) {
        referenceOutcome(
          plan,
          call,
          a,
          entityAt(call.args[1], b, 'evidence', 'fulfillment_request'),
          c,
        );
        return effect;
      }
      const source = entityAt(call.args[0], a),
        target = entityAt(call.args[1], b);
      if (call.name === 'Assign') plan.assign(origin(call), source, target);
      else
        plan.link(
          origin(call),
          call.name === 'Sign' ? 'signs' : 'references',
          source,
          target,
        );
      return effect;
    }
    case 'Represent':
    case 'RevokeRepresentation': {
      const representative = entityAt(call.args[0], a, 'participant', 'party');
      const principal = entityAt(call.args[1], b, 'participant', 'party');
      const role = entityAt(call.args[2], c, 'role', 'party');
      if (call.name === 'Represent')
        plan.represent(origin(call), representative, principal, role);
      else
        plan.revokeRepresentation(
          origin(call),
          representative,
          principal,
          role,
        );
      return effect;
    }
    case 'SupportingEvidence':
      return ref(
        supportingEvidence(
          plan,
          call,
          entityAt(call.args[0], a, 'evidence'),
          text(call.args[1], b),
          record(call.args[2], c),
        ),
      );
    case 'DeclareFields':
      return ref(
        declareFields(
          plan,
          call,
          entityAt(call.args[0], a, 'evidence'),
          record(call.args[1], b),
        ),
      );
    case 'Channel':
      return ref(
        channel(
          plan,
          call,
          text(call.args[1], b),
          entityAt(call.args[0], a, 'context', 'pre_contract'),
          record(call.args[2], c),
        ),
      );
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
  const capabilityBudget: CapabilityBudget = { fields: 0 };
  let plan: PlanBuilder;
  let composition: Composition | undefined;
  const arityOf = (name: string) =>
    arities.get(name) ?? compositionArity(name) ?? ruleArities.get(name);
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
            ? {
                tag: 'entity',
                entity: plan.resolve(origin(expr), root.entity.id),
              }
            : root;
        let value: Value = root;
        for (const segment of expr.path) {
          if (typeof value === 'object' && value.tag === 'record') {
            const field: Value | undefined = value.fields.get(segment);
            if (field === undefined)
              reject(expr, 'field.unknown', `不存在字段 ${segment}。`);
            value = field;
          } else {
            const composed = composition?.field(expr, value, segment);
            if (composed !== undefined) {
              value = composed;
              continue;
            }
            const owner = plan.resolve(origin(expr), entityAt(expr, value).id);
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
      case 'binary': {
        const left = evaluate(expr.left);
        const right = evaluate(expr.right);
        return ruleArithmetic(expr, left, right);
      }
      case 'call': {
        const arity = arityOf(expr.name);
        if (arity === undefined)
          reject(
            expr,
            'builtin.unknown',
            expr.name === 'Choose' ||
              expr.name === 'IfElse' ||
              expr.name === 'if'
              ? `不支持 ${expr.name}；条件选择只用 If(条件, 成立值, 不成立值)。`
              : `未知内置操作 ${expr.name}。`,
          );
        if (
          expr.args.length !== arity &&
          !(expr.name === 'Reference' && expr.args.length === 3) &&
          !(expr.name === 'Story' && expr.args.length === 1)
        )
          reject(
            expr,
            'builtin.arity',
            `${expr.name} 需要 ${expr.name === 'Reference' ? '2 或 3' : expr.name === 'Story' ? '1 或 2' : arity} 个参数。`,
          );
        const args = expr.args.map(evaluate);
        if (expr.name === 'Ref') {
          const handle = scope.handles?.get(text(expr, args[0]));
          if (
            !handle ||
            (handle.kind !== 'entity' && handle.kind !== 'story') ||
            !scope.subject ||
            handle.subject !== scope.subject ||
            handle.modelId !== model.manifest.id ||
            handle.base.digest !== base.digest ||
            handle.base.revision !== base.revision
          )
            reject(
              expr,
              'reference.invalid',
              '引用无效、过期或不属于本次授权。',
            );
          if (handle.kind === 'entity')
            return {
              tag: 'entity',
              entity: plan.resolve(origin(expr), handle.key),
            };
          return (composition ??= new Composition(plan, expr)).resolve(
            expr,
            handle.key,
          );
        }
        if (
          (expr.name === 'Remove' || expr.name === 'Change') &&
          typeof args[0] === 'object' &&
          args[0].tag === 'story'
        )
          return (composition ??= new Composition(plan, expr)).call(expr, args);
        if (arities.has(expr.name))
          return builtin(plan, expr, args, capabilityBudget);
        if (compositionArity(expr.name) !== undefined)
          return (composition ??= new Composition(plan, expr)).call(expr, args);
        return ruleBuiltin(plan, expr, args);
      }
    }
  }
  try {
    plan = createPlanBuilder({ model, base, scope });
    for (const statement of program.statements) {
      if (statement.name && arityOf(statement.name) !== undefined)
        reject(statement, 'name.reserved', '局部变量不能遮蔽内置操作。');
      const value = evaluate(statement.expression);
      if (statement.name) {
        if (typeof value === 'object' && value.tag === 'effect')
          reject(statement, 'type.effect', '该操作不返回业务对象。');
        locals.set(statement.name, value);
      }
    }

    return { status: 'ready', plan: plan.build() };
  } catch (error) {
    if (!(error instanceof PlanBuildError)) throw error;
    const diagnostic = diagnosticOf(error);
    return error.needsFacts
      ? { status: 'needs_facts', questions: [diagnostic] }
      : { status: 'invalid', diagnostics: [diagnostic] };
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
