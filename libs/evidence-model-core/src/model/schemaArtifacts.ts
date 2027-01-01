import { z } from 'zod';
import {
  ATTRIBUTE_NAME_PATTERN,
  AttributeNameSchema,
  DOMAIN_ID_PATTERN,
  DomainIdSchema,
  DomainModelDocumentSyntaxSchema,
  EntityIdSchema,
} from '@evidence/schema';
import {
  generateFmSchemaArtifacts,
  RULE_TRIGGER_EVENTS_BY_KIND,
} from '@evidence/schema/schema-artifacts';

const model = DomainModelDocumentSyntaxSchema.shape;
const compiled = z.strictObject({
  model: model.manifest,
  entities: model.entities,
  relationships: model.relationships,
  rules: model.rules,
  stories: model.stories,
  assumptions: model.assumptions,
  disputes: model.disputes,
});

const attributePath = z
  .string()
  .regex(
    new RegExp(
      `${DOMAIN_ID_PATTERN.source.slice(0, -1)}#${ATTRIBUTE_NAME_PATTERN.source.slice(1)}`,
    ),
  );
const traceBase = {
  path: attributePath,
  entityRef: EntityIdSchema,
  attribute: AttributeNameSchema,
  valueType: z.string().min(1).optional(),
  keyData: z.boolean(),
};
const edgeBase = { source: attributePath, target: attributePath };
const attributeRefs = z.array(attributePath);
const traceability = z.strictObject({
  modelId: DomainIdSchema,
  nodes: z.array(
    z.discriminatedUnion('origin', [
      z.strictObject({ ...traceBase, origin: z.literal('asserted') }),
      z.strictObject({
        ...traceBase,
        origin: z.literal('derived'),
        derivedByRuleRef: DomainIdSchema,
      }),
    ]),
  ),
  edges: z.array(
    z.union([
      z.strictObject({ ...edgeBase, ruleRef: DomainIdSchema }),
      z.strictObject({
        ...edgeBase,
        sourceKind: z.literal('reference'),
      }),
    ]),
  ),
  constraints: z.array(
    z.strictObject({
      ruleRef: DomainIdSchema,
      kind: z.enum(Object.keys(RULE_TRIGGER_EVENTS_BY_KIND)),
      attributeRefs,
    }),
  ),
});

export function generateSchemaArtifacts(): Record<string, string> {
  return generateFmSchemaArtifacts((metadata) => {
    metadata.add(attributeRefs, { uniqueItems: true });
    return [
      ['compiled-model', compiled, '履约建模法编译文档'],
      ['traceability', traceability, '履约建模法字段追溯报告'],
    ];
  });
}
