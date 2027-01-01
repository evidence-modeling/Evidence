import { z } from 'zod';
import { DomainIdSchema, EntityIdSchema } from '../primitives/identifiers.js';
import { JsonObjectSchema } from '../json/json.js';
import { TimestampSchema } from '../primitives/timestamp.js';
import { StoryOperationSchema } from './operation.js';
import {
  StoryStepIdSchema,
  StoryStepRefSchema,
  StoryLocalBindingsSchema,
} from './references.js';
import {
  CompositionPrerequisiteBindingSchema,
  CompositionRoleBindingSchema,
} from './composition.js';
import {
  StoryCastSchema,
  StoryFixtureASTSchema,
  StoryForkAnchorSchema,
  StoryKindSchema,
  StoryInstanceOverridesSchema,
  StoryReadKindSchema,
  storyStepError,
  StoryPrerequisiteSchema,
  StoryQueryParametersSchema,
  StoryQueryScopeSchema,
  StoryReadOriginSchema,
  StorySourcePositionSchema,
  StoryDependenciesSchema,
  StoryNarrationSchema,
  StoryPathParametersSchema,
  StoryProvenanceSchema,
  StorytellingSchema,
  type StoryForkAnchor,
  type StoryKind,
} from './fields.js';

const storyText = z.string().regex(/\S/u);
const storyEntityRef = z.union([
  EntityIdSchema,
  z
    .string()
    .regex(
      /^(?![0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$)[a-z0-9]+(?:-[a-z0-9]+)*$/u,
    ),
]);

const storyHeader = {
  id: DomainIdSchema,
  title: storyText,
  inputs: z.record(StoryStepIdSchema, storyEntityRef),
  tags: z.array(z.string().min(1)).optional(),
  description: z.string().optional(),
};
const storyDependencyFields = {
  origin: StoryReadOriginSchema.optional(),
  prerequisites: z.array(StoryPrerequisiteSchema).optional(),
};
const storyBranchFields = {
  kind: StoryKindSchema.optional(),
  forkedFrom: StoryForkAnchorSchema.optional(),
};
const storyDetailFields = {
  cast: StoryCastSchema.optional(),
  fixtures: z.array(StoryFixtureASTSchema).optional(),
  storytelling: StorytellingSchema.optional(),
  notes: storyText.optional(),
  assumptionRefs: z.array(DomainIdSchema).optional(),
};
const storySourceProvenance = z.enum(['simulation', 'record']);
const storyComposition = z.strictObject({
  rootStoryRef: DomainIdSchema,
  prerequisites: z.array(DomainIdSchema).optional(),
  prerequisiteBindings: z
    .array(CompositionPrerequisiteBindingSchema)
    .optional(),
  roleBindings: z.array(CompositionRoleBindingSchema).optional(),
  status: z.literal('NEEDS_REBIND').optional(),
});

function validateStoryFork(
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

const storyStepHeader = {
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
const storyActorSlot = z.enum(['primary', 'foreign']).optional();
const storyQueryFields = {
  scope: StoryQueryScopeSchema,
  queryParams: StoryQueryParametersSchema.optional(),
  halRel: storyText.optional(),
};
const storyWriteFields = {
  values: JsonObjectSchema.optional(),
  uses: StoryLocalBindingsSchema.optional(),
};
export const storyIssueFields = {
  basedOn: StoryDependenciesSchema.optional(),
  targetActorRef: storyEntityRef.optional(),
  narration: StoryNarrationSchema.optional(),
  pathParameters: StoryPathParametersSchema.optional(),
  provenance: StoryProvenanceSchema.optional(),
};

const id = StoryStepIdSchema;
const common = {
  kind: z.literal('operation'),
  ...storyStepHeader,
  objectRef: storyEntityRef,
  ...storyStepOptions,
  contextRef: storyEntityRef.optional(),
  rootEntityRef: storyEntityRef.optional(),
  actorSlot: storyActorSlot,
};
const targetRef = StoryStepRefSchema;
const parentRef = targetRef.optional();
const [create, read, update, remove] = StoryOperationSchema.options;
export const OperationStepSchema = z.union([
  z.strictObject(
    {
      ...common,
      operation: create,
      ...storyWriteFields,
      parentRef,
      ...storyIssueFields,
    },
    { error: storyStepError },
  ),
  z.strictObject({
    ...common,
    operation: read,
    scope: storyQueryFields.scope,
    entitlementRef: StoryStepRefSchema.optional(),
    queryParams: storyQueryFields.queryParams,
    readKind: StoryReadKindSchema.optional(),
    halRel: storyQueryFields.halRel,
    targetRef: targetRef.optional(),
    parentRef,
  }),
  z.strictObject({
    ...common,
    operation: update,
    targetRef,
    ...storyWriteFields,
  }),
  z.strictObject({
    ...common,
    operation: remove,
    targetRef,
    uses: storyWriteFields.uses,
  }),
]);
export type OperationStep = z.infer<typeof OperationStepSchema>;

export type StoryIssueField = keyof typeof storyIssueFields;

const instanceSteps = StoryInstanceOverridesSchema.shape.steps.unwrap();
export const StoryReferenceOverridesSchema =
  StoryInstanceOverridesSchema.extend({
    narratives: z.record(id, storyText).optional(),
    steps: z
      .record(
        id,
        instanceSteps.valueType.extend({ text: storyText.optional() }),
      )
      .optional(),
  });
export const StoryContentSchema = z.union([
  z.strictObject({ kind: z.literal('narrative'), id, text: storyText }),
  z.strictObject({
    kind: z.literal('reference'),
    id,
    storyRef: DomainIdSchema,
    bindings: StoryLocalBindingsSchema,
    overrides: StoryReferenceOverridesSchema.optional(),
  }),
  OperationStepSchema,
]);
export type StoryContent = z.infer<typeof StoryContentSchema>;
export const StorySchema = z
  .strictObject({
    ...storyHeader,
    ...storyDependencyFields,
    ...storyBranchFields,
    ...storyDetailFields,
    type: z.literal('story'),
    provenance: storySourceProvenance.optional(),
    contextRef: storyEntityRef.optional(),
    rootEntityRef: storyEntityRef.optional(),
    composition: storyComposition.optional(),
    scenes: z
      .array(
        z.strictObject({
          id,
          title: storyText,
          steps: z.array(StoryContentSchema).min(1),
        }),
      )
      .min(1),
  })
  .superRefine(validateStoryFork)
  .superRefine(({ scenes }, ctx) => {
    const sections = new Set<string>();
    const aliases = new Set<string>();
    for (const [i, scene] of scenes.entries()) {
      if (sections.has(scene.id))
        ctx.addIssue({
          code: 'custom',
          path: ['scenes', i, 'id'],
          message: `Duplicate scene: ${scene.id}`,
        });
      sections.add(scene.id);
      for (const [j, step] of scene.steps.entries()) {
        if (aliases.has(step.id) || step.id.startsWith('input.'))
          ctx.addIssue({
            code: 'custom',
            path: ['scenes', i, 'steps', j, 'id'],
            message: `Duplicate or reserved step: ${step.id}`,
          });
        aliases.add(step.id);
      }
    }
  });
export type Story = z.infer<typeof StorySchema>;
export const StoryCatalogSchema = z
  .array(StorySchema)
  .superRefine((stories, ctx) => {
    const ids = new Set<string>();
    for (const [i, story] of stories.entries()) {
      if (ids.has(story.id))
        ctx.addIssue({
          code: 'custom',
          path: [i, 'id'],
          message: `Duplicate story: ${story.id}`,
        });
      ids.add(story.id);
    }
  });
