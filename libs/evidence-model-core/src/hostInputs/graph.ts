import { z } from 'zod';
import {
  DomainIdSchema,
  EntityKeySchema,
  NamedEntitySchema,
  AttributeNameSchema,
  FulfillmentActionSchema,
  RuleASTSyntaxSchema,
  RuleBindingSchema,
  RuleCommonFieldsSchema,
  RuleTriggerSchema,
  CardinalityASTSchema,
  RelationshipASTSchema,
  AttributeASTSchema,
  CapabilityOperationSchema,
  ContextKindSchema,
  EvidenceKindSchema,
  EvidenceStageSchema,
  ParticipantKindSchema,
  participantAccessSchema,
  deliverySchema,
  RoleKindSchema,
  AttributeSourceSchema,
} from '@evidence/schema';

export const EntityRefSchema = z
  .string()
  .min(1)
  .describe('Entity UUID or model-wide business key.');

export const nonEmptyText = z.string().trim().min(1, '请填写业务名称。');

export const FulfillmentRequestFieldsSchema = NamedEntitySchema.extend({
  responsibleRoleRef: EntityRefSchema.optional(),
  deadlineMeaning: nonEmptyText,
  fulfillmentAction: FulfillmentActionSchema.optional().describe(
    '义务方应完成的业务动作，不是请求或确认单据名称。',
  ),
});

export const SplitToPairDraftSchema = z.strictObject({
  kind: z.literal('split_to_pair'),
  request: z.discriminatedUnion('mode', [
    FulfillmentRequestFieldsSchema.extend({ mode: z.literal('create') }),
    z.strictObject({ mode: z.literal('reuse'), ref: EntityRefSchema }),
  ]),
  fulfillerRoleRef: EntityRefSchema.optional(),
  inputAttributes: z
    .array(
      z.strictObject({
        confirmationAttribute: AttributeNameSchema,
        requestAttribute: AttributeNameSchema,
      }),
    )
    .optional(),
});

export const RuleBindingsDraftSchema = z.record(
  RuleCommonFieldsSchema.shape.bindings.keyType,
  z.union([
    RuleBindingSchema.options[0].extend({ ref: EntityRefSchema }),
    RuleBindingSchema.options[1],
  ]),
);
export const RuleTriggerDraftSchema = RuleTriggerSchema.extend({
  subjectRef: EntityRefSchema,
  requestRef: EntityRefSchema.optional(),
});
const [GuardRuleSchema, DecisionRuleSchema, DerivationRuleSchema] =
  RuleASTSyntaxSchema.options;
const draftRefs = {
  contextRef: EntityRefSchema,
  bindings: RuleBindingsDraftSchema,
};
export const RuleCommonDraftSchema = RuleCommonFieldsSchema.extend(draftRefs);
export const GuardRuleDraftSchema = GuardRuleSchema.extend({
  ...draftRefs,
  trigger: RuleTriggerDraftSchema,
});
const DecisionRuleDraftSchema = DecisionRuleSchema.extend({
  ...draftRefs,
  trigger: RuleTriggerDraftSchema,
});
export const DerivationRuleDraftSchema = DerivationRuleSchema.omit({
  declaredValue: true,
}).extend({
  ...draftRefs,
  target: DerivationRuleSchema.shape.target.extend({
    entityRef: EntityRefSchema,
  }),
});
export const RuleDraftSchema = z.discriminatedUnion('kind', [
  GuardRuleDraftSchema,
  DecisionRuleDraftSchema,
  DerivationRuleDraftSchema,
]);
// Only the portable command uses null to distinguish a clear from an omitted
// property. The existing merge mutations consume explicitly present undefined.
const clearable = <T extends z.ZodType>(schema: T) =>
  schema
    .nullable()
    .transform((value) => value ?? undefined)
    .optional();
const ruleNotes = clearable(RuleCommonFieldsSchema.shape.notes);
export const MergeRuleSchema = z.discriminatedUnion('kind', [
  GuardRuleDraftSchema.extend({
    notes: ruleNotes,
    counterexamples: clearable(GuardRuleDraftSchema.shape.counterexamples),
  }),
  DecisionRuleDraftSchema.extend({ notes: ruleNotes }),
  DerivationRuleDraftSchema.extend({ notes: ruleNotes }),
]);

