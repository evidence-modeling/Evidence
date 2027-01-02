import { z } from 'zod';
import { StoryStepASTSchema } from '../story/programs/evidence.js';
import {
  AttributeNameSchema,
  CapabilityOperationSchema,
  CardinalityASTSchema,
  NamedEntitySchema,
  canonicalTimeRoleForName,
  EvidenceStage,
  EvidenceKind,
  RoleKind,
  StoryForkAnchorSchema,
  StoryNarrationSchema,
  FulfillmentActionSchema,
  RuleTriggerEvent,
  TerminalRemedyKind,
} from '@evidence/schema';
import {
  EntityRefSchema,
  nonEmptyText,
  FulfillmentRequestFieldsSchema,
  RuleBindingsDraftSchema,
  RuleTriggerDraftSchema,
  RuleCommonDraftSchema,
  GuardRuleDraftSchema,
  DerivationRuleDraftSchema,
  AttributeDraftSchema,
  FieldSourceDecisionSchema,
  UpdateModelManifestInputSchema,
} from './graph.js';

export const CompletionDraftSchema = RuleCommonDraftSchema.pick({
  id: true,
  description: true,
  label: true,
  expression: true,
  bindings: true,
  notes: true,
}).partial({ bindings: true });

const NamedDraftSchema = NamedEntitySchema.partial({ name: true });
export const attributes = z.array(AttributeDraftSchema).optional();
export const keyDataSources = z
  .record(AttributeNameSchema, FieldSourceDecisionSchema)
  .optional();

const TraceEdgeDraftSchema = z.strictObject({
  targetRef: EntityRefSchema.describe('上游凭证、本地边界角色或域内参与者。'),
  label: nonEmptyText.optional(),
  sourceCardinality: CardinalityASTSchema.optional().describe(
    '每个上游对象对应的下游对象基数。一笔请求对应多张分批签收单时用 { min: 1, max: "many" }。指向 domain、third_party 或 context 边界角色时省略。',
  ),
  cardinality: CardinalityASTSchema.optional().describe(
    '上游对象的基数。一张确认核销多笔同类请求时用 { min: 1, max: "many" }。指向 domain、third_party 或 context 边界角色时省略。',
  ),
});
export const tracesTo = z
  .array(TraceEdgeDraftSchema)
  .default([])
  .describe('从当前下游对象指向上游对象的引用。');
export const PartyRoleGrowthDraftSchema = NamedDraftSchema.extend({
  kind: z.literal('party').optional(),
  playedBy: EntityRefSchema.optional().describe(
    '扮演该角色的 participant.party。grow_contract 必须用 roles[].playedBy 绑定合同和签约前渠道的当事方角色；新当事方在 domainParticipants 中声明 kind: party，否则对应 API 路由可能没有合法调用方。',
  ),
});
const CapabilityBoundaryRoleDraftSchema = NamedDraftSchema.extend({
  kind: RoleKind.schema.extract(['domain', 'third_party']),
  capabilities: z.array(CapabilityOperationSchema).optional(),
});
const ContextRoleDraftSchema = NamedDraftSchema.extend({
  kind: z.literal('context'),
  capabilities: z.array(CapabilityOperationSchema).optional(),
  playedBy:
    EntityRefSchema.optional().describe('扮演该角色的另一上下文的合同。'),
});
const EvidenceRoleDraftSchema = NamedDraftSchema.extend({
  kind: z.literal('evidence'),
  playedBy: EntityRefSchema.optional().describe(
    '扮演该角色的跨上下文时点凭证或本地 context 角色。',
  ),
});
export const TraceBoundaryRoleDraftSchema = z.discriminatedUnion('kind', [
  CapabilityBoundaryRoleDraftSchema,
  ContextRoleDraftSchema,
  EvidenceRoleDraftSchema,
]);
const ParticipantBaseDraftSchema = NamedDraftSchema.extend({
  contextRef: EntityRefSchema.optional(),
  attributes,
});
export const ParticipantGrowthDraftSchema = z.discriminatedUnion('kind', [
  ParticipantBaseDraftSchema.extend({ kind: z.literal('party') }),
  ParticipantBaseDraftSchema.extend({ kind: z.literal('thing'), tracesTo }),
]);

