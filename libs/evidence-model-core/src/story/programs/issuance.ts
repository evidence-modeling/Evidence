import { z } from 'zod';
import {
  DomainIdSchema,
  EntityIdSchema,
  JsonObjectSchema,
  TimestampSchema,
  StoryTextSchema,
  StoryStepIdSchema,
  StoryProvenanceSchema,
  StoryDependenciesSchema,
  StoryLocalBindingsSchema,
  StorySourcePositionSchema,
  StoryNarrationSchema,
  StoryPathParametersSchema,
  storyStepError,
  StoryKindSchema,
  StoryReadOriginSchema,
  StoryPrerequisiteSchema,
  StoryCastSchema,
  StoryForkAnchorSchema,
  StoryFixtureASTSchema,
  StorytellingSchema,
} from '@evidence/schema';
import { StoryInputSlotSchema, StoryDeniedActorsSchema } from './fields.js';

const uniqueTexts = z
  .array(StoryTextSchema)
  .refine(
    (values) => new Set(values).size === values.length,
    'must contain unique non-empty strings',
  );

export const StoryStepASTSchema = z.strictObject(
  {
    id: StoryStepIdSchema,
    sequence: z.number().int().min(1),
    actorRef: EntityIdSchema,
    activity: StoryTextSchema.describe(
      '简短中文动词，如“发出”“签发”“出具”“签署”。只写动作本身，不含参与方或单据名称。',
    ),
    workObjectRef: EntityIdSchema,
    targetActorRef: EntityIdSchema.optional(),
    provenance: StoryProvenanceSchema.optional(),
    asOf: TimestampSchema.optional(),
    basedOn: StoryDependenciesSchema.default([]),
    uses: StoryLocalBindingsSchema.optional(),
    deniedActorRefs: StoryDeniedActorsSchema.optional(),
    values: JsonObjectSchema.default({}),
    sourcePosition: StorySourcePositionSchema.optional(),
    narration: StoryNarrationSchema.optional(),
    pathParameters: StoryPathParametersSchema.optional(),
    expect: JsonObjectSchema.optional(),
  },
  { error: storyStepError },
);
export type StoryStepAST = z.infer<typeof StoryStepASTSchema>;

export const IssuanceProgramSyntaxSchema = z
  .object({
    id: DomainIdSchema,
    title: StoryTextSchema,
    kind: StoryKindSchema,
    origin: StoryReadOriginSchema.optional(),
    provenance: StoryProvenanceSchema.optional(),
    primaryContextRef: EntityIdSchema,
    prerequisites: z.array(StoryPrerequisiteSchema).optional(),
    inputs: z.array(StoryInputSlotSchema).optional(),
    cast: StoryCastSchema.optional(),
    tags: uniqueTexts.optional(),
    description: z.string().optional(),
    forkedFrom: StoryForkAnchorSchema.optional(),
    fixtures: z.array(StoryFixtureASTSchema).optional(),
    steps: z.array(StoryStepASTSchema).min(1),
    storytelling: StorytellingSchema.optional(),
    notes: StoryTextSchema.optional(),
    assumptionRefs: z.array(DomainIdSchema).optional(),
  })
  .strict();

export const IssuanceProgramSchema = IssuanceProgramSyntaxSchema.superRefine(
  (story, ctx) => {
    if ((story.kind === 'breach_branch') !== (story.forkedFrom !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['forkedFrom'],
        message:
          story.kind === 'breach_branch'
            ? 'a breach_branch story must declare forkedFrom'
            : 'forkedFrom is only allowed on breach_branch stories',
      });
    }
    const prefixes = new Set([story.id]);
    if (story.forkedFrom) prefixes.add(story.forkedFrom.storyId);
    for (const [index, dependency] of (story.prerequisites ?? []).entries()) {
      const prefix = dependency.alias ?? dependency.storyId;
      if (prefixes.has(prefix))
        ctx.addIssue({
          code: 'custom',
          path: ['prerequisites', index],
          message: `duplicate or reserved dependency prefix '${prefix}'`,
        });
      prefixes.add(prefix);
    }
    const sequences = new Set<number>();
    const seenIds = new Set<string>();
    for (const [index, input] of (story.inputs ?? []).entries()) {
      if (seenIds.has(input.id))
        ctx.addIssue({
          code: 'custom',
          path: ['inputs', index, 'id'],
          message: `duplicate input id '${input.id}' within story '${story.id}'`,
        });
      seenIds.add(input.id);
    }
    for (const [index, fixture] of (story.fixtures ?? []).entries()) {
      if (seenIds.has(fixture.id))
        ctx.addIssue({
          code: 'custom',
          path: ['fixtures', index, 'id'],
          message: `duplicate fixture id '${fixture.id}' within story '${story.id}'`,
        });
      seenIds.add(fixture.id);
    }
    for (const [index, step] of story.steps.entries()) {
      if (sequences.has(step.sequence))
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'sequence'],
          message: 'duplicate step sequence',
        });
      sequences.add(step.sequence);
      if (seenIds.has(step.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'id'],
          message: `duplicate fact id '${step.id}' within story '${story.id}'`,
        });
      }
      seenIds.add(step.id);
    }
    if (story.storytelling) {
      const anchors = new Set(story.steps.map(({ id }) => id));
      for (const collection of ['activities', 'steps'] as const) {
        const keys = new Set<string>();
        for (const [index, entry] of (
          story.storytelling[collection] ?? []
        ).entries()) {
          const key = 'id' in entry ? entry.id : entry.stepId;
          const anchor = 'id' in entry ? entry.afterStepId : entry.stepId;
          const path = ['storytelling', collection, index];
          if (keys.has(key))
            ctx.addIssue({
              code: 'custom',
              path,
              message: `重复的故事活动或注释 '${key}'`,
            });
          if (anchor && !anchors.has(anchor))
            ctx.addIssue({
              code: 'custom',
              path,
              message: `故事活动引用的步骤 '${anchor}' 不存在`,
            });
          keys.add(key);
        }
      }
    }
  },
);
export type IssuanceProgram = z.infer<typeof IssuanceProgramSchema>;
