import { z } from 'zod';
import { JsonObjectSchema, TimestampSchema } from '../primitives/json.js';
import { DomainIdSchema } from '../primitives/identifiers.js';
import { StoryOperationSchema } from './operation.js';
import {
  StoryInstanceOverridesSchema,
  StoryLocalBindingsSchema,
  StoryQueryParametersSchema,
  StoryQueryScopeSchema,
  StoryReadKindSchema,
  StorySourcePositionSchema,
  StoryStepASTSchema,
  StoryStepIdSchema,
  StoryStepRefSchema,
} from './story.js';
import {
  BusinessStorySchema,
  DomainStorySchema,
  FulfillmentStorySchema,
} from './storySources.js';

const text = z.string().regex(/\S/u);
const ref = DomainStorySchema.shape.contextRef;
const id = StoryStepIdSchema;
const common = {
  kind: z.literal('operation'),
  id,
  activity: text,
  actorRef: ref,
  objectRef: ref,
  deniedActorRefs: z.array(ref).optional(),
  asOf: TimestampSchema.optional(),
  expect: JsonObjectSchema.optional(),
  sequence: StorySourcePositionSchema.optional(),
  contextRef: ref.optional(),
  rootEntityRef: ref.optional(),
  actorSlot: z.enum(['primary', 'foreign']).optional(),
};
const query = {
  scope: StoryQueryScopeSchema,
  entitlementRef: StoryStepRefSchema.optional(),
  queryParams: StoryQueryParametersSchema.optional(),
  readKind: StoryReadKindSchema.optional(),
  halRel: text.optional(),
};
const write = {
  values: JsonObjectSchema.optional(),
  uses: StoryLocalBindingsSchema.optional(),
};
const targetRef = StoryStepRefSchema;
const parentRef = targetRef.optional();
const [create, read, update, remove] = StoryOperationSchema.options;
export const OperationStepSchema = z.union([
  z.strictObject({
    ...common,
    operation: create,
    ...write,
    parentRef,
    basedOn: StoryStepASTSchema.shape.basedOn.unwrap().optional(),
    targetActorRef: ref.optional(),
    narration: StoryStepASTSchema.shape.narration,
    pathParameters: StoryStepASTSchema.shape.pathParameters,
    provenance: StoryStepASTSchema.shape.provenance,
  }),
  z.strictObject({
    ...common,
    operation: read,
    ...query,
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
const metadata = z
  .strictObject(FulfillmentStorySchema.shape)
  .omit({ type: true, steps: true, provenance: true, contextRef: true }).shape;
export const StorySchema = z
  .strictObject({
    ...metadata,
    type: z.literal('story'),
    provenance: BusinessStorySchema.shape.provenance.optional(),
    contextRef: ref.optional(),
    rootEntityRef: ref.optional(),
    composition: BusinessStorySchema.shape.assembly,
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
  .superRefine(({ scenes, kind, forkedFrom }, ctx) => {
    if ((kind === 'breach_branch') !== (forkedFrom !== undefined))
      ctx.addIssue({
        code: 'custom',
        path: ['forkedFrom'],
        message:
          'Only breach branches declare a fork, and they must declare one',
      });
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
