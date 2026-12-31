import { z } from 'zod';
import { storyCatalog, upsertStoryComposition } from '@evidence/model-core';
import {
  AggregateStorySchema,
  AssumptionSchema,
  BusinessStorySchema,
  DisputePlaybackSchema,
  DomainIdSchema,
  DomainJourneyASTSchema,
  DomainStoryASTSchema,
  DomainStoryASTSyntaxSchema,
  DomainStorySchema,
  DomainStoryStepSchema,
  FulfillmentStorySchema,
  JourneyPrerequisiteBindingSchema,
  ReadStorySchema,
  ReadStoryStepSchema,
  StoryActivitySchema,
  StorytellingSchema,
  type Storytelling,
  StoryCastBindingSchema,
  StoryFixtureASTSchema,
  StoryForkAnchorSchema,
  StoryInputSlotSchema,
  StoryInstanceOverridesSchema,
  StoryStepASTSchema,
  StoryStepIdSchema,
  StorySchema,
  type DomainModelDocument,
} from '@evidence/schema';
import { entityIdOf } from './resolveRef.js';
import {
  needsCatalogDeletion,
  readCatalog,
  refreshCallers,
  saveCatalog,
} from './authoredCatalog.js';
import { fail } from './guards.js';
import {
  deleteStory,
  deleteJourney,
  removeBusinessStory,
  requireStory,
} from './storyMutations.js';
import { deleteDomainStory } from './domainStoryMutations.js';
import {
  recordAssumptions,
  upsertDisputePlaybacks,
} from './storyReviewMutations.js';
import { EntityRefSchema } from '@evidence/model-core/host-inputs';

const StepDraftSchema = StoryStepASTSchema.extend({
  actorRef: EntityRefSchema,
  workObjectRef: EntityRefSchema,
  targetActorRef: EntityRefSchema.optional(),
});
const CastDraftSchema = z
  .array(StoryCastBindingSchema.extend({ roleRef: EntityRefSchema }))
  .describe('本例中担当指定角色的人或机构的显示名。');
const StorytellingDraft = StorytellingSchema.extend({
  activities: z
    .array(
      StoryActivitySchema.extend({ objectRef: EntityRefSchema.optional() }),
    )
    .optional(),
}).describe(
  '逐句记录业务活动。无 afterStepId 表示发生在首张凭证之前。活动不新增凭证和接口。',
);
const FullStoryDraftSchema = DomainStoryASTSyntaxSchema.extend({
  storytelling: StorytellingDraft.optional(),
  primaryContextRef: EntityRefSchema,
  cast: CastDraftSchema.optional(),
  inputs: z
    .array(StoryInputSlotSchema.extend({ entityRef: EntityRefSchema }))
    .optional(),
  fixtures: z
    .array(StoryFixtureASTSchema.extend({ workObjectRef: EntityRefSchema }))
    .optional()
    .describe(
      '仅用于领域上下文中的参与方或标的物数据种子。已有合同、报价和履约凭证通过 prerequisites 与 basedOn 引用。',
    ),
  steps: z.array(StepDraftSchema).min(1),
});
const StepValues = StepDraftSchema.shape.values.removeDefault();
const StepPatchSchema = StepDraftSchema.partial()
  .required({ id: true })
  .extend({
    basedOn: StepDraftSchema.shape.basedOn.removeDefault().optional(),
    values: StepValues.optional().describe(
      '按顶层字段合并样本值，省略的字段保留。',
    ),
    removeValues: z
      .array(z.string().min(1))
      .min(1)
      .optional()
      .describe('明确要从样本删除的字段名。'),
    replaceValues: StepValues.optional().describe(
      '明确重建时整体替换样本值，空对象清空。',
    ),
  })
  .refine(
    ({ values, removeValues, replaceValues }) =>
      replaceValues === undefined ||
      (values === undefined && removeValues === undefined),
    'replaceValues 不能与 values 或 removeValues 同时使用。',
  )
  .refine(
    ({ values, removeValues }) =>
      !removeValues?.some((key) => Object.hasOwn(values ?? {}, key)),
    '同一步骤不能同时修改和删除同一演练字段。',
  );
