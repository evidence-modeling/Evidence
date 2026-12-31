import { z } from 'zod';
import { DomainIdSchema } from '../primitives/identifiers.js';
import { StoryOperationSchema } from './operation.js';
import {
  StoryInstanceOverridesSchema,
  StoryLocalBindingsSchema,
  StoryReadKindSchema,
  StoryStepIdSchema,
  StoryStepRefSchema,
  storyStepError,
} from './story.js';
import {
  storyActorSlot,
  storyBranchFields,
  storyComposition,
  storyDependencyFields,
  storyDetailFields,
  storyEntityRef as ref,
  storyHeader,
  storyIssueFields,
  storyQueryFields,
  storySourceProvenance,
  storyStepHeader,
  storyStepOptions,
  storyText as text,
  storyWriteFields as write,
  validateStoryFork,
} from './storyPrimitives.js';

const id = StoryStepIdSchema;
const common = {
  kind: z.literal('operation'),
  ...storyStepHeader,
  objectRef: ref,
  ...storyStepOptions,
  contextRef: ref.optional(),
  rootEntityRef: ref.optional(),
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
      ...write,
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
  z.strictObject({ ...common, operation: update, targetRef, ...write }),
  z.strictObject({ ...common, operation: remove, targetRef, uses: write.uses }),
]);
export type OperationStep = z.infer<typeof OperationStepSchema>;
// Prose belongs to authored references, not to journey prerequisite bindings.
const instanceSteps = StoryInstanceOverridesSchema.shape.steps.unwrap();
export const StoryReferenceOverridesSchema =
  StoryInstanceOverridesSchema.extend({
    narratives: z.record(id, text).optional(),
    steps: z
      .record(id, instanceSteps.valueType.extend({ text: text.optional() }))
      .optional(),
  });
export const StoryContentSchema = z.union([
  z.strictObject({ kind: z.literal('narrative'), id, text }),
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
    contextRef: ref.optional(),
    rootEntityRef: ref.optional(),
    composition: storyComposition.optional(),
    scenes: z
      .array(
        z.strictObject({
          id,
          title: text,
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
