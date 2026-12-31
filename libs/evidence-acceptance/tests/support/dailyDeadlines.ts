import type { DomainModelDocument } from '@evidence/schema';

export function modelDailyDeadlines(model: DomainModelDocument) {
  for (const entity of model.entities) {
    const deadline = entity.attributes?.find((a) => a.timeRole === 'deadline');
    if (
      entity.category !== 'evidence' ||
      !entity.contextRef ||
      !deadline ||
      deadline.derivedByRuleRef
    )
      continue;
    deadline.derivedByRuleRef = `rule.${entity.key}-deadline`;
    for (const { scenes } of model.stories)
      for (const { steps } of scenes)
        for (const step of steps) {
          if (
            step.kind !== 'operation' ||
            step.objectRef !== entity.id ||
            !('values' in step) ||
            !step.values ||
            !(deadline.name in step.values)
          )
            continue;
          step.expect = {
            ...step.expect,
            ['$.' + deadline.name]: step.values[deadline.name],
          };
          delete step.values[deadline.name];
        }
    model.rules.push({
      type: 'rule',
      kind: 'derivation',
      id: deadline.derivedByRuleRef,
      label: '截止时间',
      description: '发出后 24 小时截止',
      contextRef: entity.contextRef,
      bindings: { now: { type: 'timestamp' } },
      expression: 'now + duration("24h")',
      target: { entityRef: entity.id, attribute: deadline.name },
      resultType: 'timestamp',
    });
  }
}
