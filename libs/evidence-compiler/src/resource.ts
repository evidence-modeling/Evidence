import type { PlanBuilder } from '@evidence/model-core/planning';
import type { AttributeAST, EntityAST } from '@evidence/schema';
import { origin, reject } from './diagnostics.js';
import { fields } from './fulfillment.js';
import { entityAt, record, type Call, type Value } from './values.js';

function writeRoles(call: Call, value: Value) {
  if (typeof value !== 'object' || value.tag !== 'list' || !value.items.length)
    reject(
      call,
      'resource.roles',
      '请列出可写入的角色；只读资源请省略 roles。',
    );
  const refs = value.items.map(
    (role) => entityAt(call, role, 'role', 'party').id,
  );
  if (new Set(refs).size !== refs.length)
    reject(call, 'resource.roles', '资源的写入角色不能重复。');
  return refs;
}

function attributes(call: Call, value: Value): AttributeAST[] {
  const names = new Set<string>();
  return fields(call, record(call, value)).map(
    ({ name, label = name, meaning = label, type, source }) => {
      if (source)
        reject(
          call,
          'type.field',
          'CapabilityOutput 只提供凭证字段值。领域资源由获授权的当事方通过 Create 或 Update 写入，不能靠计算结果自动开通。',
        );
      if (name === 'id' && type !== 'id')
        reject(call, 'field.identity', '资源的 id 属性必须使用 Id()。');
      if (names.has(name))
        reject(call, 'field.duplicate', `资源属性 ${name} 重复。`);
      names.add(name);
      return { name, label, meaning, valueType: type, required: true };
    },
  );
}

export function resource(
  plan: PlanBuilder,
  call: Call,
  label: string,
  b: Value | undefined,
): EntityAST {
  const options = record(call, b, ['domain', 'roles', 'fields', 'parent']);
  const domain = entityAt(call, options.get('domain'), 'context', 'domain');
  const roles = options.get('roles');
  const declared = options.get('fields');
  const parent = options.get('parent');
  return plan.create(
    origin(call),
    label,
    {
      category: 'participant',
      kind: 'thing',
      contextRef: domain.id,
      ...(roles !== undefined && { roleRefs: writeRoles(call, roles) }),
      ...(declared !== undefined && { attributes: attributes(call, declared) }),
    },
    parent === undefined ? undefined : entityAt(call, parent, 'participant').id,
  );
}
