import { z } from 'zod';
import {
  DomainIdSchema,
  EntityIdSchema,
  JsonObjectSchema,
  StoryLocalBindingsSchema,
  StoryPrerequisiteSchema,
  StoryProvenanceSchema,
  StoryReadOriginSchema,
  StoryQueryParametersSchema,
  StoryQueryScopeSchema,
  StoryReadKindSchema,
  StorySourcePositionSchema,
  StoryStepRefSchema,
} from '@evidence/schema';
import { StoryInputSlotSchema, storyOperationFields } from './fields.js';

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
  ...storyOperationFields,
  actorSlot: z.enum(['primary', 'foreign']).optional(),
  operation: DomainOperationSchema,
  activity: z.string().regex(/\S/u).optional(),
  parentRef: StoryStepRefSchema.optional(),
  targetRef: StoryStepRefSchema.optional(),
  uses: StoryLocalBindingsSchema.optional(),
  scope: StoryQueryScopeSchema.optional(),
  entitlementRef: StoryStepRefSchema.optional(),
  readKind: StoryReadKindSchema.optional(),
  halRel: z.string().min(1).optional(),
  queryParams: StoryQueryParametersSchema.optional(),
  sequence: StorySourcePositionSchema.optional(),
  values: JsonObjectSchema.default({}),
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
