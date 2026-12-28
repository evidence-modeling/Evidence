import { OperatorPlan } from './plan.js';
import type { JsonPatchOperation } from '../session/jsonPatchSchema.js';
import type { MaintainReads } from '../execution/executeDraft.js';
import { executeChangePlan } from '../session/changePlan.js';
import { documentChanges } from '../session/documentChanges.js';
import { ZodError } from 'zod';
import { DomainModelValidationError } from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import type { EntityIdentity } from '../mutations/entityMutations.js';
import { ModelMutationError } from '../mutations/errors.js';
import type { OperatorResult } from '../mutations/operators.js';
import { snapshotRecipeResult } from '../session/recipeResult.js';
import {
  MODEL_OPERATORS,
  type ModelOperatorDefinition,
  type ModelOperatorName,
  type OperatorCommand,
  type OperatorResultFor,
} from './registry.js';
import { captureOperatorDiagnostic } from './operatorDiagnostics.js';

export interface OperatorExecutionResult<
  TResult extends OperatorResult = OperatorResult,
  TName extends ModelOperatorName = ModelOperatorName,
> {
  readonly operator: TName;
  readonly rationale: string;
  readonly result: TResult;
  readonly document: DomainModelDocument;
  readonly patches: readonly JsonPatchOperation[];
  readonly inversePatches: readonly JsonPatchOperation[];
  readonly affectedIds: readonly string[];
  readonly createdIds: readonly string[];
  readonly createdEntities: readonly EntityIdentity[];
}

export function planOperator<TName extends ModelOperatorName>(
  document: DomainModelDocument,
  command: OperatorCommand<TName>,
) {
  const { operator } = command;
  if (!Object.hasOwn(MODEL_OPERATORS, operator))
    throw new ModelMutationError(
      'operator.unknown',
      `未知的模型算子 ${operator}。`,
    );
  // The parser, implementation and summarizer are selected together.
  const def = MODEL_OPERATORS[operator] as ModelOperatorDefinition;

  const parsed = def.inputSchema.safeParse(command.input);
  if (!parsed.success) {
    captureOperatorDiagnostic(parsed.error, command.input, document);
    throw parsed.error;
  }
  const input = parsed.data;
  const onError = (error: unknown, draft: DomainModelDocument) => {
    captureOperatorDiagnostic(error, input, document, draft);
    if (
      !(
        error instanceof ModelMutationError ||
        error instanceof DomainModelValidationError ||
        error instanceof ZodError
      )
    )
      throw new ModelMutationError(
        'operator.rejected',
        error instanceof Error ? error.message : '模型算子被拒绝。',
      );
  };
  // Local plans are built and consumed synchronously against the same snapshot.
  const plan = new OperatorPlan(operator);
  try {
    def.plan(plan, input, document);
  } catch (error) {
    onError(error, document);
    throw error;
  }
  const createdIds: string[] = [];
  let result: OperatorResult = { createdIds };
  return {
    plan,
    observer: {
      onError,
      onResult(value: OperatorResult) {
        if (plan.commands.length === 1) result = snapshotRecipeResult(value);
        else createdIds.push(...value.createdIds);
      },
    },
    receipt() {
      return {
        operator,
        rationale: def.summarize?.(input) ?? def.label,
        result: (def.receipt?.(input, result.createdIds) ??
          result) as OperatorResultFor<TName>,
      };
    },
  };
}

/** Only the trusted operator adapter may opt in to host commands. */
export const operatorScope = {
  contexts: 'all',
  createContexts: true,
  allowHostCommands: true,
} as const;

export function executeOperator<TName extends ModelOperatorName>(
  document: DomainModelDocument,
  command: OperatorCommand<TName>,
  maintainReads?: MaintainReads,
): OperatorExecutionResult<OperatorResultFor<TName>, TName> {
  const { plan, observer, receipt } = planOperator<TName>(document, command);
  const change = executeChangePlan(
    document,
    plan,
    operatorScope,
    maintainReads,
    observer,
  );
  if (change.status === 'invalid')
    throw new ModelMutationError(
      'operator.rejected',
      change.diagnostics[0].message,
    );
  return {
    ...receipt(),
    document: change.document,
    patches: change.status === 'applied' ? change.patches : [],
    inversePatches: change.status === 'applied' ? change.inversePatches : [],
    ...(change.status === 'applied'
      ? change.changes
      : documentChanges(document, document)),
  };
}
