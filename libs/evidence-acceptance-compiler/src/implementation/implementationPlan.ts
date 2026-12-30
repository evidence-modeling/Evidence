import { z } from 'zod';
import {
  contractSourceSchema,
  generateContractSchema,
  readContract,
} from '@evidence/schema';
import { implementationSliceKeySchema } from './implementationIdentity.js';
import {
  implementationResponsibilities,
  implementationTaskId,
  implementationTaskIdSchema,
  indexByIdentity,
  indexInteractionRefs,
  interactionIdSchema,
  interactionRefSchema,
  interactionSourceSummarySchema,
} from './interactionContract.js';
import { name } from '../suiteProtocol.js';

const refs = z.array(name);
export const implementationGapSchema = z.strictObject({
  kind: z.enum(['missing-source', 'unsupported', 'uncompiled']),
  message: name,
  refs,
});

export const implementationTaskSchema = z.strictObject({
  taskId: implementationTaskIdSchema,
  responsibility: z.enum(implementationResponsibilities),
  sliceKey: implementationSliceKeySchema,
  objective: name,
  operationRefs: refs,
  interactionRefs: z.array(interactionIdSchema),
  requires: z.array(implementationTaskIdSchema),
  obligationSelector: z
    .strictObject({ sliceKey: implementationSliceKeySchema })
    .optional(),
  gaps: z.array(implementationGapSchema),
});
export type ImplementationTask = z.infer<typeof implementationTaskSchema>;

export const implementationPlanBatchSchema = z.strictObject({
  batchId: name,
  sliceKeys: z.array(implementationSliceKeySchema).min(1),
  taskIds: z.array(implementationTaskIdSchema).min(1),
});
export type ImplementationPlanBatch = z.infer<
  typeof implementationPlanBatchSchema
>;

export const implementationPlanSchema = z.strictObject({
  kind: z.literal('ImplementationPlan'),
  source: contractSourceSchema,
  data: z.strictObject({
    sliceKeys: z.array(implementationSliceKeySchema),
    interactions: z.array(interactionRefSchema),
    tasks: z.array(implementationTaskSchema),
    batches: z.array(implementationPlanBatchSchema),
    gaps: z.array(implementationGapSchema),
    sources: z.array(interactionSourceSummarySchema),
  }),
});
export type ImplementationPlan = z.infer<typeof implementationPlanSchema>;

export function validateImplementationPlan(input: unknown): ImplementationPlan {
  const plan = readContract(
    implementationPlanSchema,
    input,
    'IMPLEMENTATION_PLAN_SHAPE',
  );
  const { data } = plan;
  const referenceCode = 'IMPLEMENTATION_PLAN_REFERENCE';
  const batchCode = 'IMPLEMENTATION_PLAN_BATCH';
  const slices = new Set(data.sliceKeys);
  if (slices.size !== data.sliceKeys.length)
    throw new Error(`${referenceCode}: duplicate slice`);
  const interactions = indexInteractionRefs(data.interactions, referenceCode);
  for (const { sliceKey } of interactions.values())
    if (!slices.has(sliceKey))
      throw new Error(`${referenceCode}: unknown slice ${sliceKey}`);
  const tasks = indexByIdentity(
    data.tasks,
    ({ taskId }) => taskId,
    'IMPLEMENTATION_PLAN_IDENTITY',
  );
  let hasVerification = false;
  for (const task of tasks.values()) {
    const { taskId, responsibility, obligationSelector, requires } = task;
    if (taskId !== implementationTaskId(task))
      throw new Error(`IMPLEMENTATION_PLAN_IDENTITY: ${taskId}`);
    if (!slices.has(task.sliceKey))
      throw new Error(`${referenceCode}: unknown slice ${task.sliceKey}`);
    if (
      new Set(task.interactionRefs).size !== task.interactionRefs.length ||
      new Set(task.operationRefs).size !== task.operationRefs.length ||
      new Set(task.requires).size !== task.requires.length
    )
      throw new Error(`${referenceCode}: duplicate reference in ${taskId}`);
    for (const interactionId of task.interactionRefs)
      if (interactions.get(interactionId)?.sliceKey !== task.sliceKey)
        throw new Error(
          `${referenceCode}: unknown interaction ${interactionId} in ${task.sliceKey}`,
        );
    if (responsibility === 'client' && obligationSelector)
      throw new Error(
        `${referenceCode}: client task ${taskId} cannot own HTTP obligations`,
      );
    if (
      responsibility !== 'client' &&
      obligationSelector?.sliceKey !== task.sliceKey
    )
      throw new Error(
        `${referenceCode}: invalid HTTP obligation selector in ${taskId}`,
      );
    if (responsibility === 'verification') {
      if (
        requires.length !== 1 ||
        tasks.get(requires[0]!)?.sliceKey !== task.sliceKey
      )
        throw new Error(
          `IMPLEMENTATION_PLAN_DEPENDENCY: ${taskId} requires its service task`,
        );
      hasVerification = true;
    }
    for (const dependency of requires) {
      const required = tasks.get(dependency);
      if (
        dependency === taskId ||
        !required ||
        (responsibility !== 'client' && required.responsibility !== 'service')
      )
        throw new Error(
          `IMPLEMENTATION_PLAN_DEPENDENCY: ${taskId} requires ${dependency}`,
        );
    }
  }
  if (!hasVerification && !data.gaps.length)
    throw new Error(`${referenceCode}: no HTTP verification or business gaps`);
  const clientSlices = new Set(
    data.interactions.map(({ sliceKey }) => sliceKey),
  );
  for (const sliceKey of slices) {
    for (const responsibility of implementationResponsibilities) {
      const expected =
        responsibility !== 'client' || clientSlices.has(sliceKey);
      if (
        tasks.has(implementationTaskId({ sliceKey, responsibility })) !==
        expected
      )
        throw new Error(
          `${referenceCode}: invalid ${responsibility} assignment for ${sliceKey}`,
        );
    }
  }
  const batches = new Set<string>();
  const batchByTask = new Map<string, number>();
  for (const [
    index,
    { batchId, sliceKeys, taskIds },
  ] of data.batches.entries()) {
    if (batches.has(batchId))
      throw new Error(`${batchCode}: duplicate ${batchId}`);
    batches.add(batchId);
    const batchSlices = new Set(sliceKeys);
    if (batchSlices.size !== sliceKeys.length)
      throw new Error(`${batchCode}: duplicate slice in ${batchId}`);
    const taskSlices = new Set<string>();
    for (const taskId of taskIds) {
      const task = tasks.get(taskId);
      if (!task || batchByTask.has(taskId))
        throw new Error(`${batchCode}: unknown or repeated task ${taskId}`);
      if (!batchSlices.has(task.sliceKey))
        throw new Error(`${batchCode}: task ${taskId} is outside ${batchId}`);
      batchByTask.set(taskId, index);
      taskSlices.add(task.sliceKey);
    }
    if (taskSlices.size !== batchSlices.size)
      throw new Error(`${batchCode}: unmatched slice in ${batchId}`);
  }
  for (const { taskId, requires } of tasks.values()) {
    const batch = batchByTask.get(taskId);
    if (batch === undefined)
      throw new Error(`${batchCode}: no batch for ${taskId}`);
    for (const dependency of requires)
      if (batchByTask.get(dependency)! > batch)
        throw new Error(
          `${batchCode}: ${dependency} is in a later batch than ${taskId}`,
        );
  }
  return plan;
}

export const generateImplementationPlanSchema = () =>
  generateContractSchema('implementation-plan', implementationPlanSchema);
