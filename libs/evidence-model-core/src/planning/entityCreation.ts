import {
  ContextEntitySchema,
  EvidenceEntityFieldsSchema,
  ParticipantEntitySchema,
  RoleEntitySchema,
} from '@evidence/schema';
import { z } from 'zod';

export const EntityCreationSchema = z.discriminatedUnion('category', [
  EvidenceEntityFieldsSchema,
  ParticipantEntitySchema.omit({ id: true }),
  RoleEntitySchema.omit({ id: true, capabilities: true }),
  ContextEntitySchema.omit({ id: true }),
]);
export type EntityCreation = z.infer<typeof EntityCreationSchema>;
