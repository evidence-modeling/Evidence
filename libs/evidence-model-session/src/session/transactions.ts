import type { JsonPatchOperation } from './jsonPatchSchema.js';
import { z } from 'zod';
import {
  equalJsonData,
  isDomainModelDocumentShape,
  type DomainModelDocument,
} from '@evidence/schema';
import { MODEL_OPERATOR_NAMES } from '../operatorLabels.js';
import type {
  ModelOperatorName,
  OperatorCommand,
} from '../operators/registry.js';
import type { EntityIdentity } from '../mutations/entityMutations.js';
import type { OperatorResult } from '../mutations/operators.js';
import { createModelSession } from './createModelSession.js';
import type { MaintainReads } from '../execution/executeDraft.js';
import { ModelMutationError } from '../mutations/errors.js';

/** Records where a transaction originated, independently of operator execution. */
export type OperatorSource = 'ui' | 'agent' | 'mcp';
export type ExternalOperatorSource = Exclude<OperatorSource, 'ui'>;

export interface ModelTransaction<
  TSource extends OperatorSource = OperatorSource,
> {
  readonly operator: ModelOperatorName;
  readonly source: TSource;
  readonly rationale: string;
  readonly patches: readonly JsonPatchOperation[];
  readonly inversePatches: readonly JsonPatchOperation[];
  readonly affectedIds: readonly string[];
  readonly createdIds: readonly string[];
  readonly createdEntities: readonly EntityIdentity[];
}

export type CommittedOperatorTransaction =
  ModelTransaction<ExternalOperatorSource> & {
    /** Digest of the document before this transaction, not the turn's first revision. */
    readonly baselineDigest: string;
  };

export interface ModelPatchRequest {
  readonly operator: ModelOperatorName;
  readonly rationale: string;
  readonly command: OperatorCommand;
  readonly baseline: DomainModelDocument;
}

const OperatorNameSchema = z.enum(MODEL_OPERATOR_NAMES, {
  error: '未知的模型算子。',
});
const ModelOperatorPatchRequestSchema = z.strictObject({
  operator: OperatorNameSchema,
  rationale: z.string().trim().min(1),
  command: z.strictObject({ operator: OperatorNameSchema, input: z.unknown() }),
  // The caller's snapshot is compared as-is, never normalized or used as the draft.
  baseline: z.custom<DomainModelDocument>(isDomainModelDocumentShape),
});

export function prepareCommittedTransaction(
  document: DomainModelDocument,
  request: ModelPatchRequest,
  source: ExternalOperatorSource,
  maintainReads?: MaintainReads,
): {
  document: DomainModelDocument;
  transaction: CommittedOperatorTransaction | null;
  operatorResult: OperatorResult;
} {
  const { operator, command, baseline } =
    ModelOperatorPatchRequestSchema.parse(request);
  if (command.operator !== operator)
    throw new Error('提交的算子名称与命令不一致。');
  if (!equalJsonData(document, baseline))
    throw new ModelMutationError(
      'transaction.stale',
      '模型算子的基线已过期，请重新读取模型后重试。',
    );

  // Prepare replay data in an isolated session. Never publish to the live history here.
  const session = createModelSession({ document, maintainReads });
  const baselineDigest = session.version().digest;
  const {
    document: next,
    result,
    transaction,
  } = session.dispatch(command as OperatorCommand);
  return {
    document: next,
    operatorResult: result,
    transaction: transaction && { ...transaction, source, baselineDigest },
  };
}
