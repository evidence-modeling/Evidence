import { z } from 'zod';
import type { EntityCategory } from './entity.js';
import type { DomainOperation } from './domainStory.js';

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

export function resolveOperationSemantics(
  category: EntityCategory,
  operation: StoryOperation,
): ResolvedOperation {
  if (category === 'participant' || category === 'evidence') {
    switch (operation.action) {
      case 'create':
        return category === 'participant' ? 'create' : 'issue';
      case 'read':
        return operation.cardinality === 'many' ? 'list' : 'read';
      case 'update':
        if (category === 'participant')
          return operation.mode === 'full' ? 'replace' : 'update';
        break;
      case 'delete':
        if (category === 'participant') return 'delete';
    }
  }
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
