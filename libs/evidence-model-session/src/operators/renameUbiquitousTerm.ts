import { z } from 'zod';
import { isGeneratedStoryComposition } from '@evidence/model-core';
import {
  canonicalStepRef,
  DomainIdSchema,
  EntityIdSchema,
  StoryStepIdSchema,
  type DomainModelDocument,
} from '@evidence/schema';
import { renameEntityMutator } from '../mutations/entityMutations.js';
import { fail, requireEntity } from '../mutations/guards.js';
import { nonEmptyText } from '@evidence/model-core/host-inputs';

export const RenameUbiquitousTermInputSchema = z.strictObject({
  target: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('entity'), entityId: EntityIdSchema }),
    z.strictObject({
      kind: z.literal('activity'),
      storyId: DomainIdSchema,
      stepId: StoryStepIdSchema,
    }),
  ]),
  previousLabel: nonEmptyText,
  label: nonEmptyText,
});

type RenameInput = z.infer<typeof RenameUbiquitousTermInputSchema>;

export function renameUbiquitousTerm(
  draft: DomainModelDocument,
  { target, previousLabel, label }: RenameInput,
) {
  const relatedSteps = new Set<string>();
  const relatedStories = new Set<string>();
  let unambiguous = false;
  if (target.kind === 'entity') {
    const entity = requireEntity(draft, target.entityId);
    if (entity.label !== previousLabel)
      fail('operator.rejected', '术语已被修改，请重新打开后再试。');
    if (entity.label === label) return;
    unambiguous = !draft.entities.some(
      (item) => item.id !== entity.id && item.label === previousLabel,
    );
    renameEntityMutator(draft, { entityId: entity.id, label });
  } else {
    const step = draft.stories
      .find(({ id }) => id === target.storyId)
      ?.steps.find(({ id }) => id === target.stepId);
    if (step?.activity !== previousLabel)
      fail('operator.rejected', '故事动作已被修改，请重新打开后再试。');
    if (step.activity === label) return;
  }
  const escaped = previousLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    previousLabel.match(/^[\p{Script=Latin}\d]/u)
      ? `(?<![\\w-])${escaped}(?![\\w-])`
      : escaped,
    'gu',
  );
  const replace = (text: string) => text.replace(pattern, () => label);
  // Identify generated scenes before changing the titles they mirror.
  const generated = new Map<string, { title: string }[]>();
  for (const business of draft.businessStories ?? []) {
    if (!isGeneratedStoryComposition(draft, business)) continue;
    for (const scene of business.scenes) {
      if (scene.kind === 'narrative' || !scene.title.includes(previousLabel))
        continue;
      const scenes = generated.get(scene.storyRef);
      if (scenes) scenes.push(scene);
      else generated.set(scene.storyRef, [scene]);
    }
  }
  function renameText(story: {
    id: string;
    title: string;
    description?: string;
  }) {
    story.title = replace(story.title);
    if (story.description) story.description = replace(story.description);
    for (const scene of generated.get(story.id) ?? [])
      scene.title = story.title;
  }
  for (const story of draft.stories) {
    let related =
      target.kind === 'entity' &&
      (story.fixtures?.some(
        ({ workObjectRef }) => workObjectRef === target.entityId,
      ) ||
        story.inputs?.some(({ entityRef }) => entityRef === target.entityId));
    for (const step of story.steps) {
      const matches =
        target.kind === 'activity'
          ? step.activity === previousLabel
          : [step.actorRef, step.workObjectRef, step.targetActorRef].includes(
              target.entityId,
            );
      if (matches) {
        related = true;
        relatedSteps.add(canonicalStepRef(story.id, step.id));
        if (target.kind === 'activity') step.activity = label;
      }
      if ((matches || unambiguous) && step.narration)
        step.narration = replace(step.narration);
    }
    if (related) relatedStories.add(story.id);
    if (related || unambiguous) renameText(story);
  }
  for (const story of draft.domainStories ?? []) {
    if (
      target.kind === 'entity' &&
      (unambiguous ||
        story.steps.some((step) =>
          [step.actingRoleRef, step.entityRef].includes(target.entityId),
        ))
    )
      renameText(story);
  }
  for (const business of draft.businessStories ?? []) {
    if (
      business.assembly &&
      (unambiguous || relatedStories.has(business.assembly.rootStoryRef))
    )
      renameText(business);
  }
  const related = ({
    storyId,
    stepId,
  }: {
    storyId: string;
    stepId?: string;
  }) =>
    stepId
      ? relatedSteps.has(canonicalStepRef(storyId, stepId))
      : relatedStories.has(storyId);
  for (const assumption of draft.assumptions ?? []) {
    if (
      !unambiguous &&
      !assumption.targetRefs.some(
        (ref) =>
          related(ref) ||
          (target.kind === 'entity' &&
            ref.entityIds?.includes(target.entityId)),
      )
    )
      continue;
    assumption.summary = replace(assumption.summary);
    assumption.rationale = replace(assumption.rationale);
    assumption.currentChoice = replace(assumption.currentChoice);
    for (const option of assumption.alternatives) {
      option.label = replace(option.label);
      option.businessEffect = replace(option.businessEffect);
    }
  }
  for (const dispute of draft.disputes ?? []) {
    if (
      !unambiguous &&
      !dispute.evidenceChain.some(({ stepRef }) => related(stepRef))
    )
      continue;
    dispute.title = replace(dispute.title);
    dispute.challengerRole = replace(dispute.challengerRole);
    dispute.claim = replace(dispute.claim);
    dispute.verdict = replace(dispute.verdict);
    if (dispute.suggestedGapFix)
      dispute.suggestedGapFix = replace(dispute.suggestedGapFix);
    for (const proof of dispute.evidenceChain) {
      proof.evidenceLabel = replace(proof.evidenceLabel);
      proof.explanation = replace(proof.explanation);
    }
  }
}
