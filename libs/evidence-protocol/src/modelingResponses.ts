import { z } from 'zod';
import {
  MODELING_INSPECT_MAX_LIMIT,
  ModelingBaseSchema,
  ModelingCheckpointRefSchema,
  ModelingEditIdSchema,
  ModelingEditVersionSchema,
  ModelingModeSchema,
  ModelingOperationIdSchema,
  ModelingOperationRefSchema,
  ModelingProposalRefSchema,
  ModelingRefSchema,
  modelingGuidePath,
  modelingHandle,
  modelingText,
} from './modelingRequests.js';

const count = z.int().nonnegative();
const path = z.array(z.union([z.string(), count]));
export const ModelingDiagnosticSchema = z
  .strictObject({
    code: modelingText,
    message: modelingText.optional(),
    line: z.int().positive(),
    column: z.int().positive(),
    endLine: z.int().positive().optional(),
    endColumn: z.int().positive().optional(),
    candidates: z.array(modelingText).optional(),
    guide: modelingGuidePath.optional(),
    path: path.optional(),
    matches: count.optional(),
  })
  .superRefine(({ line, column, endLine, endColumn }, ctx) => {
    if (endLine === undefined || endColumn === undefined) {
      if (endLine !== undefined || endColumn !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [endLine === undefined ? 'endLine' : 'endColumn'],
          message: 'Both end coordinates are required',
        });
      }
    } else if (endLine < line || (endLine === line && endColumn < column)) {
      ctx.addIssue({
        code: 'custom',
        path: ['endLine'],
        message: 'Diagnostic range ends before it starts',
      });
    }
  });
export type ModelingDiagnostic = z.infer<typeof ModelingDiagnosticSchema>;

const source = z.strictObject({
  ref: ModelingRefSchema,
  field: modelingText,
  value: z.json(),
  fieldLabel: modelingText.optional(),
  valueType: modelingText.optional(),
  provenance: z.literal('simulation').optional(),
});
const sourceOrigin = z.strictObject({
  flow: ModelingRefSchema,
  story: ModelingRefSchema,
  step: ModelingRefSchema,
  evidence: ModelingRefSchema,
  instancePath: z.array(modelingText),
  valueSource: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.enum(['authored', 'instance', 'clock', 'capability']),
    }),
    z.strictObject({
      kind: z.literal('reference'),
      ref: ModelingRefSchema,
      field: modelingText,
    }),
    z.strictObject({
      kind: z.literal('derivation'),
      rule: ModelingRefSchema,
      inputs: z.array(
        z.strictObject({
          ref: ModelingRefSchema,
          field: modelingText,
          binding: modelingText,
          included: z.boolean().optional(),
        }),
      ),
    }),
  ]),
});
export const ModelingImpactSchema = z.strictObject({
  ref: ModelingRefSchema,
  summary: modelingText,
});
export const ModelingGapSchema = z.strictObject({
  code: modelingText,
  message: modelingText,
  ref: ModelingRefSchema.optional(),
});
export const ModelingChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('added'),
    ref: ModelingRefSchema,
    field: modelingText,
    after: z.json(),
  }),
  z.strictObject({
    kind: z.literal('updated'),
    ref: ModelingRefSchema,
    field: modelingText,
    before: z.json(),
    after: z.json(),
  }),
  z.strictObject({
    kind: z.literal('removed'),
    ref: ModelingRefSchema,
    field: modelingText,
    before: z.json(),
  }),
]);
const stale = z.strictObject({
  status: z.literal('stale'),
  base: ModelingBaseSchema,
  reason: modelingText,
});
const denied = z.strictObject({
  status: z.literal('denied'),
  reason: modelingText,
});
const notCommitted = {
  operationId: ModelingOperationIdSchema,
  committed: z.literal(false),
};
const draft = {
  editId: ModelingEditIdSchema,
  editVersion: ModelingEditVersionSchema,
};
// Older durable events contain only the boolean; status is independent of
// transport success and cannot be reconstructed from a localized gap message.
export const modelingVerification = {
  verificationStatus: z
    .enum(['passed', 'failed', 'incomplete', 'narrative_only'])
    .optional(),
  passed: z.boolean(),
  compiledCount: count,
  totalCount: count,
};
const storySummary = z.strictObject({
  kind: z.literal('story'),
  composition: z.literal(true).optional(),
  title: modelingText,
  ...modelingVerification,
});
export function consistentVerification({
  verificationStatus,
  passed,
  compiledCount,
  totalCount,
  gaps,
}: Pick<z.infer<typeof storySummary>, keyof typeof modelingVerification> & {
  gaps?: unknown[];
}) {
  return (
    compiledCount <= totalCount &&
    (verificationStatus === undefined ||
      passed === (verificationStatus === 'passed')) &&
    (verificationStatus !== 'narrative_only' || totalCount === 0) &&
    (!passed ||
      (totalCount > 0 && compiledCount === totalCount && !gaps?.length))
  );
}
// No live handles or source values: this snapshot cannot be cited or navigated.
const candidateRehearsal = storySummary
  .extend({
    gaps: z.array(
      z.strictObject({
        code: modelingText,
        message: modelingText,
        stepId: modelingText.optional(),
        instanceId: modelingText.optional(),
        introduced: z.boolean(),
      }),
    ),
  })
  .refine(consistentVerification)
  .refine(({ passed, gaps }) => passed || gaps.length > 0);
