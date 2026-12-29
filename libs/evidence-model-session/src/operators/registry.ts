import {
  planDomain,
  planContract,
  contractResult,
  planFulfillment,
} from './growthPlans.js';
import { planTrace } from './tracePlan.js';
import { planVariation, type OperatorPlan, planStories } from './plan.js';
import type { DomainModelDocument } from '@evidence/schema';
import type { z } from 'zod';
import { summarizeEntities } from '../mutations/batchEntities.js';
import type { OperatorResult } from '../mutations/operators.js';
import type { renameFlow } from './renameFlow.js';
import { operatorContracts } from '../contracts.js';

export type ModelOperatorDefinition<
  TName extends string = string,
  TSchema extends z.ZodType = z.ZodType,
> = {
  readonly name: TName;
  readonly label: string;
  readonly description: string;
  readonly inputSchema: TSchema;
  readonly plan: (
    plan: OperatorPlan,
    input: z.output<TSchema>,
    model: Readonly<DomainModelDocument>,
  ) => void;
  readonly summarize?: (input: z.output<TSchema>) => string;
  readonly receipt?: (
    input: z.output<TSchema>,
    createdIds: readonly string[],
  ) => OperatorResult;
};

function defineModelOperator<TName extends string, TSchema extends z.ZodObject>(
  definition: ModelOperatorDefinition<TName, TSchema>,
) {
  return Object.freeze(definition);
}