const RoleDraftSchema = z.union([
  PartyRoleGrowthDraftSchema,
  TraceBoundaryRoleDraftSchema,
]);
const DomainParticipantDraftSchema = z.discriminatedUnion('kind', [
  ParticipantGrowthDraftSchema.options[0].omit({ contextRef: true }),
  ParticipantGrowthDraftSchema.options[1].omit({ contextRef: true }),
]);
const GrowthGuardRuleSchema = GuardRuleDraftSchema.omit({
  counterexamples: true,
}).partial({ contextRef: true });
const GrowthDerivationRuleSchema = DerivationRuleDraftSchema.partial({
  contextRef: true,
});
const DomainRuleSchema = z.discriminatedUnion('kind', [
  GrowthGuardRuleSchema.extend({
    trigger: RuleTriggerDraftSchema.extend({
      event: RuleTriggerEvent.schema.extract(['before_write', 'on_write']),
    }),
  }),
  GrowthDerivationRuleSchema,
]);
export const GrowDomainInputSchema = z.strictObject({
  manifest: UpdateModelManifestInputSchema.optional(),
  context: NamedDraftSchema.extend({
    rootRefs: z.array(EntityRefSchema).optional(),
  }),
  roles: z.array(PartyRoleGrowthDraftSchema).default([]),
  participants: z.array(DomainParticipantDraftSchema).min(1),
  rules: z.array(DomainRuleSchema).default([]),
});

const EvidenceDraftSchema = NamedDraftSchema.extend({
  responsibleRoleRef: EntityRefSchema.describe(
    '同一上下文的本地当事方角色。请求由主张方负责，确认由合同另一方负责。',
  ),
  stage: EvidenceStage.schema.optional(),
  attributes,
  keyDataSources,
  tracesTo,
});
const ChannelEvidenceDraftSchema = EvidenceDraftSchema.extend({
  kind: EvidenceKind.schema.extract(['rfp', 'proposal', 'other_evidence']),
  subjectRef: EntityRefSchema.optional(),
  subjectCardinality: CardinalityASTSchema.optional(),
  subjectMatter: z.literal('service').optional(),
  entryPlacement: z
    .enum(['anchored', 'top_level'])
    .optional()
    .describe('仅为此渠道入口凭证覆盖落位默认值。'),
});
export const GrowContractInputSchema = z.strictObject({
  manifest: UpdateModelManifestInputSchema.optional(),
  domainParticipants: z.array(ParticipantGrowthDraftSchema).default([]),
  preContract: NamedDraftSchema.extend({
    roles: z.array(RoleDraftSchema).default([]),
    evidences: z.array(ChannelEvidenceDraftSchema).default([]),
  }).optional(),
  contracts: z
    .array(
      NamedDraftSchema.extend({
        roles: z.array(PartyRoleGrowthDraftSchema).length(2),
        subjectMatter: z
          .discriminatedUnion('mode', [
            z.strictObject({ mode: z.literal('reuse'), ref: EntityRefSchema }),
            NamedDraftSchema.extend({
              mode: z.literal('create'),
              contextRef: EntityRefSchema.optional(),
            }),
          ])
          .optional(),
        contractEvidence: NamedDraftSchema.extend({
          attributes,
          keyDataSources,
          tracesTo,
        }),
        signedFromProposalRef: EntityRefSchema.optional(),
        signingLabel: nonEmptyText.optional(),
      }),
    )
    .min(1),
});

const callbackRoleRefs = z
  .array(EntityRefSchema)
  .min(1)
  .optional()
  .describe(
    '仅确认凭证接收第三方回调时填写，限本上下文不重复的 third_party 角色。合同双方不填。',
  );