const FulfillmentStoryItemSchema = z
  .strictObject({
    kind: z.literal('fulfillment'),
    story: FullStoryDraftSchema.optional(),
    storyId: DomainIdSchema.optional(),
    cast: CastDraftSchema.optional().describe(
      '替换本故事的角色显示名，空数组清空。',
    ),
    storytelling: StorytellingDraft.optional().describe(
      '活动按 id 增补或纠正，注释按 stepId 更新。保留未提及的活动和已保存的凭证。',
    ),
    forkFrom: StoryForkAnchorSchema.optional(),
    steps: z
      .strictObject({
        upsert: z.array(StepPatchSchema).optional(),
        remove: z.array(StoryStepIdSchema).optional(),
        order: z.array(StoryStepIdSchema).min(1).optional(),
      })
      .optional(),
  })
  .refine(
    ({ story, storyId, steps, forkFrom, cast, storytelling }) =>
      story
        ? !storyId && !steps && cast === undefined && !storytelling
        : Boolean(storyId && (steps || cast || storytelling) && !forkFrom),
    '请提交完整 story，或使用 storyId 和 steps、cast 或 storytelling 修改故事。',
  );
const StoryItemSchema = z.discriminatedUnion('kind', [
  FulfillmentStoryItemSchema,
  z.strictObject({
    kind: z.literal('read'),
    story: ReadStorySchema.extend({
      primaryContextRef: EntityRefSchema,
      steps: z
        .array(
          ReadStoryStepSchema.extend({
            actorRef: EntityRefSchema,
            targetEntityRef: EntityRefSchema,
            deniedActorRefs: z.array(EntityRefSchema).optional(),
          }),
        )
        .min(1),
    }),
  }),
  z.strictObject({
    kind: z.literal('domain'),
    story: AggregateStorySchema.extend({
      contextRef: EntityRefSchema,
      rootEntityRef: EntityRefSchema,
      steps: z
        .array(
          DomainStoryStepSchema.extend({
            actingRoleRef: EntityRefSchema,
            entityRef: EntityRefSchema,
          }),
        )
        .min(1),
    }),
  }),
]);
const JourneyDraftSchema = DomainJourneyASTSchema.extend({
  prerequisiteBindings: z
    .array(
      JourneyPrerequisiteBindingSchema.safeExtend({
        instanceOverrides: StoryInstanceOverridesSchema.extend({
          cast: CastDraftSchema.optional().describe(
            '只替换这次故事复用的角色显示名，空数组清空。',
          ),
        }).optional(),
      }),
    )
    .default([]),
});

const StorySourceSchema = z.discriminatedUnion('type', [
  StorySchema,
  BusinessStorySchema,
  DomainStorySchema,
  FulfillmentStorySchema,
]);
const EditStorySourcesInputSchema = z
  .strictObject({
    upsert: StorySourceSchema.array().optional(),
    remove: z
      .strictObject({
        type: z.enum([
          'story',
          'business_story',
          'domain_story',
          'fulfillment_story',
        ]),
        id: DomainIdSchema,
      })
      .array()
      .optional(),
  })
  .refine(
    ({ upsert, remove }) => Boolean(upsert?.length || remove?.length),
    '请提交待保存或删除的故事来源。',
  );