const definitions = [
  defineModelOperator({
    ...operatorContracts.grow_domain,
    plan: planDomain,
    summarize: ({ context }) => `领域生长「${context.label}」`,
  }),
  defineModelOperator({
    ...operatorContracts.grow_contract,
    plan: planContract,
    receipt: contractResult,
    summarize: ({ contracts }) =>
      contracts.length === 1
        ? `合同生长「${contracts[0]?.label}」`
        : `合同生长（${contracts.length} 份合同）`,
  }),
  defineModelOperator({
    ...operatorContracts.grow_fulfillment,
    plan: planFulfillment,
    summarize: ({ fulfillmentPairs, breachOutcomes }) =>
      `履约生长（${fulfillmentPairs.length} 组履约对 + ${breachOutcomes.length} 项违约处置）`,
  }),
  defineModelOperator({
    ...operatorContracts.trace_evidence,
    plan: planTrace,
    summarize: ({ anchorEvidenceRef }) => `凭证追溯「${anchorEvidenceRef}」`,
  }),
  defineModelOperator({
    ...operatorContracts.upsert_entities,
    plan: (plan, { entities }) => plan.entities(entities),
    summarize: summarizeEntities,
  }),
  defineModelOperator({
    ...operatorContracts.upsert_relationships,
    plan: (plan, { relationships }) => plan.relationships(relationships),
    summarize: ({ relationships }) => {
      const [edge] = relationships;
      if (relationships.length > 1)
        return `保存 ${relationships.length} 条关系`;
      if (edge?.label) return `保存关系「${edge.label}」`;
      if (
        edge?.sourceCardinality !== undefined ||
        edge?.targetCardinality !== undefined
      )
        return '调整关系基数';
      return '调整关系';
    },
  }),
  defineModelOperator({
    ...operatorContracts.delete_relationships,
    plan: (plan, { relationshipIds }) => {
      for (const ref of new Set(relationshipIds))
        plan.add({ op: 'remove', kind: 'relationship', ref });
    },
    summarize: ({ relationshipIds }) =>
      relationshipIds.length === 1
        ? '删除关系'
        : `删除 ${relationshipIds.length} 条关系`,
  }),
  defineModelOperator({
    ...operatorContracts.upsert_stories,
    plan: planStories,
    summarize: ({ stories = [], journeys = [], storySources }) => {
      const count =
        stories.length + journeys.length + (storySources?.upsert?.length ?? 0);
      const removed = storySources?.remove?.length ?? 0;
      if (removed)
        return count
          ? `保存 ${count} 个、删除 ${removed} 个故事或旅程`
          : `删除 ${removed} 个故事来源`;
      if (count > 1) return `保存 ${count} 个故事或旅程`;
      const title =
        stories[0]?.story?.title ??
        journeys[0]?.title ??
        storySources?.upsert?.[0]?.title;
      return title ? `保存演练「${title}」` : '保存故事演练';
    },
  }),
  defineModelOperator({
    ...operatorContracts.delete_stories,
    plan: (plan, input) => plan.add({ op: 'delete_flows', ...input }),
    summarize: ({ storyIds = [], journeyIds = [] }) => {
      const count = storyIds.length + journeyIds.length;
      return count === 1 ? '删除故事或旅程' : `删除 ${count} 个故事或旅程`;
    },
  }),
  defineModelOperator({
    ...operatorContracts.mutate_rules,
    plan: (plan, input) => plan.rules(input),
  }),
  defineModelOperator({
    ...operatorContracts.update_model_manifest,
    plan: (plan, input) => plan.add({ op: 'update_model_manifest', ...input }),
  }),

  defineModelOperator({
    ...operatorContracts.rename_ubiquitous_term,
    plan: (plan, input) => plan.add({ op: 'rename_ubiquitous_term', ...input }),
    summarize: ({ previousLabel, label }) => `${previousLabel} → ${label}`,
  }),
  defineModelOperator({
    ...operatorContracts.rename_flow,
    plan: (plan, input) => plan.add({ op: 'rename_flow', ...input }),
    summarize: ({ rename }) =>
      `${rename.source.id} → ${rename.mode === 'id' ? rename.newId : rename.newTitle}`,
  }),

  defineModelOperator({
    ...operatorContracts.delete_entities,
    plan: (plan, input) =>
      plan.add({
        op: 'delete_entities',
        refs: input.entityRefs,
        cascade: input.cascade,
      }),
    summarize: ({ entityRefs }) =>
      entityRefs.length > 1 ? '批量删除对象' : '删除对象',
  }),

  defineModelOperator({
    ...operatorContracts.roleify_and_invert_dependency,
    plan: (plan, input) =>
      plan.add({ op: 'roleify_and_invert_dependency', ...input }),
    summarize: ({ targetConfirmationRef, providerConfirmationRef }) =>
      `反转依赖 · ${targetConfirmationRef} ⇢ ${providerConfirmationRef}`,
  }),

  defineModelOperator({
    ...operatorContracts.record_assumptions,
    plan: (plan, input) => plan.add({ op: 'record_assumptions', ...input }),
  }),
  defineModelOperator({
    ...operatorContracts.resolve_assumptions,
    plan: (plan, input) => plan.add({ op: 'resolve_assumptions', ...input }),
  }),
  defineModelOperator({
    ...operatorContracts.upsert_dispute_playbacks,
    plan: (plan, input) =>
      plan.add({ op: 'upsert_dispute_playbacks', ...input }),
  }),
  defineModelOperator({
    ...operatorContracts.review_dispute,
    plan: (plan, input) => plan.add({ op: 'review_dispute', ...input }),
  }),
  defineModelOperator({
    ...operatorContracts.spawn_variation_story,
    plan: planVariation,
    // The linked journey is an implementation detail of this create receipt.
    receipt: ({ story }) => ({ createdIds: [story.id] }),
  }),
] as const;

type Definition = (typeof definitions)[number];
export type ModelOperatorName = Definition['name'];
type OperatorRegistry = { readonly [Def in Definition as Def['name']]: Def };
export const MODEL_OPERATORS = Object.freeze(
  Object.fromEntries(definitions.map((def) => [def.name, def])),
) as OperatorRegistry;

export type OperatorCommand<
  TName extends ModelOperatorName = ModelOperatorName,
> = {
  [Name in TName]: {
    readonly operator: Name;
    readonly input: z.input<OperatorRegistry[Name]['inputSchema']>;
  };
}[TName];

export type OperatorResultFor<TName extends ModelOperatorName> =
  TName extends 'rename_flow'
    ? ReturnType<typeof renameFlow>
    : TName extends 'grow_contract'
      ? ReturnType<typeof contractResult>
      : OperatorResult;
