import type { $ZodIssueCustom } from 'zod/v4/core';
import type { EntityAST, RelationshipAST, RuleAST } from '@evidence/schema';
import type { ValidationCode } from './errors.js';
import type {
  StoryExecutionPlan,
  StoryExecutionRow,
} from '../story/executionPlan.js';

export interface InlineScope {
  readonly local: ReadonlyMap<string, StoryExecutionRow>;
  readonly outputs: ReadonlyMap<string, StoryExecutionRow>;
}

/** A reference call can publish an output, but its local step names do not
 * enter the caller's scope. Only the plan resolves those references. */
export function inlineScopes(plans: readonly StoryExecutionPlan[]) {
  const scopes = new Map<string, InlineScope>();
  for (const plan of plans) {
    if (
      !plan.composite ||
      !plan.source.scenes.some(({ steps }) =>
        steps.some((step) => step.kind === 'operation'),
      )
    )
      continue;
    const local = new Map<string, StoryExecutionRow>();
    const outputs = new Map<string, StoryExecutionRow>();
    for (const row of plan.rows) {
      if (row.storyId === plan.storyId) local.set(row.stepId, row);
      if (row.output?.cardinality === 'one') outputs.set(row.ref, row);
    }
    scopes.set(plan.storyId, { local, outputs });
  }
  return scopes;
}

interface IndexedEntity {
  value: EntityAST;
  position: number;
}

export interface ModelIndex {
  entities: Map<string, IndexedEntity>;
  rules: Map<string, RuleAST>;
  outgoing: ReadonlyMap<string, readonly RelationshipAST[]>;
  targetsOfEvidence: ReadonlySet<string>;
}

export type Path = (string | number)[];
export type IssueContext = {
  addIssue(issue: $ZodIssueCustom & Record<string, unknown>): void;
};

export const addIssue = (
  ctx: IssueContext,
  code: ValidationCode,
  path: Path,
  message: string,
  objectId?: string,
): void => {
  ctx.addIssue({
    code: 'custom',
    path,
    message,
    params: { validationCode: code, ...(objectId ? { objectId } : {}) },
  });
};

export const entityPath = (index: ModelIndex, id: string): Path => {
  const position = index.entities.get(id)?.position;
  return position === undefined ? ['entities'] : ['entities', position];
};

export const entityOf = (
  index: ModelIndex,
  ref: string | undefined,
): EntityAST | undefined =>
  ref === undefined ? undefined : index.entities.get(ref)?.value;
