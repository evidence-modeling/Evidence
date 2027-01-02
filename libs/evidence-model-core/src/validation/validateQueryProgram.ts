import { type QueryProgram } from '../story/programs/query.js';
import { isPartyRole, type DomainModelDocument } from '@evidence/schema';
import { createQueryResolver } from '../queries/querySources.js';
import { addIssue, type IssueContext } from './modelIndex.js';
import { isStoryInputResource } from './storyInputResource.js';
import { programPath } from './storyIssueLocation.js';

export function validateQueryPrograms(
  model: DomainModelDocument,
  ctx: IssueContext,
  programs: readonly QueryProgram[],
) {
  const entities = new Map(model.entities.map((e) => [e.id, e]));
  const resolveQuery = createQueryResolver(model);
  for (const story of programs) {
    const issue = (path: (string | number)[], message: string) =>
      addIssue(
        ctx,
        'story.query',
        programPath(model, story, path),
        message,
        story.id,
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
    const { steps, prerequisiteIssues } = resolveQuery(story);
    for (const { index, prefix, reason } of prerequisiteIssues) {
      if (reason === 'needsRebind') continue;
      const owner = model.stories.find(({ id }) => id === story.id);
      const isFork =
        owner?.forkedFrom && index === (owner.prerequisites?.length ?? 0);
      issue(
        isFork ? ['forkedFrom'] : ['prerequisites', index],
        `Invalid prerequisite ${prefix}.`,
      );
    }
    const seen = new Set<string>(),
      seq = new Set<number>();
    for (const { step, index, source } of steps) {
      const fail = (msg: string) => issue(['steps', index], msg);
      if (seen.has(step.id) || seq.has(step.sequence))
        fail('Duplicate step ID or sequence.');
      const target = entities.get(step.objectRef);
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
      const field = step.operation === 'list' ? 'parentRef' : 'targetRef';
      const other = step.operation === 'list' ? 'targetRef' : 'parentRef';
      if (step[other] !== undefined)
        issue(
          ['steps', index, other],
          `Unexpected ${other} for ${step.operation}.`,
        );
      if (step[field] !== undefined && !source)
        issue(
          ['steps', index, field],
          `Unknown earlier source ${step[field]}.`,
        );
      seen.add(step.id);
      seq.add(step.sequence);
    }
  }
}
