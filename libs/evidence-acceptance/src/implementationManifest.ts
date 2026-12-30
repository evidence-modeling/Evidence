import { deliveryAssetPathSchema } from './deliveryAssetPath.js';
import { z } from 'zod';
import {
  acceptancePlanSchema,
  contractDigestSchema,
  generateContractSchema,
  readContract,
} from '@evidence/acceptance-compiler';
import {
  implementationSliceKeySchema,
  implementationTaskSchema,
  implementationTaskId,
  implementationSliceSchema,
  implementationSourceLocationSchema,
  type ImplementationTarget,
} from '@evidence/acceptance-compiler/implementation';
import { digestOf } from '@evidence/model-core';
import { openApiOperationPointer } from '@evidence/api/delivery';
import type {
  ImplementationContext,
  ImplementationSlice,
} from '@evidence/acceptance-compiler/implementation';
import {
  implementationOccurrenceIndexSchema,
  packedOccurrenceIndexSchema,
  packOccurrenceIndex,
  resolveOccurrenceIndex,
  indexedImplementationSlice,
  validateImplementationOccurrenceIndex,
} from './implementationOccurrenceIndex.js';

const name = z.string().min(1);
const keys = z.array(implementationSliceKeySchema);
const digests = z.record(deliveryAssetPathSchema, contractDigestSchema);
const location = implementationSourceLocationSchema;
const sharedFile = z.strictObject({
  file: deliveryAssetPathSchema,
  byteDigest: contractDigestSchema,
});
const sharedImplementationFile = sharedFile.extend({
  contentDigest: contractDigestSchema,
});
const operationAddress =
  implementationSliceSchema.shape.data.shape.operations.element.pick({
    routeId: true,
    operationId: true,
    method: true,
    path: true,
    pointer: true,
    status: true,
    entityRef: true,
    purpose: true,
    canonicalReadRouteId: true,
    allowedRoles: true,
  });
const searchEntry = z.strictObject({
  id: name,
  source: location,
  sliceKeys: keys,
});
const requestLifecycle =
  implementationSliceSchema.shape.data.shape.requestLifecycles.element;
const requestDecisionInventory = z
  .array(
    requestLifecycle.pick({ requestRef: true }).extend({
      transitions: z.array(
        requestLifecycle.shape.transitions.element.omit({ from: true }),
      ),
    }),
  )
  .describe(
    'Declared terminal transitions per request, independent of polling results',
  );

const manifestData = z.strictObject({
  planDigest: contractDigestSchema,
  fileBase: z.literal('implementation-root'),
  modelSourceBase: z.literal('model-root'),
  emptyReason: name.optional(),
  contexts: z.array(
    z.strictObject({
      id: name,
      kind: z.enum(['channel', 'fulfillment', 'domain', 'capability']),
      name,
      sliceKeys: keys,
    }),
  ),
  stories: z.array(searchEntry),
  entities: z.array(searchEntry.extend({ fields: z.array(searchEntry) })),
  rules: z.array(searchEntry),
  excludedOperations: z.array(
    operationAddress
      .pick({
        routeId: true,
        operationId: true,
        method: true,
        path: true,
        pointer: true,
      })
      .extend({ reason: name }),
  ),
  slices: z.array(
    z.strictObject({
      sliceKey: implementationSliceKeySchema,
      contextRef: name,
      file: deliveryAssetPathSchema,
      byteDigest: contractDigestSchema,
      semanticDigest: contractDigestSchema,
      verificationDigest: contractDigestSchema,
      taskIds: z.array(implementationTaskSchema.shape.taskId).nonempty(),
      serviceTaskId: implementationTaskSchema.shape.taskId,
      toolDigests: z.record(name, contractDigestSchema),
      dependsOn: keys,
      coverage: z.enum(['exercised', 'unexercised']),
      operations: z.array(operationAddress).nonempty(),
      requestDecisions: requestDecisionInventory,
    }),
  ),
  occurrenceIndex: implementationOccurrenceIndexSchema,
  shared: z.strictObject({
    protocol: sharedImplementationFile,
    domainResources: sharedImplementationFile,
    triage: sharedImplementationFile,
  }),
  products: z.record(
    name,
    z.strictObject({
      base: z.enum(['acceptance-root', 'implementation-root']),
      files: digests,
    }),
  ),
});