export const UpsertStoriesInputSchema = z
  .strictObject({
    stories: z.array(StoryItemSchema).optional(),
    storySources: EditStorySourcesInputSchema.optional().describe(
      '按 id 整份保存或删除故事（type: story）。引用模型对象使用 UUID。同一批次可同时迁移跨幕绑定与其目标。',
    ),
    journeys: z.array(JourneyDraftSchema).optional(),
    descriptions: z
      .array(
        z.strictObject({
          type: z.enum(['journey', 'story', 'domain_story', 'read_story']),
          id: DomainIdSchema,
          description: z.string().regex(/\S/u).nullable(),
        }),
      )
      .optional()
      .describe('仅更新指定已有故事或旅程的说明；null 清空说明。'),
    assumptions: AssumptionSchema.array().optional(),
    disputePlaybacks: DisputePlaybackSchema.array().optional(),
  })
  .refine(
    ({ storySources, ...input }) =>
      Boolean(storySources) ||
      Object.values(input).some((items) => items?.length),
    '请提交待保存的故事、旅程、假设或争议。',
  );
export const DeleteStoriesInputSchema = z
  .strictObject({
    storyIds: z.array(DomainIdSchema).optional(),
    journeyIds: z.array(DomainIdSchema).optional(),
    cascade: z.boolean().optional(),
    recycleDomainRefs: z.array(EntityRefSchema).optional(),
    deleteJourneys: z.boolean().optional(),
  })
  .refine(
    ({ storyIds, journeyIds }) =>
      Boolean(storyIds?.length || journeyIds?.length),
    '请提交待删除的故事或旅程。',
  );

function resolveStep(
  draft: DomainModelDocument,
  step: z.output<typeof StepDraftSchema>,
) {
  return {
    ...step,
    actorRef: entityIdOf(draft, step.actorRef),
    workObjectRef: entityIdOf(draft, step.workObjectRef),
    ...(step.targetActorRef && {
      targetActorRef: entityIdOf(draft, step.targetActorRef),
    }),
  };
}

function resolveCast(
  draft: DomainModelDocument,
  cast: z.output<typeof CastDraftSchema>,
) {
  return cast.map(({ roleRef, name }) => ({
    roleRef: entityIdOf(draft, roleRef),
    name,
  }));
}

function mergeNarrativeItems<T>(
  old: T[] | undefined,
  incoming: T[],
  key: (entry: T) => string,
) {
  const seen = new Set<string>();
  const merged = new Map(old?.map((item) => [key(item), item]));
  for (const item of incoming) {
    const id = key(item);
    if (seen.has(id)) fail('operator.rejected', `重复的故事活动或注释 '${id}'`);
    seen.add(id);
    merged.set(id, item);
  }
  return [...merged.values()];
}

function resolveNarrative(
  draft: DomainModelDocument,
  patch: z.output<typeof StorytellingDraft>,
  current?: Storytelling,
): Storytelling {
  const { activities, steps, ...scope } = patch;
  return {
    ...current,
    ...scope,
    ...(activities && {
      activities: mergeNarrativeItems(
        current?.activities,
        activities.map((item) =>
          item.objectRef
            ? { ...item, objectRef: entityIdOf(draft, item.objectRef) }
            : item,
        ),
        (item) => item.id,
      ),
    }),
    ...(steps && {
      steps: mergeNarrativeItems(current?.steps, steps, (item) => item.stepId),
    }),
  };
}

function editSteps(
  draft: DomainModelDocument,
  story: z.output<typeof DomainStoryASTSchema>,
  edits: NonNullable<z.output<typeof FulfillmentStoryItemSchema>['steps']>,
) {
  const steps = new Map(story.steps.map((step) => [step.id, step]));
  for (const { removeValues, replaceValues, ...patch } of edits.upsert ?? []) {
    const existing = steps.get(patch.id);
    const values = replaceValues ?? { ...existing?.values, ...patch.values };
    for (const key of removeValues ?? []) {
      if (!Object.hasOwn(values, key))
        fail(
          'operator.rejected',
          `找不到演练字段 ${story.id}#${patch.id}.${key}。`,
        );
      delete values[key];
    }
    const next = StepDraftSchema.parse({ ...existing, ...patch, values });
    steps.set(patch.id, resolveStep(draft, next));
  }
  for (const id of edits.remove ?? []) {
    if (!steps.delete(id)) fail('operator.rejected', `Unknown step '${id}'`);
  }
  const order = edits.order;
  if (
    order &&
    (order.length !== steps.size ||
      new Set(order).size !== steps.size ||
      order.some((key) => !steps.has(key)))
  )
    fail(
      'operator.rejected',
      'Step order must include each local step exactly once',
    );
  return order
    ? order.map((key, index) => ({ ...steps.get(key)!, sequence: index + 1 }))
    : [...steps.values()].sort((a, b) => a.sequence - b.sequence);
}