// A patch identifies an existing rule by ID. Its saved kind is checked on merge.
export const RulePatchSchema = RuleCommonDraftSchema.omit({
  id: true,
  type: true,
  contextRef: true,
})
  .partial()
  .extend({
    resultType: DerivationRuleDraftSchema.shape.resultType.optional(),
    trigger: RuleTriggerDraftSchema.optional(),
    counterexamples: GuardRuleDraftSchema.shape.counterexamples.describe(
      '仅用于已保存的 precondition、eligibility 或 invariant 规则，且反例指向已保存的故事步骤。',
    ),
  });
export const MutateRulesInputSchema = z
  .strictObject({
    upsert: z
      .array(
        z.union([
          z.strictObject({
            rule: RuleDraftSchema,
            index: z.number().int().nonnegative().optional(),
          }),
          z.strictObject({ ruleId: DomainIdSchema, patch: RulePatchSchema }),
        ]),
      )
      .optional(),
    removeIds: z.array(DomainIdSchema).optional(),
    cascade: z.boolean().optional(),
  })
  .refine(
    ({ upsert, removeIds }) => Boolean(upsert?.length || removeIds?.length),
    '请提交待保存或删除的规则。',
  );

export const RelationshipPatchSchema = z.strictObject({
  label: RelationshipASTSchema.shape.label.optional(),
  flowKind: RelationshipASTSchema.shape.flowKind,
  sourceCardinality: CardinalityASTSchema.nullish(),
  targetCardinality: CardinalityASTSchema.nullish(),
  terminalRemedyKind: RelationshipASTSchema.shape.terminalRemedyKind.nullish(),
  notes: RelationshipASTSchema.shape.notes.nullish(),
  breachRuleRef: RelationshipASTSchema.shape.breachRuleRef.nullish(),
});

export const UpsertRelationshipItemSchema = RelationshipPatchSchema.extend({
  relationshipId: DomainIdSchema.optional().describe(
    '仅更新既有关系时传入其 ID；新建关系必须省略。',
  ),
  sourceRef: EntityRefSchema.optional(),
  targetRef: EntityRefSchema.optional(),
  kind: RelationshipASTSchema.shape.kind.optional(),
}).refine(
  ({ relationshipId, sourceRef, targetRef, kind }) =>
    !!relationshipId || !!(sourceRef && targetRef && kind),
  '请提供关系 ID 或两端对象和关系类型。',
);

export const UpsertRelationshipsInputSchema = z.strictObject({
  relationships: z.array(UpsertRelationshipItemSchema).min(1),
});
export const DeleteRelationshipsInputSchema = z.strictObject({
  relationshipIds: z.array(DomainIdSchema).min(1),
});

export const SourceDraftSchema = z.discriminatedUnion('kind', [
  AttributeSourceSchema.options[0],
  AttributeSourceSchema.options[1].extend({ entityRef: EntityRefSchema }),
  AttributeSourceSchema.options[2].extend({ roleRef: EntityRefSchema }),
]);
export const AttributeDraftSchema = AttributeASTSchema.extend({
  source: SourceDraftSchema.optional(),
}).describe(
  '生长算子会为新建凭证的标准时标自动补齐 timeRole。只传声明的字段，不传 immutable 等额外键。',
);
export const AttributePatchSchema = AttributeDraftSchema.partial().extend({
  keyData: z.boolean().optional(),
  immutable: z.literal(true).nullish(),
});
export const FieldSourceDecisionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unknown') }),
  z.strictObject({
    kind: z.literal('direct'),
    source: SourceDraftSchema,
    createFromOutput: z
      .boolean()
      .optional()
      .describe('绑定能力输出时，按输出定义建立新字段。'),
  }),
  z.strictObject({
    kind: z.literal('derived'),
    rule: DerivationRuleDraftSchema.pick({
      id: true,
      label: true,
      description: true,
      expression: true,
      bindings: true,
      resultType: true,
    }).extend({
      label: nonEmptyText,
      description: nonEmptyText,
      expression: nonEmptyText,
    }),
  }),
  z
    .strictObject({ kind: z.literal('expression'), expression: nonEmptyText })
    .describe('按当前字段推导绑定，或保留已有规则的元数据并更新公式。'),
]);
const TransformSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('promote_to_confirmation'),
    requestRef: EntityRefSchema,
  }),
  SplitToPairDraftSchema,
]);
export const EntityFieldsPatchSchema = z.strictObject({
  aliases: z.array(nonEmptyText).nullish(),
  notes: nonEmptyText.nullish(),
  contextRef: EntityRefSchema.nullish(),
  stage: EvidenceStageSchema.nullish(),
  responsibleRoleRef: EntityRefSchema.nullish(),
  roleRefs: z.array(EntityRefSchema).nullish(),
  access: participantAccessSchema(EntityRefSchema).nullish(),
  delivery: deliverySchema(EntityRefSchema).nullish(),
  callbackRoleRefs: z.array(EntityRefSchema).min(1).nullish(),
  asyncAcceptance: z.literal(true).nullish(),
  fulfillmentAction: FulfillmentActionSchema.nullish(),
  entryPlacement: z.enum(['anchored', 'top_level']).nullish(),
  subjectMatter: z.literal('service').nullish(),
});

