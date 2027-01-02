import { z } from 'zod';
import { isRecord, JsonObjectSchema } from '../json/json.js';
import { TimestampSchema } from '../primitives/timestamp.js';
import {
  StoryNarrationSchema,
  StorySourceTextSchema,
  storyStepNotes,
} from './narration.js';
import {
  StoryDependenciesSchema,
  StoryEntityRefSchema,
  StoryLocalBindingsSchema,
  StoryPathParametersSchema,
  StoryStepIdSchema,
  StoryStepRefSchema,
} from './references.js';

const create = z.strictObject({ action: z.literal('create') });
const read = z.strictObject({
  action: z.literal('read'),
  cardinality: z.enum(['one', 'many']),
});
const update = z.strictObject({
  action: z.literal('update'),
  mode: z.enum(['partial', 'full']),
});
const remove = z.strictObject({ action: z.literal('delete') });

export const StoryOperationSchema = z.discriminatedUnion('action', [
  create,
  read,
  update,
  remove,
]);
export type StoryOperation = z.infer<typeof StoryOperationSchema>;

export const StoryQueryScopeSchema = z.enum(['public', 'own', 'authorized']);
export const StoryReadKindSchema = z.enum([
  'canonical_detail',
  'contextual_detail',
  'contextual_collection',
  'top_level_collection',
  'async_poll_result',
]);

export const StoryQueryParametersSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);
export const StorySourcePositionSchema = z.number().int().positive();

export const StoryProvenanceSchema = z.literal('simulation');
export type StoryProvenance = z.infer<typeof StoryProvenanceSchema>;

export const storyStepError: z.core.$ZodErrorMap = (issue) => {
  if (
    issue.code !== 'unrecognized_keys' ||
    !issue.keys.includes('observations')
  )
    return undefined;
  const id = isRecord(issue.input) ? issue.input['id'] : undefined;
  const step =
    typeof id === 'string' ? `story step '${id}'` : 'this story step';
  return `Unrecognized keys ${issue.keys.join(', ')} on ${step}. Move UI checks to downstream tests and remove observations. Use expect for HTTP results and role permissions or read operations for business access.`;
};

const storyStepHeader = {
  id: StoryStepIdSchema,
  activity: StorySourceTextSchema,
  actorRef: StoryEntityRefSchema,
};
export const storyStepOptions = {
  deniedActorRefs: z.array(StoryEntityRefSchema).optional(),
  asOf: TimestampSchema.optional(),
  expect: JsonObjectSchema.optional(),
  sequence: StorySourcePositionSchema.optional(),
};
const storyActorSlot = z.enum(['primary', 'foreign']).optional();
const storyWriteFields = {
  values: JsonObjectSchema.optional(),
  uses: StoryLocalBindingsSchema.optional(),
};
export const storyEvidenceFields = {
  basedOn: StoryDependenciesSchema.optional(),
  targetActorRef: StoryEntityRefSchema.optional(),
  narration: StoryNarrationSchema.optional(),
  pathParameters: StoryPathParametersSchema.optional(),
  provenance: StoryProvenanceSchema.optional(),
};

const common = {
  kind: z.literal('operation'),
  ...storyStepHeader,
  ...storyStepNotes,
  objectRef: StoryEntityRefSchema,
  ...storyStepOptions,
  contextRef: StoryEntityRefSchema.optional(),
  rootEntityRef: StoryEntityRefSchema.optional(),
  actorSlot: storyActorSlot,
};
const targetRef = StoryStepRefSchema;
const parentRef = targetRef.optional();
export const OperationStepSchema = z.union([
  z.strictObject(
    {
      ...common,
      operation: create,
      ...storyWriteFields,
      parentRef,
      ...storyEvidenceFields,
    },
    { error: storyStepError },
  ),
  z.strictObject({
    ...common,
    operation: read,
    scope: StoryQueryScopeSchema,
    entitlementRef: StoryStepRefSchema.optional(),
    queryParams: StoryQueryParametersSchema.optional(),
    readKind: StoryReadKindSchema.optional(),
    halRel: StorySourceTextSchema.optional(),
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

export type StoryEvidenceField = keyof typeof storyEvidenceFields;
