import { resolveStory } from '../trace/storyResolver.js';
import { nearestSourceFact } from '../trace/storyLocations.js';
import { equalJsonData, type DomainModelDocument } from '@evidence/schema';
import { quantitativeKeyDataKind } from '../keyData/quantitativeKeyData.js';

/** Validate modeled quantitative sources using the causal receipts in the rehearsal. */
export function storyBusinessEvidenceErrors(
  model: DomainModelDocument,
): string[] {
  const entities = new Map(model.entities.map((entity) => [entity.id, entity]));
  return model.stories.flatMap((story) => {
    const { steps, fixtures } = resolveStory(model, story.id);
    const facts = new Map(
      [...fixtures, ...steps].map((item) => [
        item.ref,
        {
          entityRef: item.workObjectRef,
          values: item.values,
          causes: [
            ...('basedOn' in item ? item.basedOn : item.dependsOn),
            ...Object.values(item.pathParameters ?? {}).map(
              ({ stepRef }) => stepRef,
            ),
          ],
        },
      ]),
    );
    return steps.flatMap((step) => {
      const { ref } = step;
      if (step.origin !== 'local') return [];
      const fields = entities.get(step.workObjectRef)?.attributes ?? [];
      const references = fields.filter(
        (field) =>
          field.source?.kind === 'reference' && quantitativeKeyDataKind(field),
      );
      if (!references.length) return [];
      return references.flatMap(({ name, label, source }) => {
        if (source?.kind !== 'reference') return [];
        const provider = nearestSourceFact(
          source.entityRef,
          facts.get(ref)!.causes,
          (id) => facts.get(id),
          (fact) => fact.causes,
        );
        if (provider === null)
          return [`${ref}: 多份前置原件可提供「${label}」，请明确引用哪一份。`];
        if (
          !provider ||
          !Object.hasOwn(step.values, name) ||
          !Object.hasOwn(provider.values, source.attribute) ||
          equalJsonData(provider.values[source.attribute], step.values[name])
        )
          return [];
        return [`${ref}: 「${label}」和用于核对的前置单据数值不一致。`];
      });
    });
  });
}
