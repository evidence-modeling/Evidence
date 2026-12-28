import { ZodError } from 'zod';
import {
  equalJsonData,
  isRecord,
  type DomainModelDocument,
} from '@evidence/schema';
import { DomainModelValidationError } from '@evidence/model-core';
import {
  CommandOriginSchema,
  MAX_PLAN_OPERATIONS,
  type ChangePlan,
  type ModelVersion,
  type PlanDiagnostic,
  type PlanExecutionScope,
} from '@evidence/model-core/change-plan';
import { ModelMutationError } from '../mutations/errors.js';
import {
  executeCommands,
  type CommandObserver,
} from '../execution/executeCommands.js';
import type {
  MaintainReads,
  PreparedChange,
} from '../execution/executeDraft.js';
import { CommandLocations } from '../execution/locations.js';

export type PlanResult =
  | ({ status: 'applied'; base: ModelVersion } & PreparedChange)
  | { status: 'unchanged'; document: DomainModelDocument }
  | { status: 'stale'; base: ModelVersion }
  | { status: 'invalid'; diagnostics: PlanDiagnostic[] };

/** The session binds the baseline. Synchronous operator planners and portable
 * plans share the same envelope checks and isolated candidate execution. */
export function executeChangePlan(
  before: DomainModelDocument,
  plan: ChangePlan,
  scope: PlanExecutionScope,
  maintainReads?: MaintainReads,
  observer?: CommandObserver,
):
  | Exclude<PlanResult, { status: 'applied' | 'stale' }>
  | ({ status: 'applied' } & PreparedChange) {
  if (!plan.commands.length) return { status: 'unchanged', document: before };
  if (plan.commands.length > MAX_PLAN_OPERATIONS)
    return {
      status: 'invalid',
      diagnostics: [
        {
          origin: CommandOriginSchema.safeParse(
            plan.commands[MAX_PLAN_OPERATIONS]?.origin,
          ).data,
          code: 'plan.invalid',
          message: '变更数量超限。',
        },
      ],
    };
  for (const entry of plan.commands) {
    if (
      !CommandOriginSchema.safeParse(entry?.origin).success ||
      !isRecord(entry.command) ||
      typeof entry.command.op !== 'string' ||
      (entry.stepOrigins !== undefined &&
        (!isRecord(entry.stepOrigins) ||
          Object.values(entry.stepOrigins).some(
            (origin) => !CommandOriginSchema.safeParse(origin).success,
          )))
    )
      return {
        status: 'invalid',
        diagnostics: [
          { code: 'plan.invalid', message: '建模指令或变更来源无效。' },
        ],
      };
  }

  const locations = new CommandLocations(plan.commands[0].origin);
  try {
    const change = executeCommands(
      before,
      plan.commands,
      scope,
      locations,
      maintainReads,
      observer,
    );
    // Replacing an object with equivalent data can still emit an Immer patch.
    // An empty ID diff alone does not exclude manifest edits or reordering.
    return !change.patches.length ||
      (!change.changes.affectedIds.length &&
        equalJsonData(change.document, before))
      ? { status: 'unchanged', document: before }
      : { status: 'applied', ...change };
  } catch (error) {
    // Local operators retain typed exceptions and the diagnostic captured on the draft.
    if (observer) throw error;
    if (error instanceof DomainModelValidationError)
      return {
        status: 'invalid',
        diagnostics: error.issues.map(({ code, message, objectId, path }) => ({
          origin: locations.origin(objectId, path),
          code,
          message,
        })),
      };
    if (error instanceof ModelMutationError || error instanceof ZodError)
      return {
        status: 'invalid',
        diagnostics: [
          {
            origin: locations.at,
            code:
              error instanceof ModelMutationError ? error.code : 'plan.shape',
            message:
              error instanceof ModelMutationError
                ? error.message
                : error.issues[0].message,
          },
        ],
      };
    throw error;
  }
}
