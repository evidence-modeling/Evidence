import { z } from 'zod';
import { EntityIdSchema } from './entity.js';
import {
  StoryDeniedActorsSchema,
  StoryInputSlotSchema,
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
} from './story.js';
import { DomainIdSchema } from '../primitives/identifiers.js';
import { JsonObjectSchema, TimestampSchema } from '../primitives/json.js';

export const DomainOperationSchema = z.enum([
  'create',
  'read',
  'list',
  'update',
  'replace',
  'delete',
]);
export type DomainOperation = z.infer<typeof DomainOperationSchema>;
export const DomainStoryStepSchema = z.strictObject({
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
  sourceValues: z.literal(true).optional(),
  expect: JsonObjectSchema.optional(),
});
export type DomainStoryStep = z.infer<typeof DomainStoryStepSchema>;

// Execution representation for a story scoped to one aggregate.
export const AggregateStorySchema = z.strictObject({
  type: z.literal('domain_story'),
  id: DomainIdSchema,
  title: z.string().regex(/\S/u),
  contextRef: EntityIdSchema,
  rootEntityRef: EntityIdSchema,
  provenance: StoryProvenanceSchema.optional(),
  inputs: z.array(StoryInputSlotSchema).optional(),
  origin: StoryReadOriginSchema.optional(),
  prerequisites: z.array(StoryPrerequisiteSchema).optional(),
  sourceOrder: StorySourcePositionSchema.optional(),
  steps: z.array(DomainStoryStepSchema).min(1),
  tags: z.array(z.string().min(1)).optional(),
  description: z.string().optional(),
});
export type AggregateStory = z.infer<typeof AggregateStorySchema>;
