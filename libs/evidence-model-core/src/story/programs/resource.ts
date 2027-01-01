import { z } from 'zod';
import {
  DomainIdSchema,
  EntityIdSchema,
  JsonObjectSchema,
  TimestampSchema,
  StoryLocalBindingsSchema,
  StoryPrerequisiteSchema,
  StoryProvenanceSchema,
  StoryReadOriginSchema,
  StoryQueryParametersSchema,
  StoryQueryScopeSchema,
  StoryReadKindSchema,
  StorySourcePositionSchema,
  StoryStepIdSchema,
  StoryStepRefSchema,
} from '@evidence/schema';
import { StoryInputSlotSchema, StoryDeniedActorsSchema } from './fields.js';

export const DomainOperationSchema = z.enum([
  'create',
  'read',
  'list',
  'update',
  'replace',
  'delete',
]);
export type DomainOperation = z.infer<typeof DomainOperationSchema>;
export const ResourceOperationSchema = z.strictObject({
  id: StoryStepIdSchema,
  actingRoleRef: EntityIdSchema,
  actorSlot: z.enum(['primary', 'foreign']).optional(),
  entityRef: EntityIdSchema,
  operation: DomainOperationSchema,
  activity: z.string().regex(/\S/u).optional(),
  parentStepRef: StoryStepRefSchema.optional(),
  targetStepRef: StoryStepRefSchema.optional(),
  uses: StoryLocalBindingsSchema.optional(),
  deniedActorRefs: StoryDeniedActorsSchema.optional(),
  scope: StoryQueryScopeSchema.optional(),
  entitlementRef: StoryStepRefSchema.optional(),
  readKind: StoryReadKindSchema.optional(),
  halRel: z.string().min(1).optional(),
  queryParams: StoryQueryParametersSchema.optional(),
  sequence: StorySourcePositionSchema.optional(),
  asOf: TimestampSchema.optional(),
  values: JsonObjectSchema.default({}),
  expect: JsonObjectSchema.optional(),
});
export type ResourceOperation = z.infer<typeof ResourceOperationSchema>;

export const ResourceProgramSchema = z.strictObject({
  id: DomainIdSchema,
  title: z.string().regex(/\S/u),
  contextRef: EntityIdSchema,
  rootEntityRef: EntityIdSchema,
  provenance: StoryProvenanceSchema.optional(),
  inputs: z.array(StoryInputSlotSchema).optional(),
  origin: StoryReadOriginSchema.optional(),
  prerequisites: z.array(StoryPrerequisiteSchema).optional(),
  steps: z.array(ResourceOperationSchema).min(1),
  tags: z.array(z.string().min(1)).optional(),
  description: z.string().optional(),
});
export type ResourceProgram = z.infer<typeof ResourceProgramSchema>;
