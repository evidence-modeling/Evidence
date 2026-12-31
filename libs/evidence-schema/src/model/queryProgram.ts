import { z } from 'zod';
import { DomainIdSchema } from '../primitives/identifiers.js';
import { JsonObjectSchema, TimestampSchema } from '../primitives/json.js';
import { EntityIdSchema } from './entity.js';
import {
  StoryCastSchema,
  StoryDeniedActorsSchema,
  StoryFixtureASTSchema,
  StoryForkAnchorSchema,
  StoryInputSlotSchema,
  StoryKindSchema,
  StoryPrerequisiteSchema,
  StoryProvenanceSchema,
  StoryQueryParametersSchema,
  StoryQueryScopeSchema,
  StoryReadKindSchema,
  StoryReadOriginSchema,
  StorySourcePositionSchema,
  StorytellingSchema,
  StoryStepIdSchema,
  StoryStepRefSchema,
} from './story.js';

export const QueryOperationSchema = z.strictObject({
  id: StoryStepIdSchema,
  sequence: StorySourcePositionSchema,
  sourcePosition: StorySourcePositionSchema.optional(),
  actorRef: EntityIdSchema,
  actorSlot: z.enum(['primary', 'foreign']).optional(),
  activity: z.string().regex(/\S/u).optional(),
  readKind: StoryReadKindSchema,
  scope: StoryQueryScopeSchema.optional(),
  entitlementRef: StoryStepRefSchema.optional(),
  asOf: TimestampSchema.optional(),
  targetEntityRef: EntityIdSchema,
  sourceStepRef: StoryStepRefSchema.optional(),
  halRel: z.string().min(1).optional(),
  queryParams: StoryQueryParametersSchema.optional(),
  expect: JsonObjectSchema.optional(),
  deniedActorRefs: StoryDeniedActorsSchema.optional(),
});
export const QueryProgramSchema = z.strictObject({
  id: DomainIdSchema,
  title: z.string().regex(/\S/u),
  origin: StoryReadOriginSchema,
  primaryContextRef: EntityIdSchema,
  // A mixed story's header and fact-producing steps belong to the issue index.
  issuanceRef: DomainIdSchema.optional(),
  // Standalone queries can be authored against either kind of context.
  rootEntityRef: EntityIdSchema.optional(),
  description: z.string().optional(),
  tags: z.array(z.string().min(1)).optional(),
  inputs: z.array(StoryInputSlotSchema).optional(),
  prerequisites: z.array(StoryPrerequisiteSchema).optional(),
  kind: StoryKindSchema.optional(),
  forkedFrom: StoryForkAnchorSchema.optional(),
  provenance: StoryProvenanceSchema.optional(),
  cast: StoryCastSchema.optional(),
  fixtures: z.array(StoryFixtureASTSchema).optional(),
  storytelling: StorytellingSchema.optional(),
  notes: z.string().regex(/\S/u).optional(),
  assumptionRefs: z.array(DomainIdSchema).optional(),
  steps: z.array(QueryOperationSchema).min(1),
});
export type QueryProgram = z.infer<typeof QueryProgramSchema>;
export type QueryOperation = z.infer<typeof QueryOperationSchema>;
