import type { DomainModelDocument, RuleAST } from '@evidence/schema';

import { createCelEnvironment } from '../engine/environment.js';
import { CEL_TYPE_NAMES } from '../values/codec.js';

export function analyzeRule(
  model: Pick<DomainModelDocument, 'entities'>,
  rule: Pick<RuleAST, 'bindings' | 'expression' | 'resultType' | 'trigger'>,
): string | undefined {
  const env = createCelEnvironment({ homogeneousAggregateLiterals: false });
  const { trigger } = rule;
  const resourceWrite =
    trigger !== undefined &&
    trigger.event !== 'on_deadline' &&
    model.entities.some(
      ({ id, category }) =>
        id === trigger.subjectRef && category === 'participant',
    );
  const entityTypes = new Map<string, string>();
  try {
    if (resourceWrite)
      for (const key of ['previous', 'next', 'operation'])
        if (!Object.hasOwn(rule.bindings, key))
          env.registerVariable(key, key === 'operation' ? 'string' : 'dyn');
    for (const [alias, binding] of Object.entries(rule.bindings)) {
      if (resourceWrite && 'ref' in binding) {
        env.registerVariable(
          alias,
          binding.cardinality === 'many' ? 'list<dyn>' : 'dyn',
        );
        continue;
      }
      if ('type' in binding) {
        env.registerVariable(alias, CEL_TYPE_NAMES[binding.type]);
        continue;
      }
      let name = entityTypes.get(binding.ref);
      if (!name) {
        const entity = model.entities.find(({ id }) => id === binding.ref);
        if (!entity) return `Unknown entity '${binding.ref}' for '${alias}'.`;
        name = `fm.Entity${entityTypes.size}`;
        const fields = Object.fromEntries(
          (entity.attributes ?? []).map((attribute) => [
            attribute.name,
            CEL_TYPE_NAMES[attribute.valueType ?? 'dynamic'],
          ]),
        );
        env.registerType(name, { ctor: class {}, fields });
        env.registerOperator(`string in ${name}: bool`, (key, record) =>
          Object.hasOwn(record, key),
        );
        env.registerOperator(`${name} == null: bool`, (a, b) => a === b);
        entityTypes.set(binding.ref, name);
      }
      env.registerVariable(
        alias,
        binding.cardinality === 'many' ? `list<${name}>` : name,
      );
    }
    const checked = env.check(rule.expression);
    if (!checked.valid)
      return checked.error?.message ?? 'Invalid CEL expression.';
    const actual = checked.type?.split('<')[0];
    const expected = CEL_TYPE_NAMES[rule.resultType];
    if (actual === expected || actual === 'dyn' || expected === 'dyn') return;
    if (expected === 'double' && (actual === 'int' || actual === 'uint'))
      return;
    if (expected === 'map' && actual?.startsWith('fm.Entity')) return;
    return `CEL returns ${checked.type}, expected ${rule.resultType}.`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