const attributeEdits = <T extends z.ZodType, P extends z.ZodType>(
  field: T,
  patch: P,
) =>
  z
    .strictObject({
      upsert: z
        .array(
          z.union([
            field,
            z.strictObject({
              attributeName: AttributeNameSchema,
              patch,
            }),
          ]),
        )
        .optional(),
      remove: z.array(AttributeNameSchema).optional(),
      cascade: z.boolean().optional(),
    })
    .optional();

export const UpsertEntityItemSchema = z.strictObject({
  ref: EntityRefSchema.optional(),
  key: EntityKeySchema.optional(),
  name: nonEmptyText.optional(),
  label: nonEmptyText.optional(),
  category: z.enum(['context', 'role', 'participant', 'evidence']).optional(),
  kind: z
    .union([
      ContextKindSchema,
      RoleKindSchema,
      ParticipantKindSchema,
      EvidenceKindSchema,
    ])
    .optional(),
  ...EntityFieldsPatchSchema.shape,
  attributes: attributeEdits(AttributeDraftSchema, AttributePatchSchema),
  keyDataSources: z
    .array(
      z.strictObject({
        attribute: AttributeNameSchema,
        decision: FieldSourceDecisionSchema,
      }),
    )
    .optional(),
  capabilities: z
    .strictObject({
      upsert: z.array(CapabilityOperationSchema).optional(),
      remove: z.array(AttributeNameSchema).optional(),
      cascade: z.boolean().optional(),
    })
    .optional(),
  rootRefs: z.array(EntityRefSchema).optional(),
  references: z
    .array(
      z.strictObject({
        targetRef: EntityRefSchema,
        label: nonEmptyText.optional(),
        targetCardinality: CardinalityASTSchema.optional(),
      }),
    )
    .optional(),
  transform: TransformSchema.optional(),
});
export const UpsertEntitiesInputSchema = z.strictObject({
  entities: z.array(UpsertEntityItemSchema).min(1),
});

const attributeClears = {
  notes: clearable(AttributeDraftSchema.shape.notes),
  timeRole: clearable(AttributeDraftSchema.shape.timeRole),
  derivedByRuleRef: clearable(AttributeDraftSchema.shape.derivedByRuleRef),
};
// User input has already received schema defaults. Revalidating a plan must
// not materialize keyData:false on fields generated by the engine itself.
export const MergeEntitiesSchema = z.strictObject({
  entities: UpsertEntityItemSchema.extend({
    attributes: attributeEdits(
      AttributeDraftSchema.extend({
        ...attributeClears,
        keyData: z.boolean().optional(),
        immutable: clearable(AttributeDraftSchema.shape.immutable),
        source: clearable(SourceDraftSchema),
      }),
      AttributePatchSchema.extend({
        ...attributeClears,
        keyData: clearable(z.boolean()),
      }),
    ),
  })
    .array()
    .min(1),
});

export const UpdateModelManifestInputSchema = z.strictObject({
  name: nonEmptyText.optional(),
  description: nonEmptyText.nullish(),
  entryContextRefs: z.array(EntityRefSchema).optional(),
  readme: z.string().nullish(),
});