const resolvedManifestSchema = z.strictObject({
  kind: z.literal('ImplementationManifest'),
  source: acceptancePlanSchema.shape.source,
  data: z.discriminatedUnion('openApiBase', [
    manifestData.extend({
      openApiBase: z.literal('release-root'),
      openApi: sharedFile,
    }),
    manifestData.extend({
      openApiBase: z.literal('model-projection'),
      openApi: sharedFile.omit({ file: true }),
    }),
  ]),
});

export type ImplementationManifest = z.infer<typeof resolvedManifestSchema>;

const indices = z.array(z.int().nonnegative()).describe('Indices into slices');
const lookup = z.tuple([name, location.shape.file, indices]);
const packedData = manifestData.extend({
  contexts: z.array(
    manifestData.shape.contexts.element.extend({ sliceKeys: indices }),
  ),
  stories: z.array(lookup),
  rules: z.array(lookup),
  entities: z.array(
    z.tuple([
      name,
      location.shape.file,
      indices,
      z.array(z.tuple([name, location.shape.pointer, indices])),
    ]),
  ),
  slices: z.array(
    manifestData.shape.slices.element
      .omit({ taskIds: true, serviceTaskId: true })
      .extend({
        client: z.boolean(),
        dependsOn: indices,
        operations: z
          .array(operationAddress.omit({ pointer: true }))
          .nonempty(),
      }),
  ),
  occurrenceIndex: packedOccurrenceIndexSchema,
});
export const implementationManifestSchema = resolvedManifestSchema.extend({
  data: z.discriminatedUnion('openApiBase', [
    packedData.extend({
      openApiBase: z.literal('release-root'),
      openApi: sharedFile,
    }),
    packedData.extend({
      openApiBase: z.literal('model-projection'),
      openApi: sharedFile.omit({ file: true }),
    }),
  ]),
});
type PublishedManifest = z.infer<typeof implementationManifestSchema>;

export function serializeImplementationManifest({
  kind,
  source,
  data,
}: ImplementationManifest): PublishedManifest {
  const index = new Map(data.slices.map(({ sliceKey }, i) => [sliceKey, i]));
  const refs = (keys: string[]) =>
    keys.map((key) => {
      const ref = index.get(key);
      if (ref === undefined)
        throw Error(`IMPLEMENTATION_MANIFEST_INDEX: ${key}`);
      return ref;
    });
  const row = ({
    id,
    source,
    sliceKeys,
  }: z.infer<typeof searchEntry>): z.infer<typeof lookup> => [
    id,
    source.file,
    refs(sliceKeys),
  ];
  return {
    kind,
    source,
    data: {
      ...data,
      contexts: data.contexts.map((item) => ({
        ...item,
        sliceKeys: refs(item.sliceKeys),
      })),
      stories: data.stories.map(row),
      rules: data.rules.map(row),
      entities: data.entities.map(({ id, source, sliceKeys, fields }) => [
        id,
        source.file,
        refs(sliceKeys),
        fields.map((field) => [
          field.id,
          field.source.pointer,
          refs(field.sliceKeys),
        ]),
      ]),
      slices: data.slices.map(
        ({
          taskIds,
          serviceTaskId: _service,
          dependsOn,
          operations,
          ...slice
        }) => ({
          ...slice,
          client: taskIds.length === 3,
          dependsOn: refs(dependsOn),
          operations: operations.map(({ pointer: _pointer, ...op }) => op),
        }),
      ),
      occurrenceIndex: packOccurrenceIndex(data.occurrenceIndex),
    },
  };
}

