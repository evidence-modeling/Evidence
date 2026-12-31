import { storyExecutionIndex } from '@evidence/model-core';
import { z } from 'zod';
import {
  AssumptionSchema,
  DisputePlaybackSchema,
  DomainIdSchema,
  StorySchema,
  type DomainModelDocument,
} from '@evidence/schema';
import { EntityRefSchema } from '@evidence/model-core/host-inputs';
import { entityIdOf } from './resolveRef.js';
import { needsCatalogDeletion, saveCatalog } from './authoredCatalog.js';
import { fail } from './guards.js';
import { deleteStory } from './storyMutations.js';

const EditStorySourcesInputSchema = z
  .strictObject({
    upsert: StorySchema.array().optional(),
    remove: z
      .strictObject({ type: z.literal('story'), id: DomainIdSchema })
      .array()
      .optional(),
  })
  .refine(
    ({ upsert, remove }) => Boolean(upsert?.length || remove?.length),
    '请提交待保存或删除的故事来源。',
  );

export const UpsertStoriesInputSchema = z
  .strictObject({
    storySources: EditStorySourcesInputSchema.optional().describe(
      '按 id 整份保存或删除故事（type: story）。引用模型对象使用 UUID。同一批次可同时迁移跨幕绑定与其目标。',
    ),
    assumptions: AssumptionSchema.array().optional(),
    disputePlaybacks: DisputePlaybackSchema.array().optional(),
  })
  .refine(
    ({ storySources, ...input }) =>
      Boolean(storySources) ||
      Object.values(input).some((items) => items?.length),
    '请提交待保存的故事、假设或争议。',
  );
export const DeleteStoriesInputSchema = z.strictObject({
  storyIds: z.array(DomainIdSchema).min(1),
  cascade: z.boolean().optional(),
  recycleDomainRefs: z.array(EntityRefSchema).optional(),
  deleteCompositions: z.boolean().optional(),
});

/** Compile once after all edits so a target and its callers can change together. */
export function editStorySources(
  draft: DomainModelDocument,
  input: unknown,
  portable = false,
) {
  const { upsert = [], remove = [] } = EditStorySourcesInputSchema.parse(input);
  const stories = new Map(draft.stories.map((story) => [story.id, story]));
  const edits = new Set<string>();
  const generated = new Set(storyExecutionIndex(draft).generated);
  for (const { id } of [...remove, ...upsert]) {
    if (edits.has(id))
      fail('operator.rejected', `同一批次不能多次修改故事「${id}」。`);
    edits.add(id);
    if (generated.has(id))
      fail('operator.rejected', `「${id}」是生成的步骤组，请修改原故事。`);
  }
  for (const { id } of remove)
    if (!stories.delete(id)) fail('story.notFound', `找不到故事「${id}」。`);
  const createdIds: string[] = [];
  for (const source of upsert) {
    const previous = stories.get(source.id);
    if (
      portable &&
      source.provenance !== (previous ? previous.provenance : 'simulation')
    )
      fail(
        'transaction.invalidSource',
        '不能用模拟建模指令创建或转换真实记录。',
      );
    if (!previous) createdIds.push(source.id);
    stories.set(source.id, source);
  }
  saveCatalog(draft, [...stories.values()]);
  return { createdIds };
}

export function deleteStories(
  draft: DomainModelDocument,
  {
    storyIds,
    recycleDomainRefs,
    ...options
  }: z.output<typeof DeleteStoriesInputSchema>,
) {
  const { readStories } = storyExecutionIndex(draft);
  const direct = new Set<string>();
  const cascade = new Set<string>();
  for (const id of storyIds) {
    if (
      needsCatalogDeletion(draft, id) ||
      readStories.some((s) => s.id === id && !s.fulfillmentStoryRef)
    )
      direct.add(id);
    else if (draft.stories.some((s) => s.id === id)) cascade.add(id);
    else
      fail('story.notFound', `Unknown story '${id}'`, [], {
        kind: 'story',
        reference: id,
      });
  }
  if (direct.size)
    editStorySources(draft, {
      remove: [...direct].map((id) => ({ type: 'story', id })),
    });
  const refs = recycleDomainRefs?.map((ref) => entityIdOf(draft, ref));
  for (const id of cascade)
    deleteStory(draft, id, { ...options, recycleDomainRefs: refs });
  return { createdIds: [] };
}
