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
  type ChangeCommand,
  type ChangePlan,
  type ModelVersion,
  type PlanDiagnostic,
  type PlanExecutionScope,
} from '@evidence/model-core/change-plan';
import { ModelMutationError } from '../mutations/errors.js';
import {
  executeCommands,
  type CommandObserver,
  type PendingAssumptionChoice,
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

// Only guard fields read before the command's domain schema can run (e.g.
// before identity allocation or reference binding). Do not parse a model twice.
function readablePayload(cmd: ChangeCommand): boolean {
  switch (cmd.op) {
    case 'create':
      return typeof cmd.entity?.key === 'string';
    case 'remove':
      return (
        typeof cmd.ref === 'string' &&
        ['entity', 'relationship', 'rule', 'story', 'journey'].includes(
          cmd.kind,
        )
      );
    case 'declare_fields':
      return Array.isArray(cmd.fields);
    case 'assumption':
      return typeof cmd.assumption?.summary === 'string';
    case 'dispute':
      return typeof cmd.dispute?.title === 'string';
    case 'story':
      return isRecord(cmd.story);
    case 'journey':
      return isRecord(cmd.journey);
    case 'spawn_variation':
      return (
        typeof cmd.sourceStoryId === 'string' &&
        typeof cmd.storyId === 'string' &&
        (cmd.journeyId === undefined || typeof cmd.journeyId === 'string')
      );
    case 'invert_dependency':
      return (
        typeof cmd.targetConfirmationRef === 'string' &&
        typeof cmd.providerConfirmationRef === 'string' &&
        isRecord(cmd.socket) &&
        (cmd.socket.mode === 'auto' ||
          (cmd.socket.mode === 'reuse' && typeof cmd.socket.ref === 'string') ||
          (cmd.socket.mode === 'create' &&
            typeof cmd.socket.label === 'string'))
      );
    case 'rule':
      if (
        !cmd.rule ||
        typeof cmd.rule.label !== 'string' ||
        !(cmd.rule.kind === 'derivation'
          ? typeof cmd.rule.target?.attribute === 'string'
          : isRecord(cmd.rule.trigger))
      )
        return false;
      return readableBindings(cmd.rule.bindings);
    case 'change_rule':
      return cmd.expression === undefined
        ? cmd.bindings === undefined && Array.isArray(cmd.counterexamples)
        : typeof cmd.expression === 'string' && readableBindings(cmd.bindings);
    default:
      return true;
  }
}

function readableBindings(value: unknown) {
  return isRecord(value) && Object.values(value).every(isRecord);
}

/** The session binds the baseline. Synchronous operator planners and portable
 * plans share the same envelope checks and isolated candidate execution. */
export function executeChangePlan(
  before: DomainModelDocument,
  plan: ChangePlan,
  scope: PlanExecutionScope,
  maintainReads?: MaintainReads,
  observer?: CommandObserver,
  pendingAssumptionChoice?: PendingAssumptionChoice,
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
    if (!readablePayload(entry.command))
      return {
        status: 'invalid',
        diagnostics: [
          {
            code: 'plan.shape',
            origin: entry.origin,
            message: '建模指令缺少必要字段或字段类型错误。',
          },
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
      pendingAssumptionChoice,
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
        diagnostics: error.issues.map(({ code, message, objectId, path }) => {
          const storyInput = locations.storyInputs.get(path);
          return {
            origin: locations.origin(objectId, path),
            code,
            message,
            ...(storyInput && { storyInput }),
          };
        }),
      };
    if (error instanceof ModelMutationError || error instanceof ZodError)
      return {
        status: 'invalid',
        diagnostics: [
          {
            origin:
              error instanceof ModelMutationError &&
              error.code === 'flow.notFound' &&
              error.location
                ? locations.origin(error.location.objectRef, '')
                : locations.at,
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
