import { type DomainModelDocument, equalJsonData } from '@evidence/schema';
import { isEvidenceCreation, selectStoryPlans } from '@evidence/model-core';
import {
  evaluateScenario,
  type ScenarioEvaluation,
} from '../scenario/scenarioStudio.js';

export function derivationDiagnostics(model: DomainModelDocument) {
  const targets = new Map(
    model.rules.flatMap((rule) =>
      rule.kind === 'derivation' && rule.target
        ? [[rule.id, rule.target] as const]
        : [],
    ),
  );
  const entities = new Set(
    [...targets.values()].map((target) => target.entityRef),
  );
  return selectStoryPlans(model).flatMap((plan) => {
    const story = plan.source;
    const steps = new Map(
      plan.rows.flatMap((row) => {
        const { step } = row;
        if (
          !entities.has(row.entityRef) ||
          ('operation' in step && !isEvidenceCreation(step))
        )
          return [];
        return [[row.ref, { row, sample: row.lineage ?? step }] as const];
      }),
    );
    if (!steps.size) return [];
    let evaluations: readonly ScenarioEvaluation[];
    try {
      evaluations = evaluateScenario(model, story.id);
    } catch {
      return [];
    }
    return evaluations.flatMap((evaluation) => {
      const found = steps.get(evaluation.ref);
      if (!found) return [];
      const { row, sample: step } = found;
      return evaluation.rules.flatMap((result) => {
        const target = targets.get(result.ruleRef);
        if (!target) return [];
        const name = target.attribute;
        const expected = [
          step.values?.[name],
          step.expect?.[`$.${name}`],
          step.expect?.[`$[${JSON.stringify(name)}]`],
        ];
        if (
          !result.error &&
          expected.every(
            (value) =>
              value === undefined || equalJsonData(value, result.value),
          )
        )
          return [];
        const summary = result.error
          ? `无法计算派生字段 ${name}（${result.ruleRef}）：${result.error}`
          : `字段 ${name} 的故事预期与规则 ${result.ruleRef} 的计算结果 ${JSON.stringify(result.value)} 不一致。`;
        return [
          {
            story,
            stepId: row.storyId === story.id ? row.stepId : row.alias,
            reason: 'rule_or_schema_invalid' as const,
            summary,
            key: JSON.stringify([
              row.instanceId,
              result.ruleRef,
              name,
              result.error ?? 'mismatch',
            ]),
          },
        ];
      });
    });
  });
}
