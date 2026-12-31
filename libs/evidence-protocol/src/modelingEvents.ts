import { z } from 'zod';
import {
  ModelingBaseSchema,
  ModelingModeSchema,
  ModelingOperationRefSchema,
  ModelingProposalRefSchema,
  ModelingRefSchema,
  modelingHandle,
} from './modelingRequests.js';
import {
  ModelingCommitSchema,
  ModelingDiagnosticSchema,
  ModelingPreviewSchema,
  ModelingReadObservationSchema,
  consistentVerification,
  modelingVerification,
} from './modelingResponses.js';

export const MODELING_WORKBENCH_VERSION = 1;
const id = z.uuid();
const text = z
  .string()
  .min(1)
  .max(64 * 1024);
const stepRef = z.string().min(1).max(2048);
const variationKind = z.enum(['pre_contract', 'roleify_and_invert_dependency']);
export const ModelingWorkbenchSelectionSchema = z.strictObject({
  flowId: modelingHandle,
  stepRef: stepRef.optional(),
});
export const ModelingSourceLocationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('step'),
    flowId: modelingHandle,
    stepRef: z.string().min(1),
    title: text,
  }),
  z.strictObject({
    kind: z.literal('flow'),
    flowId: modelingHandle,
    title: text,
  }),
  z.strictObject({
    kind: z.literal('entity'),
    entityId: modelingHandle,
    title: text,
  }),
  z.strictObject({
    kind: z.literal('rule'),
    ruleId: modelingHandle,
    title: text,
  }),
  z.strictObject({
    kind: z.literal('fixture'),
    flowId: modelingHandle,
    stepRef: z.string().min(1),
    entityId: modelingHandle,
    title: text,
  }),
]);
export const ModelingWorkbenchSourceSchema = z.strictObject({
  ref: ModelingRefSchema,
  field: text,
  fieldLabel: text.optional(),
  valueType: text.optional(),
  value: z.json(),
  provenance: z.literal('simulation').optional(),
  title: text,
  jump: z.boolean(),
  location: ModelingSourceLocationSchema.optional(),
});
const preview = ModelingPreviewSchema;
const commit = ModelingCommitSchema;
export const ModelingProposalCardSchema = z.strictObject({
  proposalRef: ModelingProposalRefSchema,
  operationId: id,
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  base: ModelingBaseSchema,
  expires: z.int().positive(),
  diff: preview.shape.diff,
  impact: preview.shape.impact,
  facts: z.array(text).min(1).optional(),
});
export const ModelingWorkbenchDecisionSchema = ModelingProposalCardSchema.pick({
  proposalRef: true,
  digest: true,
}).extend({ approved: z.boolean() });

