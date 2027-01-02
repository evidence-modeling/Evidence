import { z } from 'zod';
import {
  DomainIdSchema,
  EntityIdSchema,
  StoryCastSchema,
  StoryFixtureASTSchema,
  StoryForkAnchorSchema,
  StoryKind,
  StoryPrerequisiteSchema,
  StoryProvenanceSchema,
  StoryQueryParametersSchema,
  StoryQueryScopeSchema,
  StoryReadKindSchema,
  StoryReadOriginSchema,
  StorySourcePositionSchema,
  StoryStepRefSchema,
} from '@evidence/schema';
import { StoryInputSlotSchema, storyOperationFields } from './fields.js';

export const QueryOperationSchema = z.strictObject({
  ...storyOperationFields,
  operation: z.enum(['read', 'list']),
  sequence: StorySourcePositionSchema,
  sourcePosition: StorySourcePositionSchema.optional(),
  actorSlot: z.enum(['primary', 'foreign']).optional(),
  activity: z.string().regex(/\S/u).optional(),
  readKind: StoryReadKindSchema,
  scope: StoryQueryScopeSchema.optional(),
  entitlementRef: StoryStepRefSchema.optional(),
  parentRef: StoryStepRefSchema.optional(),
  targetRef: StoryStepRefSchema.optional(),
  halRel: z.string().min(1).optional(),
  queryParams: StoryQueryParametersSchema.optional(),
});
export const QueryProgramSchema = z.strictObject({
  id: DomainIdSchema,
  title: z.string().regex(/\S/u),
  origin: StoryReadOriginSchema,
  primaryContextRef: EntityIdSchema,
  evidenceStoryRef: DomainIdSchema.optional(),
  rootEntityRef: EntityIdSchema.optional(),
  description: z.string().optional(),
  tags: z.array(z.string().min(1)).optional(),
  inputs: z.array(StoryInputSlotSchema).optional(),
  prerequisites: z.array(StoryPrerequisiteSchema).optional(),
  kind: StoryKind.schema.optional(),
  forkedFrom: StoryForkAnchorSchema.optional(),
  provenance: StoryProvenanceSchema.optional(),
  cast: StoryCastSchema.optional(),
  fixtures: z.array(StoryFixtureASTSchema).optional(),
  notes: z.string().regex(/\S/u).optional(),
  assumptionRefs: z.array(DomainIdSchema).optional(),
  steps: z.array(QueryOperationSchema).min(1),
});
export type QueryProgram = z.infer<typeof QueryProgramSchema>;
export type QueryOperation = z.infer<typeof QueryOperationSchema>;
