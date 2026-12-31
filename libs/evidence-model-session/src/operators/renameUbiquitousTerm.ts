import { z } from 'zod';
import {
  isGeneratedStoryComposition,
  storyExecutionIndex,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  DomainIdSchema,
  EntityIdSchema,
  StoryStepIdSchema,
  type DomainModelDocument,
} from '@evidence/schema';
import { readCatalog, saveCatalog } from '../mutations/authoredCatalog.js';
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
  const catalog = readCatalog(draft);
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
    const step = catalog
      .find((s) => s.id === target.storyId)
      ?.scenes.flatMap((s) => s.steps)
      .find((s) => s.id === target.stepId);
    if (step?.kind !== 'operation' || step.activity !== previousLabel)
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
  // Only generated presentations mirror the source title. Custom scene titles are authored prose.
  const automatic = new Set(
    storyExecutionIndex(draft)
      .businessStories.filter((s) => isGeneratedStoryComposition(draft, s))
      .map((s) => s.id),
  );
  function renameText(story: (typeof catalog)[number]) {
    const prior = story.title;
    story.title = replace(prior);
    if (story.description) story.description = replace(story.description);
    const main = story.scenes[0];
    if (
      story.scenes.length === 1 &&
      main?.id === 'main' &&
      main.title === prior
    )
      main.title = story.title;
  }
  for (const story of catalog) {
    let relevant =
      target.kind === 'entity' &&
      (story.fixtures?.some((f) => f.workObjectRef === target.entityId) ||
        Object.values(story.inputs).includes(target.entityId));
    for (const scene of story.scenes)
      for (const step of scene.steps) {
        if (step.kind !== 'operation') continue;
        const matches =
          target.kind === 'activity'
            ? step.activity === previousLabel
            : step.actorRef === target.entityId ||
              step.objectRef === target.entityId ||
              ('targetActorRef' in step &&
                step.targetActorRef === target.entityId);
        if (matches) {
          relevant = true;
          relatedSteps.add(canonicalStepRef(story.id, step.id));
          if (target.kind === 'activity') step.activity = label;
        }
        if ((matches || unambiguous) && 'narration' in step && step.narration)
          step.narration = replace(step.narration);
      }
    if (relevant) relatedStories.add(story.id);
    if (!story.composition && (relevant || unambiguous)) renameText(story);
  }
  const titles = new Map(catalog.map((s) => [s.id, s.title]));
  for (const story of catalog) {
    if (!story.composition) continue;
    if (unambiguous || relatedStories.has(story.composition.rootStoryRef))
      renameText(story);
    if (automatic.has(story.id))
      for (const scene of story.scenes) {
        const step = scene.steps[0];
        if (step?.kind === 'reference')
          scene.title = titles.get(step.storyRef) ?? scene.title;
      }
  }
  if (catalog.length) saveCatalog(draft, catalog);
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
