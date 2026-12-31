import { z } from 'zod';
import { DomainIdSchema, EntityIdSchema } from '../primitives/identifiers.js';
import { JsonObjectSchema, TimestampSchema } from '../primitives/json.js';
import {
  CompositionPrerequisiteBindingSchema,
  CompositionRoleBindingSchema,
} from './composition.js';
import {
  StoryCastSchema,
  StoryFixtureASTSchema,
  StoryForkAnchorSchema,
  StoryKindSchema,
  StoryLocalBindingsSchema,
  StoryPrerequisiteSchema,
  StoryQueryParametersSchema,
  StoryQueryScopeSchema,
  StoryReadOriginSchema,
  StorySourcePositionSchema,
  StoryStepASTSchema,
  StoryStepIdSchema,
  StorytellingSchema,
  type StoryForkAnchor,
  type StoryKind,
} from './story.js';

export const storyText = z.string().regex(/\S/u);
// Model linking requires a real entity ID. A standalone design can use a
// symbolic name instead, so the source syntax accepts both forms.
export const storyEntityRef = z.union([
  EntityIdSchema,
  z
    .string()
    .regex(
      /^(?![0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$)[a-z0-9]+(?:-[a-z0-9]+)*$/u,
    ),
]);

export const storyHeader = {
  id: DomainIdSchema,
  title: storyText,
  inputs: z.record(StoryStepIdSchema, storyEntityRef),
  tags: z.array(z.string().min(1)).optional(),
  description: z.string().optional(),
};
export const storyDependencyFields = {
  origin: StoryReadOriginSchema.optional(),
  prerequisites: z.array(StoryPrerequisiteSchema).optional(),
};
export const storyBranchFields = {
  kind: StoryKindSchema.optional(),
  forkedFrom: StoryForkAnchorSchema.optional(),
};
export const storyDetailFields = {
  cast: StoryCastSchema.optional(),
  fixtures: z.array(StoryFixtureASTSchema).optional(),
  storytelling: StorytellingSchema.optional(),
  notes: storyText.optional(),
  assumptionRefs: z.array(DomainIdSchema).optional(),
};
export const storySourceProvenance = z.enum(['simulation', 'record']);
export const storyComposition = z.strictObject({
  rootStoryRef: DomainIdSchema,
  prerequisites: z.array(DomainIdSchema).optional(),
  prerequisiteBindings: z
    .array(CompositionPrerequisiteBindingSchema)
    .optional(),
  roleBindings: z.array(CompositionRoleBindingSchema).optional(),
  status: z.literal('NEEDS_REBIND').optional(),
});

export function validateStoryFork(
  {
    kind,
    forkedFrom,
  }: {
    kind?: StoryKind | undefined;
    forkedFrom?: StoryForkAnchor | undefined;
  },
  ctx: z.RefinementCtx,
) {
  if ((kind === 'breach_branch') !== (forkedFrom !== undefined))
    ctx.addIssue({
      code: 'custom',
      path: ['forkedFrom'],
      message: 'Only breach branches declare a fork, and they must declare one',
    });
}

export const storyStepHeader = {
  id: StoryStepIdSchema,
  activity: storyText,
  actorRef: storyEntityRef,
};
export const storyStepOptions = {
  deniedActorRefs: z.array(storyEntityRef).optional(),
  asOf: TimestampSchema.optional(),
  expect: JsonObjectSchema.optional(),
  sequence: StorySourcePositionSchema.optional(),
};
export const storyActorSlot = z.enum(['primary', 'foreign']).optional();
export const storyQueryFields = {
  scope: StoryQueryScopeSchema,
  queryParams: StoryQueryParametersSchema.optional(),
  halRel: storyText.optional(),
};
export const storyWriteFields = {
  values: JsonObjectSchema.optional(),
  uses: StoryLocalBindingsSchema.optional(),
};
export const storyIssueFields = {
  basedOn: StoryStepASTSchema.shape.basedOn.unwrap().optional(),
  targetActorRef: storyEntityRef.optional(),
  narration: StoryStepASTSchema.shape.narration,
  pathParameters: StoryStepASTSchema.shape.pathParameters,
  provenance: StoryStepASTSchema.shape.provenance,
};