// Stories and assumptions can reference each other. Validate cross-references
// once all items have been staged in the operator's transaction.
function stageById<T extends { id: string }>(
  items: T[],
  next: T,
  createdIds: string[],
) {
  const index = items.findIndex(({ id }) => id === next.id);
  if (index >= 0) {
    items[index] = next;
    return;
  }
  items.push(next);
  createdIds.push(next.id);
}

/** Compiler-only partitions are adapted at the boundary, never used as the editable baseline. */
function authoredSource(source: z.output<typeof StorySourceSchema>) {
  if (source.type === 'story') return source;
  return storyCatalog({
    businessStories: source.type === 'business_story' ? [source] : [],
    domainStories: source.type === 'domain_story' ? [source] : [],
    fulfillmentStories: source.type === 'fulfillment_story' ? [source] : [],
  })[0]!;
}

/** Compile once after all edits so a target and its callers can change together. */
export function editStorySources(
  draft: DomainModelDocument,
  input: unknown,
  portable = false,
) {
  const { upsert = [], remove = [] } = EditStorySourcesInputSchema.parse(input);
  const stories = new Map(readCatalog(draft).map((story) => [story.id, story]));
  const edits = new Set<string>();
  const generated = new Set(draft.storyLayout?.generated);
  for (const { id, type } of [...remove, ...upsert]) {
    if (edits.has(id))
      fail('operator.rejected', `同一批次不能多次修改故事「${id}」。`);
    edits.add(id);
    if (generated.has(id))
      fail('operator.rejected', `「${id}」是生成的步骤组，请修改原故事。`);
    if (type !== 'story' && stories.has(id)) {
      const kind = draft.businessStories?.some((s) => s.id === id)
        ? 'business_story'
        : draft.domainStories?.some((s) => s.id === id) ||
            draft.readStories.some((s) => s.id === id && s.rootEntityRef)
          ? 'domain_story'
          : 'fulfillment_story';
      if (type !== kind) fail('story.notFound', `找不到 ${type}「${id}」。`);
    }
  }
  for (const { id } of remove)
    if (!stories.delete(id)) fail('story.notFound', `找不到故事「${id}」。`);
  const createdIds: string[] = [];
  for (const source of upsert) {
    const previous = stories.get(source.id);
    if (
      portable &&
      source.type !== 'domain_story' &&
      source.provenance !== (previous ? previous.provenance : 'simulation')
    )
      fail(
        'transaction.invalidSource',
        '不能用模拟建模指令创建或转换真实记录。',
      );
    if (
      source.type !== 'story' &&
      draft.storyLayout?.sources.some((s) => s.id === source.id)
    )
      fail('operator.rejected', `请提交「${source.id}」的完整原故事。`);
    if (!previous) createdIds.push(source.id);
    stories.set(source.id, authoredSource(source));
  }
  saveCatalog(draft, [...stories.values()]);
  return { createdIds };
}