export const ModelingPreviewSchema = z.strictObject({
  ...notCommitted,
  status: z.literal('previewed'),
  rehearsals: z.array(candidateRehearsal).optional(),
  diff: z.array(ModelingChangeSchema),
  impact: z.array(ModelingImpactSchema),
  gaps: z.array(ModelingGapSchema),
  requiredApprovals: z.array(ModelingImpactSchema),
});
const invalid = z.strictObject({
  ...notCommitted,
  ...draft,
  status: z.literal('invalid'),
  diagnostics: z.array(ModelingDiagnosticSchema).min(1),
  repairBlocked: z.literal(true).optional(),
});
const needsFacts = z.strictObject({
  ...notCommitted,
  ...draft,
  status: z.literal('needs_facts'),
  questions: z.array(modelingText).min(1),
  sources: z.array(source),
  candidates: z.array(modelingText).optional(),
});
const needsApproval = z.strictObject({
  ...notCommitted,
  status: z.literal('needs_approval'),
  proposalRef: ModelingProposalRefSchema,
  summary: modelingText,
  impact: z.array(ModelingImpactSchema),
});
export const ModelingCommitSchema = z.strictObject({
  status: z.literal('committed'),
  operationId: ModelingOperationIdSchema,
  committed: z.literal(true),
  base: ModelingBaseSchema,
  changes: z.array(ModelingRefSchema).min(1),
  // Authored story changes; operations exclude calls, narration and generated projections.
  storyChanges: z
    .strictObject({
      stories: count,
      operations: count,
    })
    .optional(),
  checkpoint: ModelingCheckpointRefSchema,
  rehearsals: z.array(storySummary.refine(consistentVerification)).optional(),
  checks: z.array(
    z.strictObject({
      code: modelingText,
      passed: z.boolean(),
      message: modelingText.optional(),
    }),
  ),
});
const unchanged = z.strictObject({
  ...notCommitted,
  status: z.literal('unchanged'),
  base: ModelingBaseSchema,
  refs: z.array(ModelingRefSchema),
});
const unknown = z.strictObject({
  status: z.literal('unknown'),
  operationId: ModelingOperationIdSchema,
  operationRef: ModelingOperationRefSchema,
  verification: z.strictObject({
    tool: z.literal('inspect'),
    view: z.literal('operation'),
  }),
});
export const ModelingExecuteResponseSchema = z.discriminatedUnion('status', [
  ModelingPreviewSchema,
  invalid,
  needsFacts,
  needsApproval,
  ModelingCommitSchema,
  unchanged,
  stale.extend(notCommitted),
  denied.extend(notCommitted),
  unknown,
]);
export type ModelingExecuteResponse = z.infer<
  typeof ModelingExecuteResponseSchema
>;

const ok = { status: z.literal('ok'), base: ModelingBaseSchema };
function readResponse<Data extends z.ZodType>(data: Data) {
  return z.discriminatedUnion('status', [
    z.strictObject({ ...ok, data }),
    stale,
    denied,
  ]);
}
const outlineItem = z.strictObject({
  composition: z.literal(true).optional(),
  ref: ModelingRefSchema,
  title: modelingText,
  provenance: z.literal('simulation').optional(),
  summary: modelingText.optional(),
  parentRef: ModelingRefSchema.optional(),
  hasChildren: z.boolean().optional(),
});
export const ModelingGetStateResponseSchema = readResponse(
  z.strictObject({
    model: ModelingRefSchema.extend({ kind: z.literal('model') }),
    mode: ModelingModeSchema,
    selection: ModelingRefSchema.nullable(),
    target: ModelingRefSchema.nullable(),
    goal: modelingText.nullable(),
    pending: z.array(outlineItem),
    guideVersion: modelingText,
  }),
);
export const ModelingReadGuideResponseSchema = z.discriminatedUnion('status', [
  z.strictObject({
    ...ok,
    data: z.strictObject({
      version: modelingText,
      path: modelingGuidePath,
      title: modelingText,
      kind: z.enum(['index', 'guide', 'example', 'diagnostic']),
      text: modelingText,
      examples: z.array(modelingText).optional(),
      related: z.array(
        z.strictObject({
          path: modelingGuidePath,
          title: modelingText,
          when: modelingText,
        }),
      ),
    }),
  }),
  stale,
  denied,
  z.strictObject({
    status: z.literal('invalid_arguments'),
    reason: z.literal('guide.not_found'),
    next: z.strictObject({ path: modelingGuidePath }),
  }),
]);

