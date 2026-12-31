import { isRoleEntity, type EntityAST } from '@evidence/schema';
import type { IssueFacts } from '../story/issueFacts.js';

export function storyCastBindingIssue(
  roleRef: string,
  story: Pick<IssueFacts, 'id' | 'steps'>,
  entities: ReadonlyMap<string, EntityAST>,
): string | undefined {
  if (!isRoleEntity(entities.get(roleRef)))
    return `expected a role at '${roleRef}'`;
  if (
    !story.steps.some(
      ({ actorRef, targetActorRef }) =>
        actorRef === roleRef || targetActorRef === roleRef,
    )
  )
    return `role '${roleRef}' must act or receive in story '${story.id}'`;
  return undefined;
}
