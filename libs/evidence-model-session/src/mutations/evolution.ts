import { storyExecutionIndex } from '@evidence/model-core';
import {
  VariationKindSchema,
  type AuthoringCommand,
} from '@evidence/model-core/change-plan';
import type { DomainModelDocument } from '@evidence/schema';
import { readCatalog, saveCatalog } from './authoredCatalog.js';
import { modelEntityKeys, uniqueEntityKey } from './entityMutations.js';
import { fail, requireEntity } from './guards.js';
import { roleifyConfirmationMutator } from './operators.js';

export function spawnVariation(
  draft: DomainModelDocument,
  before: DomainModelDocument,
  {
    sourceStoryId,
    storyId,
    variationKind,
    compositionId,
  }: Extract<AuthoringCommand, { op: 'spawn_variation' }>,
) {
  const previous = storyExecutionIndex(before);
  const { issueStories, businessStories } = storyExecutionIndex(draft);
  const source = previous.issueStories.find(({ id }) => id === sourceStoryId);
  const story = issueStories.find(({ id }) => id === storyId);
  if (
    !source ||
    source.kind === 'breach_branch' ||
    !story?.steps.length ||
    story.kind === 'breach_branch' ||
    before.stories.some(({ id }) => id === storyId)
  )
    fail(
      'operator.rejected',
      '第二例子必须是一条新的可独立演练的故事，不能改写原例。',
    );
  const stories = new Map(issueStories.map((item) => [item.id, item]));
  const dependencies = new Set([storyId]);
  for (const id of dependencies) {
    const item = stories.get(id);
    for (const edge of item?.prerequisites ?? [])
      dependencies.add(edge.storyId);
    if (item?.forkedFrom) dependencies.add(item.forkedFrom.storyId);
  }
  if (dependencies.has(sourceStoryId))
    fail('operator.rejected', '第二例子不能把原例当作前置实例或分叉原件。');

  const kind = VariationKindSchema.optional().safeParse(variationKind);
  if (!kind.success) fail('operator.rejected', '第二例子变化类型无效。');
  if (kind.data === 'pre_contract') {
    const context = requireEntity(draft, story.primaryContextRef);
    if (
      context.category !== 'context' ||
      context.kind !== 'pre_contract' ||
      story.primaryContextRef === source.primaryContextRef
    )
      fail('operator.rejected', '签约前的第二例子需要独立的协商渠道。');
  }

  const business = businessStories.find(({ id }) => id === compositionId);
  const assembly = business?.assembly;
  const provides = assembly?.roleBindings?.some(
    ({ providerStoryId }) => providerStoryId === storyId,
  );
  if (
    compositionId !== undefined &&
    (!assembly ||
      previous.businessStories.some(({ id }) => id === compositionId) ||
      !(
        assembly.rootStoryRef === storyId ||
        provides ||
        assembly.prerequisiteBindings?.some(
          ({ providerStoryId }) => providerStoryId === storyId,
        )
      ))
  )
    fail('operator.rejected', '只可登记实际使用第二例子的新旅程。');
  if (kind.data === 'roleify_and_invert_dependency' && !provides)
    fail(
      'operator.rejected',
      '第二个履约方式须绑定到新旅程的一个实际接收环节。',
    );

  const tag = `variation:${sourceStoryId}`;
  if (
    [story, business].some((flow) =>
      flow?.tags?.some((value) => value.startsWith('variation:')),
    )
  )
    fail('operator.rejected', '同一新故事或旅程只能通过一个变化申请登记。');
  const catalog = readCatalog(draft);
  for (const item of [story, business]) {
    if (!item) continue;
    const source = catalog.find((s) => s.id === item.id);
    if (!source)
      fail('operator.rejected', '不能将生成的步骤组登记为独立变体。');
    source.tags = [...(source.tags ?? []), tag];
  }
  saveCatalog(draft, catalog);
  return { createdIds: [storyId] };
}

export function invertDependency(
  draft: DomainModelDocument,
  before: DomainModelDocument,
  targetConfirmationRef: string,
  providerConfirmationRef: string,
  socket: Extract<AuthoringCommand, { op: 'invert_dependency' }>['socket'],
) {
  return roleifyConfirmationMutator(
    draft,
    {
      targetConfirmationRef,
      providerConfirmationRef,
      socket:
        socket.mode === 'create'
          ? {
              mode: 'create',
              key: uniqueEntityKey(
                'role',
                socket.label,
                modelEntityKeys(draft),
              ),
              name: socket.label,
              label: socket.label,
            }
          : socket,
    },
    before,
  );
}