const envelope = {
  version: z.literal(MODELING_WORKBENCH_VERSION),
  taskId: id,
  turnId: id,
  sequence: z.int().positive(),
  base: ModelingBaseSchema,
};
// Drafts point at the latest durable sequence; they never advance it.
const draft = z.strictObject({
  ...envelope,
  kind: z.literal('assistant.draft'),
  update: z.int().positive(),
  text: z.string().max(64 * 1024),
});
const activityCategory = z.enum(['read', 'write', 'check', 'delivery']);
export const ModelingWorkbenchDurableEventSchema = z.discriminatedUnion(
  'kind',
  [
    // Retains sequence continuity without retaining the now inaccessible payload.
    z.strictObject({ ...envelope, kind: z.literal('task.redacted') }),
    z.strictObject({
      ...envelope,
      kind: z.literal('task.activity'),
      activityId: id,
      phase: z.enum(['tool', 'validation', 'answer']),
      status: z.enum(['started', 'completed', 'failed']),
      label: text,
      detail: text.optional(),
      category: activityCategory.optional(),
      operationId: id.optional(),
      items: z
        .array(
          z.strictObject({
            label: text,
            detail: text.optional(),
            category: activityCategory,
            operator: z
              .enum([
                'create',
                'link',
                'represent',
                'revoke_representation',
                'declare_fields',
                'change_access',
                'change_delivery',
                'rename',
                'author_sources',
                'story',
                'journey',
                'spawn_variation',
                'invert_dependency',
                'rule',
                'change_rule',
                'assumption',
                'dispute',
                'remove',
              ])
              .optional(),
          }),
        )
        .max(1024)
        .optional(),
      toolName: text.optional(),
      callId: text.optional(),
      outcome: text.optional(),
      view: text.optional(),
      durationMs: z.number().nonnegative().optional(),
    }),
    z.strictObject({
      ...envelope,
      kind: z.literal('task.started'),
      mode: ModelingModeSchema,
      emlIntent: z.enum(['preview', 'apply']).optional(),
      selection: ModelingWorkbenchSelectionSchema.optional(),
      title: text.optional(),
    }),
    z.strictObject({
      ...envelope,
      kind: z.literal('source.resolved'),
      sources: z.array(ModelingWorkbenchSourceSchema).min(1),
    }),
    z.strictObject({
      ...envelope,
      kind: z.literal('draft.checked'),
      operationId: id,
      rehearsals: preview.shape.rehearsals,
      diff: preview.shape.diff,
      impact: preview.shape.impact,
      gaps: preview.shape.gaps,
      requiredApprovals: preview.shape.requiredApprovals,
    }),
    z.strictObject({
      ...envelope,
      kind: z.literal('task.blocked'),
      operationId: id.optional(),
      reason: z.enum([
        'facts',
        'invalid',
        'approval',
        'stale',
        'unknown',
        'denied',
        'failed',
      ]),
      questions: z.array(text).optional(),
      candidates: z.array(text).optional(),
      diagnostics: z.array(ModelingDiagnosticSchema).optional(),
      code: text.optional(),
      proposal: ModelingProposalCardSchema.optional(),
      operationRef: ModelingOperationRefSchema.optional(),
    }),
    z.strictObject({
      ...envelope,
      kind: z.literal('model.committed'),
      operationId: id,
      checkpoint: ModelingRefSchema,
      changes: z.array(ModelingRefSchema),
      storyChanges: commit.shape.storyChanges,
      locations: z
        .record(modelingHandle, ModelingSourceLocationSchema)
        .optional(),
      steps: z
        .array(
          z.strictObject({
            ref: ModelingRefSchema,
            location: ModelingSourceLocationSchema,
          }),
        )
        .optional(),
      rehearsals: commit.shape.rehearsals,
      checks: commit.shape.checks,
    }),
    z
      .strictObject({
        ...envelope,
        kind: z.literal('rehearsal.finished'),
        mode: z.enum(['replay', 'what_if']),
        provenance: z.literal('simulation').optional(),
        ...modelingVerification,
        firstFailure: ModelingRefSchema.optional(),
        reads: z
          .array(
            z.strictObject({
              ref: ModelingRefSchema,
              read: ModelingReadObservationSchema,
            }),
          )
          .optional(),
        gaps: preview.shape.gaps,
        differences: preview.shape.diff.optional(),
        stepLocations: z
          .record(modelingHandle, ModelingSourceLocationSchema)
          .optional(),
      })
      .refine(
        (run) =>
          consistentVerification(run) && (!run.passed || !run.firstFailure),
      ),
    z.strictObject({
      ...envelope,
      kind: z.literal('task.finished'),
      status: z.enum(['completed', 'blocked', 'cancelled', 'failed']),
      saved: z.boolean(),
      verified: z.boolean(),
      answer: text.optional(),
      /** A suggestion for this read-only prompt, not a write authorization. */
      intent: z.literal('modify_story').optional(),
      // UTF-16 end offsets in the verified answer, never model-supplied markup.
      citationMarks: z
        .array(
          z.strictObject({
            end: z.int().nonnegative().max(65536),
            sources: z.array(z.int().min(1).max(24)).min(1).max(2),
          }),
        )
        .max(3200)
        .optional(),
      cited: z
        .array(z.strictObject({ ref: ModelingRefSchema, field: text }))
        .max(24)
        .optional(),
      unresolved: z.array(text).optional(),
      candidates: z.array(text).max(5).optional(),
    }),
  ],
);
export const ModelingWorkbenchEventSchema = z.discriminatedUnion('kind', [
  ModelingWorkbenchDurableEventSchema,
  draft,
]);
export type ModelingWorkbenchDraft = z.infer<typeof draft>;
export type ModelingWorkbenchEvent = z.infer<
  typeof ModelingWorkbenchEventSchema
>;
export type ModelingWorkbenchSelection = z.infer<
  typeof ModelingWorkbenchSelectionSchema
>;
export type ModelingWorkbenchDecision = z.infer<
  typeof ModelingWorkbenchDecisionSchema
>;
export type ModelingSourceLocation = z.infer<
  typeof ModelingSourceLocationSchema
>;
export type ModelingWorkbenchSource = z.infer<
  typeof ModelingWorkbenchSourceSchema
