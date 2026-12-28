import type { Position } from '@evidence/language';
import {
  isCapabilityRole,
  type CapabilityOperationAST,
} from '@evidence/schema';
import type { PlanBuilder } from '@evidence/model-core/planning';
import { origin, reject } from './diagnostics.js';
import {
  entityAt,
  fieldName,
  record,
  text,
  type Call,
  type Options,
  type Value,
} from './values.js';

const MAX_CAPABILITY_FIELDS = 512;
export interface CapabilityBudget {
  fields: number;
}

function uniqueName(pos: Position, names: Set<string>, key: string) {
  const name = fieldName(pos, key);
  if (names.has(name))
    reject(pos, 'role.capability.duplicate', `能力名称 ${name} 重复。`);
  names.add(name);
  return name;
}

function capabilityFields(
  pos: Position,
  definitions: Options,
): CapabilityOperationAST['inputs'] {
  const names = new Set<string>();
  const fields = [];
  for (const [key, definition] of definitions) {
    const options =
      typeof definition === 'object' && definition.tag === 'record'
        ? record(pos, definition, ['type', 'required'])
        : undefined;
    const type = options ? options.get('type') : definition;
    if (typeof type !== 'object' || type.tag !== 'type')
      reject(pos, 'type.field', `请为 ${key} 指定能力字段类型。`);
    const required = options?.get('required') ?? true;
    if (typeof required !== 'boolean')
      reject(pos, 'type.boolean', `能力字段 ${key} 的 required 须为布尔值。`);
    fields.push({
      name: uniqueName(pos, names, key),
      label: key,
      meaning: key,
      valueType: type.type,
      required,
    });
  }
  return fields;
}

export function capabilities(
  pos: Position,
  value: Value | undefined,
  budget: CapabilityBudget,
) {
  const operations = record(pos, value);
  if (!operations.size)
    reject(pos, 'capability.operations.empty', '请声明至少一个能力操作。');
  const names = new Set<string>();
  const result: CapabilityOperationAST[] = [];
  for (const [key, definition] of operations) {
    const name = uniqueName(pos, names, key);
    const options = record(pos, definition, [
      'label',
      'description',
      'inputs',
      'outputs',
    ]);
    const label = options.has('label') ? text(pos, options.get('label')) : key;
    const outputs = record(pos, options.get('outputs'));
    if (!outputs.size)
      reject(
        pos,
        'capability.outputs.empty',
        `操作 ${name} 须声明至少一个输出。`,
      );
    const inputs = options.has('inputs')
      ? record(pos, options.get('inputs'))
      : undefined;
    // Reusing one field record in multiple operations still expands it each time.
    budget.fields += outputs.size + (inputs?.size ?? 0);
    if (budget.fields > MAX_CAPABILITY_FIELDS)
      reject(
        pos,
        'limit.capability_fields',
        `能力输入与输出展开超过 ${MAX_CAPABILITY_FIELDS} 个字段，请分段建模。`,
      );
    result.push({
      name,
      label,
      description: options.has('description')
        ? text(pos, options.get('description'))
        : label,
      inputs: inputs ? capabilityFields(pos, inputs) : [],
      outputs: capabilityFields(pos, outputs),
      errors: [],
    });
  }
  return result;
}

export function capabilityOutput(
  plan: PlanBuilder,
  call: Call,
  roleValue: Value,
  operationValue: Value,
  outputValue: Value,
): Extract<Value, { tag: 'capability-output' }> {
  const [roleAt, operationAt, outputAt] = call.args;
  const role = plan.resolve(
    origin(roleAt),
    entityAt(roleAt, roleValue, 'role').id,
    'role',
  );
  if (!isCapabilityRole(role))
    reject(
      roleAt,
      'attribute.capabilitySource.role',
      '能力输出须来自领域或第三方角色。',
    );
  const operationName = fieldName(
    operationAt,
    text(operationAt, operationValue),
  );
  const operation = role.capabilities?.find(
    ({ name }) => name === operationName,
  );
  if (!operation)
    reject(
      operationAt,
      'attribute.capabilitySource.unresolved',
      `「${role.label}」未声明操作 ${operationName}。`,
      role.capabilities?.map(({ name }) => name),
    );
  const outputName = fieldName(outputAt, text(outputAt, outputValue));
  const output = operation.outputs.find(({ name }) => name === outputName);
  if (!output)
    reject(
      outputAt,
      'attribute.capabilitySource.unresolved',
      `操作 ${operation.name} 未声明输出 ${outputName}。`,
      operation.outputs.map(({ name }) => name),
    );
  return {
    tag: 'capability-output',
    type: output.valueType,
    source: {
      kind: 'capability-output',
      roleRef: role.id,
      operation: operation.name,
      output: output.name,
    },
  };
}
