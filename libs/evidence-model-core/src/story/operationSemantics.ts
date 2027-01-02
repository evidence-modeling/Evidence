import type {
  EntityAST,
  EntityCategory,
  StoryOperation,
  OperationStep,
  StoryEvidenceField,
} from '@evidence/schema';
import type { DomainOperation } from './programs/resource.js';

export type ResolvedOperation = DomainOperation;

type OperationTarget = EntityCategory | Pick<EntityAST, 'category' | 'kind'>;

export function tryResolveOperationSemantics(
  target: OperationTarget,
  operation: StoryOperation,
): ResolvedOperation | undefined {
  const category = typeof target === 'string' ? target : target.category;
  if (category === 'role' && typeof target !== 'string')
    return target.kind === 'evidence' && operation.action === 'create'
      ? 'create'
      : undefined;
  if (category !== 'participant' && category !== 'evidence') return undefined;
  switch (operation.action) {
    case 'create':
      return 'create';
    case 'read':
      return operation.cardinality === 'many' ? 'list' : 'read';
    case 'update':
      if (category === 'evidence') return undefined;
      return operation.mode === 'full' ? 'replace' : 'update';
    case 'delete':
      return category === 'participant' ? 'delete' : undefined;
  }
}

export function resolveOperationSemantics(
  target: OperationTarget,
  operation: StoryOperation,
): ResolvedOperation {
  const method = tryResolveOperationSemantics(target, operation);
  if (method !== undefined) return method;
  const category = typeof target === 'string' ? target : target.category;
  throw new Error(`Cannot ${operation.action} a ${category} node`);
}

export function storyOperation(operation: ResolvedOperation): StoryOperation {
  switch (operation) {
    case 'create':
      return { action: 'create' };
    case 'list':
    case 'read':
      return {
        action: 'read',
        cardinality: operation === 'read' ? 'one' : 'many',
      };
    case 'replace':
    case 'update':
      return {
        action: 'update',
        mode: operation === 'replace' ? 'full' : 'partial',
      };
    case 'delete':
      return { action: 'delete' };
  }
}

type StepFields<Action extends OperationStep['operation']['action']> = Omit<
  Extract<OperationStep, { operation: { action: Action } }>,
  'kind' | 'objectRef' | 'operation' | 'contextRef' | 'rootEntityRef'
>;
type CreateFields = StepFields<'create'>;
type QueryFields = StepFields<'read'>;
type Query = Omit<
  QueryFields,
  'actorSlot' | 'targetRef' | 'parentRef' | 'readKind'
> &
  (
    | {
        operation: 'read';
        targetRef?: string | undefined;
        readKind?:
          | 'canonical_detail'
          | 'contextual_detail'
          | 'async_poll_result'
          | undefined;
      }
    | {
        operation: 'list';
        parentRef?: string | undefined;
        readKind?: 'contextual_collection' | 'top_level_collection' | undefined;
      }
  );

export type ResolvedOperationStep =
  | ({ objectRef: string; objectKind: 'resource' } & (
      | (Omit<CreateFields, StoryEvidenceField> & {
          operation: 'create';
        })
      | (Query & Pick<QueryFields, 'actorSlot'>)
      | (StepFields<'update'> & { operation: 'update' })
      | (StepFields<'update'> & { operation: 'replace' })
      | (StepFields<'delete'> & { operation: 'delete' })
    ))
  | ({ objectRef: string; objectKind: 'evidence' } & (
      | (Omit<CreateFields, 'actorSlot' | 'parentRef'> & {
          operation: 'create';
        })
      | Query
    ));

export function isEvidenceCreation<T extends ResolvedOperationStep>(
  step: T,
): step is Extract<T, { operation: 'create'; objectKind: 'evidence' }> {
  return step.operation === 'create' && step.objectKind === 'evidence';
}

export function isStoryNavigationRead(step: {
  operation: string;
  readKind?: string | undefined;
  halRel?: string | undefined;
}): boolean {
  return (
    step.operation === 'read' &&
    (step.readKind === 'async_poll_result' ||
      (step.readKind !== undefined && step.halRel !== undefined))
  );
}

export function expectedStoryRejectionStatus(step: {
  expect?: Readonly<Record<string, unknown>> | undefined;
}): number | undefined {
  const status = step.expect?.['$.status'];
  return typeof status === 'number' && status >= 400 ? status : undefined;
}
