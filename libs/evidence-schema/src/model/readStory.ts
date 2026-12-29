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

export const ReadStoryStepSchema = z.strictObject({
  id: StoryStepIdSchema,
  sequence: StorySourcePositionSchema,
  sourcePosition: StorySourcePositionSchema.optional(),
  sourceDefaults: z.array(z.enum(['sequence', 'readKind'])).optional(),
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
export const ReadStorySchema = z.strictObject({
  type: z.literal('read_story'),
  id: DomainIdSchema,
  title: z.string().regex(/\S/u),
  origin: StoryReadOriginSchema,
  implicitOrigin: z.literal(true).optional(),
  sourceOrder: StorySourcePositionSchema.optional(),
  primaryContextRef: EntityIdSchema,
  // A mixed story's header and fact-producing steps belong to the issue index.
  fulfillmentStoryRef: DomainIdSchema.optional(),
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
  steps: z.array(ReadStoryStepSchema).min(1),
});
export type ReadStoryAST = z.infer<typeof ReadStorySchema>;
export type ReadStoryStep = z.infer<typeof ReadStoryStepSchema>;
