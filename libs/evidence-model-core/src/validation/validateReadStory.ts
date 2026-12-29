import { isPartyRole, type DomainModelDocument } from '@evidence/schema';
import { createReadStoryResolver } from '../queries/readStorySources.js';
import { addIssue, type IssueContext } from './modelIndex.js';
import { isStoryInputResource } from './storyInputResource.js';
import type { SourceIndex } from './validateStorySources.js';

export function validateReadStories(
  model: DomainModelDocument,
  ctx: IssueContext,
  ids: Set<string>,
  systems: SourceIndex,
) {
  const entities = new Map(model.entities.map((e) => [e.id, e]));
  const resolveReadStory = createReadStoryResolver(model, systems);
  const issuers = new Map(model.stories.map((story) => [story.id, story]));
  const readIds = new Set<string>();
  for (const [i, story] of model.readStories.entries()) {
    const issue = (path: (string | number)[], message: string) =>
      addIssue(
        ctx,
        'readStory.invalid',
        ['readStories', i, ...path],
        message,
        story.id,
      );
    const owner =
      story.fulfillmentStoryRef && issuers.get(story.fulfillmentStoryRef);
    const grouped = !!owner && owner.id === story.id;
    if (readIds.has(story.id) || (ids.has(story.id) && !grouped))
      issue(['id'], 'Duplicate story ID.');
    readIds.add(story.id);
    ids.add(story.id);
    if (
      story.fulfillmentStoryRef !== undefined &&
      (!grouped ||
        owner.primaryContextRef !== story.primaryContextRef ||
        story.rootEntityRef !== undefined)
    )
      issue(
        ['fulfillmentStoryRef'],
        'Expected the same fulfillment story ID and context as the issue steps.',
      );
    const inputIds = new Set<string>();
    for (const [j, input] of (story.inputs ?? []).entries()) {
      const id = input.sourceId ?? input.id;
      if (inputIds.has(id)) issue(['inputs', j, 'id'], 'Duplicate input ID.');
      inputIds.add(id);
      if (!isStoryInputResource(entities.get(input.entityRef)))
        issue(
          ['inputs', j, 'entityRef'],
          'Expected a resource or evidence input.',
        );
    }
    if (entities.get(story.primaryContextRef)?.category !== 'context')
      issue(['primaryContextRef'], 'Unknown read context.');
    const { steps, prerequisiteIssues } = resolveReadStory(story);
    for (const { index, prefix, reason } of prerequisiteIssues)
      if (reason !== 'needsRebind')
        issue(['prerequisites', index], `Invalid prerequisite ${prefix}.`);
    const seen = new Set<string>(),
      seq = new Set<number>();
    for (const { step, index, source } of steps) {
      const fail = (msg: string) => issue(['steps', index], msg);
      if (seen.has(step.id) || seq.has(step.sequence))
        fail('Duplicate step ID or sequence.');
      const target = entities.get(step.targetEntityRef);
      if (!target || !['participant', 'evidence'].includes(target.category))
        fail('Expected a readable resource.');
      if (entities.get(step.actorRef)?.category !== 'role')
        fail(`Unknown role ${step.actorRef}.`);
      for (const [k, denied] of (step.deniedActorRefs ?? []).entries())
        if (!isPartyRole(entities.get(denied)))
          issue(
            ['steps', index, 'deniedActorRefs', k],
            `Expected a denied party role at '${denied}'. A capability or slot cannot read resources or evidence.`,
          );
      if (step.deniedActorRefs?.includes(step.actorRef))
        fail('A reader cannot also be denied.');
      if (step.sourceStepRef !== undefined && !source)
        fail(`Unknown earlier source ${step.sourceStepRef}.`);
      seen.add(step.id);
      seq.add(step.sequence);
    }
  }
}
