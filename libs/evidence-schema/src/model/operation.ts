import { z } from 'zod';
import type { EntityAST, EntityCategory } from './entity.js';
import type { DomainOperation } from './resourceProgram.js';

/** Source actions. Methods and receipt issuance are properties of the resolved target. */
export const StoryOperationSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create') }),
  z.strictObject({
    action: z.literal('read'),
    cardinality: z.enum(['one', 'many']),
  }),
  z.strictObject({
    action: z.literal('update'),
    mode: z.enum(['partial', 'full']),
  }),
  z.strictObject({ action: z.literal('delete') }),
]);
export type StoryOperation = z.infer<typeof StoryOperationSchema>;
export type ResolvedOperation = DomainOperation | 'issue';

type OperationTarget = EntityCategory | Pick<EntityAST, 'category' | 'kind'>;

/** A receipt slot can stand in for issuance, but is not itself readable. */
export function tryResolveOperationSemantics(
  target: OperationTarget,
  operation: StoryOperation,
): ResolvedOperation | undefined {
  const category = typeof target === 'string' ? target : target.category;
  if (category === 'role' && typeof target !== 'string')
    return target.kind === 'evidence' && operation.action === 'create'
      ? 'issue'
      : undefined;
  if (category !== 'participant' && category !== 'evidence') return undefined;
  switch (operation.action) {
    case 'create':
      return category === 'participant' ? 'create' : 'issue';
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
    case 'issue':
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