export function stageStoryChanges(
  draft: DomainModelDocument,
  input: Omit<z.output<typeof UpsertStoriesInputSchema>, 'storySources'>,
) {
  const createdIds: string[] = [];
  for (const item of input.stories ?? []) {
    if (item.kind === 'fulfillment') {
      if (!item.story) {
        const story = requireStory(draft, item.storyId!);
        const edited = DomainStoryASTSchema.parse({
          ...story,
          ...(item.cast && { cast: resolveCast(draft, item.cast) }),
          ...(item.storytelling && {
            storytelling: resolveNarrative(
              draft,
              item.storytelling,
              story.storytelling,
            ),
          }),
          ...(item.steps && { steps: editSteps(draft, story, item.steps) }),
        });
        stageById(draft.stories, edited, createdIds);
        continue;
      }
      const source = item.story;
      const next = {
        ...source,
        primaryContextRef: entityIdOf(draft, source.primaryContextRef),
        ...(source.cast && { cast: resolveCast(draft, source.cast) }),
        ...(source.storytelling && {
          storytelling: resolveNarrative(draft, source.storytelling),
        }),
        ...(source.inputs && {
          inputs: source.inputs.map((slot) => ({
            ...slot,
            entityRef: entityIdOf(draft, slot.entityRef),
          })),
        }),
        ...(source.fixtures && {
          fixtures: source.fixtures.map((fact) => ({
            ...fact,
            workObjectRef: entityIdOf(draft, fact.workObjectRef),
          })),
        }),
        steps: source.steps.map((step) => resolveStep(draft, step)),
      };
      const story = DomainStoryASTSchema.parse(
        item.forkFrom
          ? { ...next, kind: 'breach_branch', forkedFrom: item.forkFrom }
          : next,
      );
      stageById(draft.stories, story, createdIds);
    } else if (item.kind === 'domain') {
      const source = item.story;
      draft.domainStories ??= [];
      stageById(
        draft.domainStories,
        {
          ...source,
          contextRef: entityIdOf(draft, source.contextRef),
          rootEntityRef: entityIdOf(draft, source.rootEntityRef),
          steps: source.steps.map((step) => ({
            ...step,
            actingRoleRef: entityIdOf(draft, step.actingRoleRef),
            entityRef: entityIdOf(draft, step.entityRef),
          })),
        },
        createdIds,
      );
    } else {
      const source = item.story;
      const index = draft.readStories.findIndex(({ id }) => id === source.id);
      const current = draft.readStories[index];
      if (!current)
        fail(
          'story.notFound',
          `找不到故事「${source.id}」的查询步骤。请在领域故事或履约故事中新增查询。`,
          [],
          { kind: 'story', reference: source.id },
        );
      if (
        source.fulfillmentStoryRef !== current.fulfillmentStoryRef ||
        source.rootEntityRef !== current.rootEntityRef
      )
        fail('operator.rejected', '请在所属故事中修改查询的归属。');
      draft.readStories[index] = {
        ...source,
        primaryContextRef: entityIdOf(draft, source.primaryContextRef),
        steps: source.steps.map((step) => ({
          ...step,
          actorRef: entityIdOf(draft, step.actorRef),
          targetEntityRef: entityIdOf(draft, step.targetEntityRef),
          ...(step.deniedActorRefs && {
            deniedActorRefs: step.deniedActorRefs.map((ref) =>
              entityIdOf(draft, ref),
            ),
          }),
        })),
      };
    }
  }
  for (const journey of input.journeys ?? []) {
    if (!draft.businessStories?.some(({ id }) => id === journey.id))
      createdIds.push(journey.id);
    if (
      !journey.prerequisiteBindings.some(
        ({ instanceOverrides }) => instanceOverrides?.cast,
      )
    ) {
      upsertStoryComposition(draft, journey);
      continue;
    }
    const prerequisiteBindings = journey.prerequisiteBindings.map((binding) => {
      const overrides = binding.instanceOverrides;
      return overrides?.cast
        ? {
            ...binding,
            instanceOverrides: {
              ...overrides,
              cast: resolveCast(draft, overrides.cast),
            },
          }
        : binding;
    });
    upsertStoryComposition(
      draft,
      DomainJourneyASTSchema.parse({ ...journey, prerequisiteBindings }),
    );
  }
  if (draft.storyLayout && (input.stories?.length || input.journeys?.length)) {
    const edited = new Set(input.journeys?.map((j) => j.id));
    for (const item of input.stories ?? [])
      edited.add(
        item.kind === 'fulfillment'
          ? (item.story?.id ?? item.storyId!)
          : item.story.id,
      );
    refreshCallers(draft, edited);
  }
  for (const { type, id, description } of input.descriptions ?? []) {
    if (
      draft.storyLayout ||
      (type === 'story' && !draft.stories.some((s) => s.id === id))
    ) {
      if (
        (type === 'journey' &&
          !draft.businessStories?.some((s) => s.id === id && s.assembly)) ||
        (type === 'domain_story' &&
          !draft.domainStories?.some((s) => s.id === id)) ||
        (type === 'read_story' && !draft.readStories.some((s) => s.id === id))
      )
        fail(
          'operator.rejected',
          `找不到 ${type} ${id}，请核对目标类型和 ID。`,
        );
      const stories = readCatalog(draft);
      const story = stories.find((s) => s.id === id);
      if (!story) fail('story.notFound', `找不到故事「${id}」。`);
      if (description === null) delete story.description;
      else story.description = description;
      saveCatalog(draft, stories);
      continue;
    }
    const items = {
      journey: draft.businessStories,
      story: draft.stories,
      domain_story: draft.domainStories,
      read_story: draft.readStories,
    }[type];
    const current = items?.find((item) => item.id === id);
    if (!current || (current.type === 'business_story' && !current.assembly))
      fail('operator.rejected', `找不到 ${type} ${id}，请核对目标类型和 ID。`);
    const owner =
      current.type === 'read_story' && current.fulfillmentStoryRef
        ? requireStory(draft, current.fulfillmentStoryRef)
        : current;
    if (description === null) delete owner.description;
    else owner.description = description;
  }
  if (input.assumptions?.length)
    createdIds.push(...recordAssumptions(draft, input.assumptions).createdIds);
  if (input.disputePlaybacks?.length)
    createdIds.push(
      ...upsertDisputePlaybacks(draft, input.disputePlaybacks).createdIds,
    );
  return { createdIds };
}