const FulfillmentEvidenceDraftSchema = EvidenceDraftSchema.extend({
  stage: z.literal('fulfillment').optional(),
  kind: EvidenceKind.schema.extract([
    'fulfillment_request',
    'fulfillment_confirmation',
    'other_evidence',
  ]),
  callbackRoleRefs,
  asyncAcceptance: z.literal(true).optional(),
  fulfillmentAction: FulfillmentActionSchema.optional().describe(
    '仅 fulfillment_request 可填写。',
  ),
  deadlineMeaning: nonEmptyText.optional(),
});
const FieldDescriptionSchema = z.strictObject({
  label: nonEmptyText,
  meaning: nonEmptyText,
});
const KeyDataDraftSchema = FieldDescriptionSchema.extend({
  name: AttributeNameSchema,
  valueType: DerivationRuleDraftSchema.shape.resultType,
  required: z.boolean(),
});
const RequestDraftSchema = FulfillmentRequestFieldsSchema.partial({
  name: true,
}).extend({
  attributes,
  keyDataSources,
  tracesTo,
});
const ConfirmationDraftSchema = NamedDraftSchema.extend({
  responsibleRoleRef: EntityRefSchema,
  occurrence: FieldDescriptionSchema.optional(),
  keyData: z
    .array(
      KeyDataDraftSchema.refine(
        ({ name }) =>
          canonicalTimeRoleForName('fulfillment_confirmation', name) ===
          undefined,
        { path: ['name'], message: '请通过 occurrence 声明确认时标。' },
      ),
    )
    .optional(),
  attributes,
  keyDataSources,
  tracesTo: tracesTo.describe(
    '指向另一确认会组成同一履约的确认链。独立义务之间的前置核验用 rules 绑定前序确认，勿让后续确认再次关闭上游请求。',
  ),
  callbackRoleRefs,
});
const ConfirmationPairDraftSchema = z.strictObject({
  result: ConfirmationDraftSchema.extend({
    kind: z.literal('confirmation'),
    asyncAcceptance: z.literal(true).optional(),
  }),
  request: RequestDraftSchema.extend({
    responsibleRoleRef: EntityRefSchema.optional().describe(
      '请求由主张方负责；缺省取根合同中确认责任方的对端角色。',
    ),
  }),
  completionRule: CompletionDraftSchema.optional(),
});
const ReferencedPairDraftSchema = z.strictObject({
  requestRef: EntityRefSchema,
  confirmationRef: EntityRefSchema,
  completionRule: CompletionDraftSchema.optional(),
});
const ProofRolePairDraftSchema = z.strictObject({
  result: z.strictObject({
    kind: z.literal('proof_role'),
    roleRef: EntityRefSchema,
  }),
  request: RequestDraftSchema.required({ responsibleRoleRef: true }),
});
const settlementClock = AttributeNameSchema.optional().describe(
  '到期仍须清偿、按日计逾期时，填确认上的实际结清时间字段（如 credited_at）。生成同截止日校验及 overdue_days 整日数，不设费率。显式提供按实收核销的 completionRule，勿用 on_deadline 关闭本金。',
);
export const FulfillmentPairDraftSchema = z.union([
  ReferencedPairDraftSchema.extend({ settlementClock }),
  ConfirmationPairDraftSchema.extend({ settlementClock }),
  ProofRolePairDraftSchema,
]);
const RemedyRequestDraftSchema = RequestDraftSchema.partial({
  key: true,
  responsibleRoleRef: true,
});
const RemedyConfirmationDraftSchema = ConfirmationDraftSchema.partial({
  key: true,
  responsibleRoleRef: true,
});
const BreachRuleDraftSchema = RuleCommonDraftSchema.pick({
  id: true,
  label: true,
}).extend({
  description: nonEmptyText,
  expression: nonEmptyText,
  bindings: RuleBindingsDraftSchema,
  trigger: RuleTriggerDraftSchema,
});
const BreachForkDraftSchema = StoryForkAnchorSchema.pick({
  storyId: true,
  stepId: true,
  asOf: true,
}).extend({
  narration: StoryNarrationSchema.optional(),
  values: StoryStepASTSchema.shape.values
    .removeDefault()
    .optional()
    .describe(
      '分支首步的业务字段值。补偿请求声明 deadlineMeaning 时须提供经业务确认的 expired_at。',
    ),
});
export const BreachOutcomeDraftSchema = z
  .strictObject({
    requestRef: EntityRefSchema,
    condition: nonEmptyText.optional(),
    breachRule: BreachRuleDraftSchema.optional().describe(
      '可执行违约判定。on_write 用 subjectRef 指向该请求链上的确认，trigger.requestRef 同外层原请求。on_deadline 仅用 subjectRef 指向请求。若约定届满仍未履约，绑定 asOf:{type:"timestamp"}，用 asOf >= request.expired_at 且排除截止时已履约。严格超过才触发时用 >。',
    ),
    forkSource: BreachForkDraftSchema.optional().describe(
      '仅从已保存的故事步骤创建分支时填写。首稿尚无故事时省略。',
    ),
    outcome: z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('remedy_pair'),
        remedyConfirmation: RemedyConfirmationDraftSchema.describe(
          '补偿确认归属新补偿请求。原请求一经违约关闭，后续签收、复验不可再沿原请求的确认链出具。',
        ),
        remedyRequest: RemedyRequestDraftSchema,
        completionRule: CompletionDraftSchema.optional(),
      }),
      z.strictObject({
        kind: z.literal('terminal'),
        terminalRemedyKind: TerminalRemedyKind.schema,
        label: nonEmptyText.optional(),
        handoff: NamedDraftSchema.required({ name: true })
          .partial({ key: true })
          .extend({
            responsibleRoleRef: EntityRefSchema.optional(),
            keyData: z.array(KeyDataDraftSchema).optional(),
          })
          .optional(),
      }),
    ]),
  })
  .refine(
    ({ condition, breachRule }) => !!(condition ?? breachRule),
    '请声明经业务确认的违约触发条件或规则。',
  );