export function resolveImplementationManifest({
  kind,
  source,
  data,
}: PublishedManifest): ImplementationManifest {
  const keys = (refs: number[]) =>
    refs.map((ref) => {
      const slice = data.slices[ref];
      if (!slice) throw Error(`IMPLEMENTATION_MANIFEST_INDEX: ${ref}`);
      return slice.sliceKey;
    });
  const row = ([id, file, refs]: z.infer<typeof lookup>) => ({
    id,
    source: { file, pointer: '#' },
    sliceKeys: keys(refs),
  });
  return {
    kind,
    source,
    data: {
      ...data,
      contexts: data.contexts.map((item) => ({
        ...item,
        sliceKeys: keys(item.sliceKeys),
      })),
      stories: data.stories.map(row),
      rules: data.rules.map(row),
      entities: data.entities.map(([id, file, refs, fields]) => ({
        ...row([id, file, refs]),
        fields: fields.map(([id, pointer, refs]) => ({
          id,
          source: { file, pointer },
          sliceKeys: keys(refs),
        })),
      })),
      slices: data.slices.map(({ client, dependsOn, operations, ...slice }) => {
        const { sliceKey } = slice;
        const serviceTaskId = implementationTaskId({
          sliceKey,
          responsibility: 'service',
        });
        const taskIds = [serviceTaskId];
        if (client)
          taskIds.push(
            implementationTaskId({ sliceKey, responsibility: 'client' }),
          );
        taskIds.push(
          implementationTaskId({ sliceKey, responsibility: 'verification' }),
        );
        return {
          ...slice,
          taskIds,
          serviceTaskId,
          dependsOn: keys(dependsOn),
          operations: operations.map((op) => ({
            ...op,
            pointer: openApiOperationPointer(op.path, op.method),
          })),
        };
      }),
      occurrenceIndex: resolveOccurrenceIndex(data.occurrenceIndex),
    },
  };
}

export function validateImplementationManifest(
  input: unknown,
): ImplementationManifest {
  const manifest = resolveImplementationManifest(
    readContract(
      implementationManifestSchema,
      input,
      'IMPLEMENTATION_MANIFEST_SHAPE',
    ),
  );
  checkImplementationManifest(manifest);
  return manifest;
}

export function checkImplementationManifest(
  manifest: ImplementationManifest,
): void {
  const { data } = manifest;
  const sliceKeys = new Set<string>();
  const routes = new Set<string>();
  const operations = new Set<string>();
  const addresses = new Set<string>();
  validateImplementationOccurrenceIndex(
    data.occurrenceIndex,
    data.slices,
    data.excludedOperations.some(({ routeId }) => routeId === 'api.root'),
  );
  const paths = new Set<string>();
  for (const { base, files } of Object.values(data.products))
    for (const file of Object.keys(files)) {
      const key = `${base}/${file.toLowerCase()}`;
      if (paths.has(key))
        throw new Error(`IMPLEMENTATION_MANIFEST_FILE: duplicate ${file}`);
      paths.add(key);
    }
  if (Boolean(data.emptyReason) === Boolean(data.slices.length))
    throw new Error(
      'IMPLEMENTATION_MANIFEST_COVERAGE: empty reason differs from inventory',
    );
  for (const item of data.slices) {
    if (
      sliceKeys.has(item.sliceKey) ||
      item.file !== `slices/${item.sliceKey}.json`
    )
      throw new Error(`IMPLEMENTATION_MANIFEST_SLICE: ${item.sliceKey}`);
    sliceKeys.add(item.sliceKey);
  }
  for (const { routeId, operationId, method, path, pointer } of [
    ...data.slices.flatMap(({ operations }) => operations),
    ...data.excludedOperations,
  ]) {
    const address = `${method} ${path}`;
    if (pointer !== openApiOperationPointer(path, method))
      throw new Error(`IMPLEMENTATION_MANIFEST_POINTER: ${operationId}`);
    if (
      routes.has(routeId) ||
      operations.has(operationId) ||
      addresses.has(address)
    )
      throw new Error(`IMPLEMENTATION_MANIFEST_OPERATION: ${operationId}`);
    routes.add(routeId);
    operations.add(operationId);
    addresses.add(address);
  }
  for (const { sliceKey, dependsOn, serviceTaskId, taskIds } of data.slices) {
    if (
      !taskIds.includes(serviceTaskId) ||
      new Set(taskIds).size !== taskIds.length ||
      new Set(dependsOn).size !== dependsOn.length ||
      dependsOn.some((key) => key === sliceKey || !sliceKeys.has(key))
    )
      throw new Error(`IMPLEMENTATION_MANIFEST_DEPENDENCY: ${sliceKey}`);
  }
  for (const { sliceKeys: targets } of [
    ...data.contexts,
    ...data.stories,
    ...data.entities,
    ...data.rules,
    ...data.entities.flatMap(({ fields }) => fields),
  ]) {
    if (
      new Set(targets).size !== targets.length ||
      targets.some((key) => !sliceKeys.has(key))
    )
      throw new Error('IMPLEMENTATION_MANIFEST_INDEX: invalid lookup entry');
  }
  const sharedPaths = {
    protocol: 'protocol.json',
    domainResources: 'domain-resources.json',
    triage: 'triage.json',
  };
  for (const name of Object.keys(sharedPaths) as (keyof typeof sharedPaths)[])
    if (data.shared[name].file !== sharedPaths[name])
      throw new Error(`IMPLEMENTATION_MANIFEST_FILE: ${name}`);
  if (
    data.openApiBase === 'release-root' &&
    data.openApi.file !== 'openapi.json'
  )
    throw new Error('IMPLEMENTATION_MANIFEST_SOURCE: invalid API file');
}