export function deleteStories(
  draft: DomainModelDocument,
  {
    storyIds = [],
    journeyIds = [],
    recycleDomainRefs,
    ...options
  }: z.output<typeof DeleteStoriesInputSchema>,
) {
  if (draft.storyLayout) {
    for (const id of journeyIds)
      if (!draft.businessStories?.some((s) => s.id === id && s.assembly))
        fail('journey.notFound', `Unknown journey '${id}'`);
    const ids = new Set(journeyIds);
    for (const id of storyIds) if (needsCatalogDeletion(draft, id)) ids.add(id);
    if (ids.size) {
      editStorySources(draft, {
        remove: [...ids].map((id) => ({ type: 'story', id })),
      });
      storyIds = storyIds.filter((id) => !ids.has(id));
      journeyIds = [];
    }
  }
  for (const id of new Set(journeyIds)) deleteJourney(draft, id);
  const refs = recycleDomainRefs?.map((ref) => entityIdOf(draft, ref));
  for (const id of new Set(storyIds)) {
    if (removeBusinessStory(draft, id)) continue;
    if (draft.domainStories?.some((story) => story.id === id))
      deleteDomainStory(draft, id);
    else if (draft.stories.some((story) => story.id === id))
      deleteStory(draft, id, { ...options, recycleDomainRefs: refs });
    else if (draft.readStories.some((story) => story.id === id))
      draft.readStories = draft.readStories.filter((story) => story.id !== id);
    else
      fail('story.notFound', `Unknown story '${id}'`, [], {
        kind: 'story',
        reference: id,
      });
  }
  return { createdIds: [] };
}