const FulfillmentRuleSchema = z.discriminatedUnion('kind', [
  GrowthGuardRuleSchema,
  GrowthDerivationRuleSchema,
]);
export const GrowFulfillmentInputSchema = z
  .strictObject({
    contractContextRef: EntityRefSchema,
    evidences: z.array(FulfillmentEvidenceDraftSchema).default([]),
    fulfillmentPairs: z.array(FulfillmentPairDraftSchema).default([]),
    breachOutcomes: z.array(BreachOutcomeDraftSchema).default([]),
    rules: z
      .array(FulfillmentRuleSchema)
      .default([])
      .describe(
        '每条须填 type:"rule"。完成、违约判定分别放入 completionRule、breachRule。',
      ),
    assignRequestRefs: z.array(EntityRefSchema).optional(),
  })
  .refine(
    ({
      evidences,
      fulfillmentPairs,
      breachOutcomes,
      rules,
      assignRequestRefs,
    }) =>
      Boolean(
        evidences.length ||
          fulfillmentPairs.length ||
          breachOutcomes.length ||
          rules.length ||
          assignRequestRefs?.length,
      ),
    '请声明至少一个履约对象、违约处置或履约规则。',
  );

export const SupportingEvidenceDraftSchema = NamedDraftSchema.extend({
  kind: z
    .enum([
      'other_evidence',
      'rfp',
      'proposal',
      'fulfillment_request',
      'fulfillment_confirmation',
    ])
    .default('other_evidence'),
  anchorRef:
    EntityRefSchema.optional().describe('覆盖批次锚点，可引用同批的新凭证。'),
  stage: EvidenceStage.schema.optional(),
  responsibleRoleRef: EntityRefSchema.optional().describe(
    '本地当事方角色。留存外部回执时省略即沿用锚点角色，禁止填网关或能力角色。从本合同的确认追溯请求时缺省取合同对端角色。',
  ),
  deadlineMeaning: nonEmptyText.optional(),
  fulfillmentAction: FulfillmentActionSchema.optional(),
  asyncAcceptance: z.literal(true).optional(),
  sourceCardinality: CardinalityASTSchema.optional().describe(
    '默认锚点引用的来源基数。确认指向请求时，缺省不限制每笔请求可有多次确认。',
  ),
  targetCardinality: CardinalityASTSchema.optional().describe(
    '默认锚点引用的目标基数。一次确认核销多笔同类请求时设 max: many。',
  ),
  attributes,
  keyDataSources,
  tracesTo,
});

