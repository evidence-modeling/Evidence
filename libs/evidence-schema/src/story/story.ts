import { z } from 'zod';
import { DomainIdSchema } from '../primitives/identifiers.js';
import { defineVocabulary } from '../primitives/vocabulary.js';
import {
  StoryCompositionSchema,
  StoryPrerequisiteSchema,
  StoryReferenceOverridesSchema,
} from './composition.js';
import {
  StoryCastSchema,
  StoryFixtureASTSchema,
  StoryForkAnchorSchema,
  type StoryForkAnchor,
} from './context.js';
import { StorySourceTextSchema, StorytellingSchema } from './narration.js';
import { OperationStepSchema } from './operation.js';
import {
  StoryStepIdSchema,
  StoryLocalBindingsSchema,
  StoryEntityRefSchema,
} from './references.js';

export const StoryKind = defineVocabulary({
  primary: { label: '主故事（Primary）' },
  breach_branch: { label: '违约处置分支（Breach Branch）' },
});
export type StoryKind = z.infer<typeof StoryKind.schema>;

export const StoryReadOriginSchema = z.enum(['ai_derived', 'authored']);

const storyHeader = {
  id: DomainIdSchema,
  title: StorySourceTextSchema,
  inputs: z.record(StoryStepIdSchema, StoryEntityRefSchema),
  tags: z.array(z.string().min(1)).optional(),
  description: z.string().optional(),
};
const storyDependencyFields = {
  origin: StoryReadOriginSchema.optional(),
  prerequisites: z.array(StoryPrerequisiteSchema).optional(),
};
const storyBranchFields = {
  kind: StoryKind.schema.optional(),
  forkedFrom: StoryForkAnchorSchema.optional(),
};
const storyDetailFields = {
  cast: StoryCastSchema.optional(),
  fixtures: z.array(StoryFixtureASTSchema).optional(),
  storytelling: StorytellingSchema.optional(),
  notes: StorySourceTextSchema.optional(),
  assumptionRefs: z.array(DomainIdSchema).optional(),
};
const storySourceProvenance = z.enum(['simulation', 'record']);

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

export const StoryContentSchema = z.union([
  z.strictObject({
    kind: z.literal('narrative'),
    id: StoryStepIdSchema,
    text: StorySourceTextSchema,
  }),
  z.strictObject({
    kind: z.literal('reference'),
    id: StoryStepIdSchema,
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
    contextRef: StoryEntityRefSchema.optional(),
    rootEntityRef: StoryEntityRefSchema.optional(),
    composition: StoryCompositionSchema.optional(),
    scenes: z
      .array(
        z.strictObject({
          id: StoryStepIdSchema,
          title: StorySourceTextSchema,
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
