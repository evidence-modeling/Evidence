import type { DomainModelDocument } from '@evidence/schema';

export interface CompiledModelDocument {
  model: DomainModelDocument['manifest'];
  entities: DomainModelDocument['entities'];
  relationships: DomainModelDocument['relationships'];
  rules: DomainModelDocument['rules'];
  stories: DomainModelDocument['stories'];
  assumptions?: DomainModelDocument['assumptions'];
  disputes?: DomainModelDocument['disputes'];
}

const byId = <TItem extends { id: string }>(items: readonly TItem[]): TItem[] =>
  [...items].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );

export const compiledDocument = (
  model: DomainModelDocument,
): CompiledModelDocument => ({
  model: model.manifest,
  entities: byId(model.entities),
  relationships: byId(model.relationships),
  rules: byId(model.rules),
  stories: byId(model.stories),
  ...(model.assumptions?.length && { assumptions: byId(model.assumptions) }),
  ...(model.disputes?.length && { disputes: byId(model.disputes) }),
});
