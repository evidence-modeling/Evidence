import { OperatorPlan } from './plan.js';
import { ZodError } from 'zod';
import { DomainModelValidationError } from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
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
  // The schema, planner and receipt belong to the same registered command.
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