export function assignmentIndex(context: ImplementationContext) {
  const perSlice = Map.groupBy(
    context.implementationPlan.data.tasks,
    (t) => t.sliceKey,
  );
  return (key: string) => {
    const tasks = perSlice.get(key)!;
    const serviceTaskId = tasks.find(
      (t) => t.responsibility === 'service',
    )!.taskId;
    return { taskIds: tasks.map((t) => t.taskId), serviceTaskId };
  };
}
export function implementationVerificationDigest({
  data,
  source,
}: ImplementationSlice) {
  const { cases, derivedPrefixes, prefixChecks, skippedDerivations } = data;
  return digestOf({
    policyDigest: source.policyDigest,
    cases,
    derivedPrefixes,
    prefixChecks,
    skippedDerivations,
  });
}

export function implementationManifestTarget(
  manifest: ImplementationManifest,
  target: ImplementationTarget,
) {
  const { occurrenceIndex, slices } = manifest.data;
  const index =
    'flowId' in target || 'obligationId' in target
      ? indexedImplementationSlice(occurrenceIndex, target)
      : slices.findIndex(({ sliceKey, operations }) =>
          'sliceKey' in target
            ? sliceKey === target.sliceKey
            : operations.some((operation) =>
                'operationId' in target
                  ? operation.operationId === target.operationId
                  : operation.method === target.method &&
                    operation.path === target.path,
              ),
        );
  if (index === undefined || index < 0)
    throw new Error(
      'IMPLEMENTATION_MANIFEST_TARGET: expected one matching slice',
    );
  return index;
}

export type ImplementationLookup =
  | { contextRef: string }
  | { storyId: string }
  | { entityId: string; attribute?: string }
  | { ruleId: string }
  | { obligationId: string };

export function lookupImplementationSlices(
  manifest: ImplementationManifest,
  lookup: ImplementationLookup,
) {
  const { contexts, stories, entities, rules, slices, occurrenceIndex } =
    manifest.data;
  if ('obligationId' in lookup) {
    const index = indexedImplementationSlice(occurrenceIndex, lookup);
    return index === undefined ? [] : [slices[index]!];
  }
  let keys: string[] | undefined;
  if ('contextRef' in lookup)
    keys = contexts.find(({ id }) => id === lookup.contextRef)?.sliceKeys;
  else if ('storyId' in lookup)
    keys = stories.find(({ id }) => id === lookup.storyId)?.sliceKeys;
  else if ('ruleId' in lookup)
    keys = rules.find(({ id }) => id === lookup.ruleId)?.sliceKeys;
  else {
    const entity = entities.find(({ id }) => id === lookup.entityId);
    keys =
      lookup.attribute === undefined
        ? entity?.sliceKeys
        : entity?.fields.find(({ id }) => id === lookup.attribute)?.sliceKeys;
  }
  const selected = new Set(keys);
  return slices.filter(({ sliceKey }) => selected.has(sliceKey));
}

export const generateImplementationManifestSchema = () =>
  generateContractSchema(
    'implementation-manifest',
    implementationManifestSchema,
  );
