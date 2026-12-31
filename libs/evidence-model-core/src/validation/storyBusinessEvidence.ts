import { storyExecutionPlans } from '../story/executionPlan.js';
import { nearestSourceFact } from '../trace/storyLocations.js';
import { equalJsonData, type DomainModelDocument } from '@evidence/schema';
import { quantitativeKeyDataKind } from '../keyData/quantitativeKeyData.js';

/** Validate modeled quantitative sources using the causal receipts in the rehearsal. */
export function storyBusinessEvidenceErrors(
  model: DomainModelDocument,
): string[] {
  const entities = new Map(model.entities.map((entity) => [entity.id, entity]));
  return storyExecutionPlans(model).flatMap((plan) => {
    if (!plan.authored || plan.narrativeOnly || plan.diagnostics.length)
      return [];
    const facts = new Map<
      string,
      {
        entityRef: string;
        values: Readonly<Record<string, unknown>>;
        causes: readonly string[];
      }
    >();
    for (const fixture of plan.graph?.fixtures ?? []) {
      facts.set(fixture.ref, {
        entityRef: fixture.workObjectRef,
        values: fixture.values,
        causes: [
          ...fixture.dependsOn,
          ...Object.values(fixture.pathParameters ?? {}).map(
            ({ stepRef }) => stepRef,
          ),
        ],
      });
    }
    return plan.rows.flatMap((row) => {
      const { ref, step, entityRef, dependencies: causes } = row;
      if (row.output?.cardinality !== 'one') return [];
      const values =
        row.issue?.values ?? ('values' in step ? step.values : undefined) ?? {};
      facts.set(ref, { entityRef, values, causes });
      if ('operation' in step && step.operation !== 'issue') return [];
      if (
        'workObjectRef' in step &&
        step.origin !== 'local' &&
        !step.callStack?.length
      )
        return [];
      const location =
        plan.source.type === 'business_story' ? row.instanceId : ref;
      const fields = entities.get(entityRef)?.attributes ?? [];
      const references = fields.filter(
        (field) =>
          field.source?.kind === 'reference' && quantitativeKeyDataKind(field),
      );
      if (!references.length) return [];
      return references.flatMap(({ name, label, source }) => {
        if (source?.kind !== 'reference') return [];
        const provider = nearestSourceFact(
          source.entityRef,
          causes,
          (id) => facts.get(id),
          (fact) => fact.causes,
        );
        if (provider === null)
          return [
            `${location}: 多份前置原件可提供「${label}」，请明确引用哪一份。`,
          ];
        if (
          !provider ||
          !Object.hasOwn(values, name) ||
          !Object.hasOwn(provider.values, source.attribute) ||
          equalJsonData(provider.values[source.attribute], values[name])
        )
          return [];
        return [`${location}: 「${label}」和用于核对的前置单据数值不一致。`];
      });
    });
  });
}
