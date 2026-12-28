import { ZodError } from 'zod';
import { isRecord, type DomainModelDocument } from '@evidence/schema';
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
import { executeCommands } from '../execution/executeCommands.js';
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

/** Execute one internal plan. Neither version comparison nor approval relies on
 * caller-supplied write sets. Only the final draft may enter session history. */
export function executeChangePlan(
  before: DomainModelDocument,
  base: ModelVersion,
  plan: ChangePlan,
  scope: PlanExecutionScope,
  maintainReads?: MaintainReads,
): PlanResult {
  if (plan.base.revision !== base.revision || plan.base.digest !== base.digest)
    return { status: 'stale', base };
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
    );
    return change.document === before
      ? { status: 'unchanged', document: before }
      : { status: 'applied', base, ...change };
  } catch (error) {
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