const field = z.strictObject({
  name: modelingText,
  type: modelingText,
  value: z.json().optional(),
  sourceRefs: z.array(ModelingRefSchema).optional(),
});
const sourceStep = z.strictObject({
  ref: ModelingRefSchema,
  evidence: modelingText,
  activity: modelingText,
  provenance: z.literal('simulation').optional(),
});
const sourceFocus = sourceStep.extend({
  flow: ModelingRefSchema,
  flowTitle: modelingText,
  story: ModelingRefSchema,
  storyTitle: modelingText,
  stepId: modelingText,
  actor: modelingText.optional(),
  target: modelingText.optional(),
  instancePath: z.array(modelingText),
  previous: z.array(sourceStep).max(4),
  next: z.array(sourceStep).max(4),
  derived: z
    .array(
      z.strictObject({
        ref: ModelingRefSchema,
        evidence: modelingText,
        field: modelingText,
        provenance: z.literal('simulation').optional(),
        inputs: z.array(modelingText).max(12),
      }),
    )
    .max(4)
    .optional(),
});
function page<View extends string, Item extends z.ZodType>(
  view: View,
  item: Item,
) {
  return z.strictObject({
    view: z.literal(view),
    items: z.array(item).max(MODELING_INSPECT_MAX_LIMIT),
    nextCursor: modelingHandle.optional(),
  });
}
export const ModelingInspectResponseSchema = readResponse(
  z.discriminatedUnion('view', [
    page('outline', outlineItem),
    page('search', outlineItem),
    page('detail', field),
    page(
      'sources',
      source.extend({
        origin: sourceOrigin.optional(),
        declaration: z
          .strictObject({ title: modelingText, rule: ModelingRefSchema })
          .optional(),
      }),
    ).extend({ focus: sourceFocus.optional() }),
    page(
      'bindings',
      z.strictObject({
        name: modelingText,
        target: ModelingRefSchema,
        sourceRefs: z.array(ModelingRefSchema),
      }),
    ),
    page('rule_scope', field),
    page(
      'impact',
      ModelingImpactSchema.extend({ fields: z.array(modelingText).optional() }),
    ),
    page(
      'relationships',
      z.strictObject({
        ref: ModelingRefSchema.extend({ kind: z.literal('relationship') }),
        title: modelingText,
        kind: modelingText,
        source: outlineItem,
        target: outlineItem,
      }),
    ),
    page('topology', field),
    page('next_hops', field),
    page('report', field),
    page('openapi', field),
    page('implementation', field),
    z.strictObject({
      view: z.literal('operation'),
      receipt: ModelingExecuteResponseSchema,
    }),
  ]),
);

const rehearsal = {
  ...ok,
  provenance: z.literal('simulation').optional(),
  ...modelingVerification,
  gaps: z.array(ModelingGapSchema),
  sources: z.array(source),
};
// A completed step may be a verified refusal, not a successful resource read.
export const ModelingReadObservationSchema = z.strictObject({
  role: modelingText,
  actor: modelingText.optional(),
  resource: modelingText,
  scope: z.enum(['public', 'own', 'authorized']),
  target: modelingText.optional(),
  entitlement: modelingText.optional(),
  asOf: modelingText.optional(),
  result: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('allowed') }),
    z.strictObject({ kind: z.literal('collection'), count }),
    z.strictObject({
      kind: z.literal('rejected'),
      status: count,
      reason: z.enum(['policy', 'simulation', 'ownership']).optional(),
      code: modelingText.optional(),
    }),
  ]),
});
const rehearsalData = {
  steps: z.array(
    z.strictObject({
      ref: ModelingRefSchema,
      passed: z.boolean(),
      read: ModelingReadObservationSchema.optional(),
    }),
  ),
  blockingRef: ModelingRefSchema.optional(),
};
export const ModelingRehearseResponseSchema = z.union([
  stale,
  denied,
  z
    .discriminatedUnion('mode', [
      z.strictObject({
        ...rehearsal,
        mode: z.literal('replay'),
        data: z.strictObject(rehearsalData),
      }),
      z.strictObject({
        ...rehearsal,
        mode: z.literal('what_if'),
        data: z.strictObject({
          ...rehearsalData,
          diff: z.array(ModelingChangeSchema),
        }),
      }),
    ])
    .superRefine((run, ctx) => {
      const { passed, data, totalCount } = run;
      if (!consistentVerification(run)) {
        ctx.addIssue({
          code: 'custom',
          path: ['compiledCount'],
          message: 'Inconsistent rehearsal counts',
        });
      }
      if (
        passed &&
        (data.blockingRef ||
          data.steps.length !== totalCount ||
          data.steps.some((step) => !step.passed))
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['data'],
          message:
            'A passing rehearsal cannot contain a blocked or failing step',
        });
      }
    }),
]);
export const ModelingReviewResponseSchema = readResponse(
  z.discriminatedUnion('view', [
    z.strictObject({ view: z.literal('pending'), items: z.array(outlineItem) }),
    z.strictObject({
      view: z.literal('impact'),
      items: z.array(ModelingImpactSchema),
    }),
    z.strictObject({
      view: z.literal('decision'),
      ref: ModelingRefSchema,
      decision: z.enum(['approved', 'rejected']),
      reason: modelingText.optional(),
    }),
  ]),
);
