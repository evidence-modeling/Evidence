import { storyExecutionPlan } from '@evidence/model-core';
import { current, isDraft } from 'immer';
import {
  VariationKindSchema,
  type AuthoringCommand,
} from '@evidence/model-core/change-plan';
import type { DomainModelDocument } from '@evidence/schema';
import { storyUsers } from '../session/storySnapshot.js';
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
  const source = storyExecutionPlan(before, sourceStoryId);
  const model = isDraft(draft) ? current(draft) : draft;
  const plan = storyExecutionPlan(model, storyId);
  if (
    !source?.rows.length ||
    source.source.forkedFrom ||
    !plan?.rows.length ||
    plan.source.forkedFrom ||
    before.stories.some(({ id }) => id === storyId)
  )
    fail(
      'operator.rejected',
      '第二例子必须是一条新的可独立演练的故事，不能改写原例。',
    );
  if (storyUsers(model, [sourceStoryId]).has(storyId))
    fail('operator.rejected', '第二例子不能把原例当作前置实例或分叉原件。');

  const kind = VariationKindSchema.optional().safeParse(variationKind);
  if (!kind.success) fail('operator.rejected', '第二例子变化类型无效。');
  if (kind.data === 'pre_contract') {
    const contexts = new Set(plan.rows.map((row) => row.contextRef));
    const [ref] = contexts;
    const context =
      ref && contexts.size === 1 ? requireEntity(draft, ref) : undefined;
    if (
      context?.category !== 'context' ||
      context.kind !== 'pre_contract' ||
      source.rows.some((row) => row.contextRef === ref)
    )
      fail('operator.rejected', '签约前的第二例子需要独立的协商渠道。');
  }

  const story = draft.stories.find(({ id }) => id === storyId)!;
  const owner = draft.stories.find(({ id }) => id === compositionId);
  const assembly = owner?.composition;
  const provides = assembly?.roleBindings?.some(
    ({ providerStoryId }) => providerStoryId === storyId,
  );
  if (
    compositionId !== undefined &&
    (!assembly ||
      before.stories.some(({ id }) => id === compositionId) ||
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
    [story, owner].some((flow) =>
      flow?.tags?.some((value) => value.startsWith('variation:')),
    )
  )
    fail('operator.rejected', '同一新故事或旅程只能通过一个变化申请登记。');
  story.tags = [...(story.tags ?? []), tag];
  if (owner) owner.tags = [...(owner.tags ?? []), tag];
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