>;

export const ModelingWorkbenchReviewSchema = z.strictObject({
  revision: ModelingBaseSchema.shape.revision,
  target: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('assumption'),
      id: modelingHandle,
      choice: text.trim().min(1).optional(),
    }),
    z.strictObject({
      kind: z.literal('dispute'),
      id: modelingHandle,
      supplement: z.literal(true).optional(),
    }),
    z
      .strictObject({
        kind: z.literal('field'),
        entityId: modelingHandle,
        fieldName: text,
        challenge: z.literal(true).optional(),
        engineering: z
          .enum(['edit_derivation', 'set_derived', 'restore_derivation'])
          .optional(),
      })
      .refine(
        ({ challenge, engineering }) => !(challenge && engineering),
        'Choose one field action.',
      ),
    z.strictObject({ kind: z.literal('entity'), id: modelingHandle }),
    z.strictObject({ kind: z.literal('relationship'), id: modelingHandle }),
    z.strictObject({
      kind: z.literal('comments'),
      comments: z
        .array(
          z.strictObject({
            storyId: modelingHandle,
            stepId: modelingHandle,
            fieldName: text.optional(),
            comment: z.string().trim().min(1).max(4000),
            stepRef: stepRef.optional(),
          }),
        )
        .min(1)
        .max(50),
    }),
    z
      .strictObject({
        kind: z.literal('variation'),
        variationKind: variationKind.optional(),
        comparisonFlowId: modelingHandle.optional(),
        comparisonStepRef: stepRef.optional(),
      })
      .refine(
        ({ comparisonFlowId, comparisonStepRef }) =>
          !!comparisonFlowId === !!comparisonStepRef,
        'Choose both the comparison flow and its occurrence.',
      ),
    z.strictObject({
      kind: z.literal('comparison'),
      comparisonFlowId: modelingHandle,
      comparisonStepRef: stepRef.optional(),
      variationKind: variationKind.optional(),
    }),
    z.strictObject({
      kind: z.literal('gap'),
      id: z.string().min(1).max(2048),
      entityIds: z.array(modelingHandle).min(1).max(32),
    }),
  ]),
});
export type ModelingWorkbenchReview = z.infer<
  typeof ModelingWorkbenchReviewSchema
>;

export const ModelingWorkbenchActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('prompt'),
    text,
    /** Baseline reviewed before a confirmed W prompt; never grants authority. */
    expectedBase: ModelingBaseSchema.optional(),
    /** Opt-in to Business discussion behavior on a read-only task. */
    business: z.literal(true).optional(),
    review: ModelingWorkbenchReviewSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('eml'),
    program: text,
    intent: z.enum(['preview', 'apply']),
    expectedBase: ModelingBaseSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('repair'),
    /** An assertion about the failed draft, never permission to upgrade it. */
    intent: z.enum(['preview', 'apply']).optional(),
    edits: z
      .array(z.strictObject({ find: text, replace: z.string().max(64 * 1024) }))
      .min(1)
      .max(16),
  }),
  z.strictObject({
    kind: z.literal('replay'),
    wholeFlow: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal('undo'),
    base: ModelingBaseSchema,
    checkpoint: ModelingRefSchema.extend({ kind: z.literal('checkpoint') }),
  }),
  z.strictObject({
    kind: z.literal('what_if'),
    omit: z.array(z.string().min(1).max(2048)).min(1).max(32),
  }),
]);
export type ModelingWorkbenchAction = z.infer<
  typeof ModelingWorkbenchActionSchema
>;
export const ModelingWorkbenchStartSchema = z.strictObject({
  version: z.literal(MODELING_WORKBENCH_VERSION),
  taskId: id,
  turnId: id,
  mode: z.enum(['R', 'W']),
  selection: ModelingWorkbenchSelectionSchema.optional(),
  action: ModelingWorkbenchActionSchema,
});
export type ModelingWorkbenchStart = z.infer<
  typeof ModelingWorkbenchStartSchema
>;
export const ModelingWorkbenchSnapshotSchema = z.strictObject({
  taskId: id,
  sequence: z.int().nonnegative(),
  revision: z.int().nonnegative(),
  events: z.array(ModelingWorkbenchDurableEventSchema),
  draft: draft.optional(),
  active: z.boolean(),
});
export type ModelingWorkbenchSnapshot = z.infer<
  typeof ModelingWorkbenchSnapshotSchema
>;
