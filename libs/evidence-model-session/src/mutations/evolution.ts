import {
  VariationKindSchema,
  type AuthoringCommand,
} from '@evidence/model-core/change-plan';
import type { DomainModelDocument } from '@evidence/schema';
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
    journeyId,
  }: Extract<AuthoringCommand, { op: 'spawn_variation' }>,
) {
  const source = before.stories.find(({ id }) => id === sourceStoryId);
  const index = draft.stories.findIndex(({ id }) => id === storyId);
  const story = draft.stories[index];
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
  const stories = new Map(draft.stories.map((item) => [item.id, item]));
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

  const journeyIndex = draft.journeys.findIndex(({ id }) => id === journeyId);
  const journey = draft.journeys[journeyIndex];
  const provides = journey?.roleBindings.some(
    ({ providerStoryId }) => providerStoryId === storyId,
  );
  if (
    journeyId !== undefined &&
    (!journey ||
      before.journeys.some(({ id }) => id === journeyId) ||
      !(
        journey.rootStoryId === storyId ||
        provides ||
        journey.prerequisiteBindings.some(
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
    [story, journey].some((flow) =>
      flow?.tags?.some((value) => value.startsWith('variation:')),
    )
  )
    fail('operator.rejected', '同一新故事或旅程只能通过一个变化申请登记。');
  draft.stories[index] = { ...story, tags: [...(story.tags ?? []), tag] };
  if (journey)
    draft.journeys[journeyIndex] = {
      ...journey,
      tags: [...(journey.tags ?? []), tag],
    };
  return { createdIds: [storyId] };
}

export function invertDependency(
  draft: DomainModelDocument,
  targetConfirmationRef: string,
  providerConfirmationRef: string,
  socket: Extract<AuthoringCommand, { op: 'invert_dependency' }>['socket'],
) {
  // A real confirmation alone is not evidence that this receiver accepts it.
  // Require the concrete dependency or an explicitly chosen existing socket.
  const accepts = (ref: string) =>
    draft.relationships.some(
      (edge) =>
        edge.kind === 'references' &&
        (edge.flowKind ?? 'primary') === 'primary' &&
        edge.sourceRef === targetConfirmationRef &&
        edge.targetRef === ref,
    );
  if (
    !accepts(providerConfirmationRef) &&
    !(socket.mode === 'reuse' && accepts(socket.ref))
  )
    fail(
      'operator.rejected',
      '未找到实际的确认引用或明确接收该凭证的已有角色。',
    );

  return roleifyConfirmationMutator(draft, {
    targetConfirmationRef,
    providerConfirmationRef,
    socket:
      socket.mode === 'create'
        ? {
            mode: 'create',
            key: uniqueEntityKey('role', socket.label, modelEntityKeys(draft)),
            name: socket.label,
            label: socket.label,
          }
        : socket,
  });
}
