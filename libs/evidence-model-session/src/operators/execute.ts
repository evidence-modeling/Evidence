import type { JsonPatchOperation } from '../session/jsonPatchSchema.js';
import {
  executeDraft,
  type MaintainReads,
  type ReadPolicy,
  type PreparedChange,
} from '../execution/executeDraft.js';
import { executeCommands } from '../execution/executeCommands.js';
import { CommandLocations } from '../execution/locations.js';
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

function readPolicy(command: OperatorCommand): ReadPolicy {
  if (
    command.operator === 'delete_stories' ||
    command.operator === 'rename_flow'
  )
    return 'preserve';
  if (command.operator !== 'upsert_stories') return 'refresh';
  const { stories, journeys, descriptions, assumptions, disputePlaybacks } =
    command.input;
  if (
    descriptions?.length &&
    !journeys?.length &&
    !stories?.length &&
    !assumptions?.length &&
    !disputePlaybacks?.length
  )
    return 'preserve';
  return journeys?.length || stories?.some(({ kind }) => kind !== 'read')
    ? 'rewrite-sources'
    : 'refresh';
}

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

export function executeOperator<TName extends ModelOperatorName>(
  document: DomainModelDocument,
  command: OperatorCommand<TName>,
  maintainReads?: MaintainReads,
): OperatorExecutionResult<OperatorResultFor<TName>, TName>;
export function executeOperator(
  document: DomainModelDocument,
  command: OperatorCommand,
  maintainReads?: MaintainReads,
): OperatorExecutionResult {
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
  let result!: OperatorResult;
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
  let change: PreparedChange;
  if ('plan' in def) {
    // The registered host plans and executes synchronously on this snapshot.
    // No untrusted plan, synthetic revision or separate session is involved.
    const origin = { kind: 'operator', name: operator } as const;
    change = executeCommands(
      document,
      [{ origin, command: def.plan(input) }],
      { contexts: 'all', createContexts: false, allowHostCommands: true },
      new CommandLocations(origin),
      maintainReads,
      {
        onError,
        onResult(value) {
          result = snapshotRecipeResult(value);
        },
      },
    );
  } else {
    change = executeDraft(document, {
      maintainReads,
      reads: readPolicy(command),
      renameFlow: operator === 'rename_flow',
      onError,
      apply(draft) {
        result = snapshotRecipeResult(def.apply(draft, input));
      },
    });
  }
  return {
    operator,
    rationale: def.summarize?.(input, result) ?? def.label,
    result,
    document: change.document,
    patches: change.patches,
    inversePatches: change.inversePatches,
    ...change.changes,
  };
}
