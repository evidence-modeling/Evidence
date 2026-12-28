import { z } from 'zod';

export const MODELING_PROTOCOL_VERSION = 2;
export const ModelingModeSchema = z.enum(['R', 'W', 'A']);
export type ModelingMode = z.infer<typeof ModelingModeSchema>;

export const ModelingBaseSchema = z.strictObject({
  revision: z.int().nonnegative(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ModelingBase = z.infer<typeof ModelingBaseSchema>;

export function sameModelingBase(
  left: ModelingBase,
  right: ModelingBase,
): boolean {
  return left.revision === right.revision && left.digest === right.digest;
}

export const modelingText = z.string().regex(/\S/);
// The protocol validates the shape only. The host must resolve the opaque ID
// against the current grant, model and (where applicable) snapshot.
export const modelingHandle = z
  .string()
  .max(2048)
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$/);
export const ModelingRefSchema = z.strictObject({
  kind: z.enum([
    'model',
    'context',
    'entity',
    'relationship',
    'role',
    'rule',
    'story',
    'journey',
    'step',
    'example',
    'field',
    'source',
    'report',
    'openapi',
    'implementation',
    'assumption',
    'dispute',
    'review',
    'proposal',
    'checkpoint',
    'operation',
  ]),
  id: modelingHandle,
});
export type ModelingRef = z.infer<typeof ModelingRefSchema>;

export const ModelingOperationRefSchema = ModelingRefSchema.extend({
  kind: z.literal('operation'),
});
export const ModelingProposalRefSchema = ModelingRefSchema.extend({
  kind: z.literal('proposal'),
});
export const ModelingCheckpointRefSchema = ModelingRefSchema.extend({
  kind: z.literal('checkpoint'),
});
export const ModelingGuideTopicSchema = z.enum([
  'concepts',
  'methods',
  'patterns',
  'diagnostics',
  'language',
  'roles',
  'fulfillment',
  'money',
  'time',
  'journey',
  'breach',
  'review',
  'repair',
]);

export const ModelingGetStateRequestSchema = z.strictObject({});
export const ModelingReadGuideRequestSchema = z.strictObject({
  topics: z
    .array(ModelingGuideTopicSchema)
    .min(1)
    .max(ModelingGuideTopicSchema.options.length),
  cursor: modelingHandle.optional(),
});

export const MODELING_INSPECT_DEFAULT_LIMIT = 10;
export const MODELING_INSPECT_MAX_LIMIT = 30;
const inspectPage = {
  fields: z.array(modelingText).optional(),
  depth: z.int().min(0).max(2),
  limit: z
    .int()
    .min(1)
    .max(MODELING_INSPECT_MAX_LIMIT)
    .default(MODELING_INSPECT_DEFAULT_LIMIT),
  cursor: modelingHandle.optional(),
};
export const ModelingInspectRequestSchema = z.discriminatedUnion('view', [
  z.strictObject({
    ...inspectPage,
    depth: inspectPage.depth.default(1),
    view: z.literal('outline'),
    ref: ModelingRefSchema.optional(),
  }),
  z.strictObject({
    ...inspectPage,
    depth: inspectPage.depth.optional(),
    view: z.literal('search'),
    query: modelingText,
    ref: ModelingRefSchema.optional(),
  }),
  z.strictObject({
    ...inspectPage,
    depth: inspectPage.depth.optional(),
    view: z.enum([
      'detail',
      'sources',
      'bindings',
      'rule_scope',
      'impact',
      'relationships',
      'topology',
      'report',
      'openapi',
      'implementation',
    ]),
    ref: ModelingRefSchema,
  }),
  z.strictObject({
    view: z.literal('next_hops'),
    ref: ModelingRefSchema.extend({ kind: z.literal('role') }),
    routeId: modelingText.max(512).optional(),
    limit: inspectPage.limit,
    cursor: inspectPage.cursor,
  }),
  z.strictObject({
    view: z.literal('operation'),
    ref: ModelingOperationRefSchema,
  }),
]);

export const ModelingOperationIdSchema = z.uuid();
export const ModelingEditIdSchema = modelingHandle;
export const ModelingEditVersionSchema = z.int().positive();
const executeCommon = {
  operationId: ModelingOperationIdSchema.describe(
    'Fresh UUID for this operation; use the host-issued initial ID if provided. Never reuse it for a different request.',
  ),
  base: ModelingBaseSchema.describe(
    'Copy the current {revision,digest} exactly.',
  ),
  description: modelingText.describe(
    'Brief business description of the requested change.',
  ),
  requireRehearsal: z
    .boolean()
    .optional()
    .describe(
      'On apply, stop for new candidate replay gaps before requesting approval or writing.',
    ),
  intent: z
    .enum(['preview', 'apply'])
    .describe(
      'apply requests safe preflight and saving; preview does not save.',
    ),
};
export const ModelingExecuteRequestSchema = z.union([
  z.strictObject({
    ...executeCommon,
    program: z
      .string()
      .describe(
        'Local EML, not JavaScript, JSON or Markdown. Omit for draft repair.',
      ),
  }),
  z.strictObject({
    ...executeCommon,
    editId: ModelingEditIdSchema,
    editVersion: ModelingEditVersionSchema,
    edits: z
      .array(z.strictObject({ find: z.string().min(1), replace: z.string() }))
      .min(1)
      .max(16),
  }),
]);

const rehearsalRef = ModelingRefSchema.extend({
  kind: z.enum(['example', 'story', 'journey', 'step']),
});
const inputRef = ModelingRefSchema.extend({
  kind: z.enum(['example', 'step', 'field', 'source']),
});
const evidenceInExampleRef = ModelingRefSchema.extend({
  kind: z.enum(['example', 'step', 'source']),
});
export const ModelingRehearsalChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('input'),
    ref: inputRef,
    field: modelingText,
    value: z.json(),
  }),
  z.strictObject({
    kind: z.literal('time'),
    ref: evidenceInExampleRef,
    asOf: z.iso.datetime({ offset: true }),
  }),
  z.strictObject({
    kind: z.literal('missing_evidence'),
    ref: evidenceInExampleRef,
  }),
]);
export const ModelingRehearseRequestSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    ref: rehearsalRef,
    base: ModelingBaseSchema,
    mode: z.literal('replay'),
  }),
  z.strictObject({
    ref: rehearsalRef,
    base: ModelingBaseSchema,
    mode: z.literal('what_if'),
    changes: z.array(ModelingRehearsalChangeSchema).min(1),
  }),
]);
export const ModelingReviewRequestSchema = z.discriminatedUnion('view', [
  z.strictObject({ view: z.literal('pending') }),
  z.strictObject({
    view: z.enum(['impact', 'decision']),
    ref: ModelingRefSchema,
  }),
]);