const TraceDerivationRuleDraftSchema = DerivationRuleDraftSchema.omit({
  type: true,
  kind: true,
}).extend({
  contextRef: EntityRefSchema.optional(),
  resultType: DerivationRuleDraftSchema.shape.resultType.optional(),
  target: DerivationRuleDraftSchema.shape.target.extend({
    entityRef:
      EntityRefSchema.optional().describe('派生目标凭证。缺省为锚点凭证。'),
  }),
});

export const TraceEvidenceInputSchema = z
  .strictObject({
    anchorEvidenceRef: EntityRefSchema.describe('需要向上追溯的现有凭证。'),
    contextRef: EntityRefSchema.optional().describe(
      '新增边界角色和支撑凭证的上下文。缺省为锚点凭证的上下文。',
    ),
    domainParticipants: z.array(ParticipantGrowthDraftSchema).default([]),
    boundaryRoles: z
      .array(TraceBoundaryRoleDraftSchema)
      .default([])
      .describe(
        '被凭证引用的 domain、third_party 角色须提供非空 capabilities 及操作输出。仅留存原件且无服务调用时无需创建能力角色。',
      ),
    supportingEvidences: z
      .array(SupportingEvidenceDraftSchema)
      .default([])
      .describe(
        '新建支撑凭证默认挂到锚点；已有明确连接或属于协商轮次时保留显式关系。',
      ),
    tracesTo: tracesTo.describe(
      '从批次锚点指向上游。支撑凭证已有任一显式引用时不再自动挂接；需要锚点引用它时在这里显式列出。',
    ),
    attributes: attributes.describe('在锚点凭证上补充或更新的字段。'),
    keyDataSources: keyDataSources.describe(
      '锚点凭证的关键数据来源。绑定能力输出时自动补齐凭证到边界角色的引用。',
    ),
    completionRules: z
      .array(
        CompletionDraftSchema.extend({
          requestRef: EntityRefSchema,
          confirmationRef:
            EntityRefSchema.optional().describe(
              '触发完成判断的确认。缺省为批次锚点。',
            ),
        }),
      )
      .default([]),
    derivationRules: z
      .array(TraceDerivationRuleDraftSchema)
      .default([])
      .describe(
        '由目标字段触发的派生规则。结果类型缺省继承目标字段的数据类型。',
      ),
  })
  .refine(
    (input) =>
      Boolean(
        input.domainParticipants.length ||
          input.boundaryRoles.length ||
          input.supportingEvidences.length ||
          input.tracesTo.length ||
          input.attributes?.length ||
          Object.keys(input.keyDataSources ?? {}).length ||
          input.derivationRules.length ||
          input.completionRules.length,
      ),
    '请至少声明一项追溯目标、边界角色、支撑凭证、字段、数据来源、完成规则或派生规则。',
  );

export const FulfillmentChainSchema = z.strictObject({
  contractContextRef: EntityRefSchema,
  evidences: z.array(
    z.strictObject({ key: EntityRefSchema, tracesTo, keyDataSources }),
  ),
  fulfillmentPairs: z
    .array(
      z.union([
        ReferencedPairDraftSchema,
        ConfirmationPairDraftSchema,
        ProofRolePairDraftSchema,
      ]),
    )
    .default([]),
  breachOutcomes: GrowFulfillmentInputSchema.shape.breachOutcomes,
});

export const SettlementClockSchema = z.strictObject({
  requestRef: EntityRefSchema,
  confirmationRef: EntityRefSchema,
  settlementClock: AttributeNameSchema,
  completionRuleId: CompletionDraftSchema.shape.id.optional(),
});

export const TraceSourcesSchema = z.strictObject({
  anchorEvidenceRef: EntityRefSchema,
  contextRef: EntityRefSchema,
  supportingEvidences: z.array(
    SupportingEvidenceDraftSchema.pick({
      key: true,
      anchorRef: true,
      sourceCardinality: true,
      targetCardinality: true,
      attributes: true,
      keyDataSources: true,
    }),
  ),
  attributes,
  keyDataSources,
  derivationRules: TraceEvidenceInputSchema.shape.derivationRules,
});
