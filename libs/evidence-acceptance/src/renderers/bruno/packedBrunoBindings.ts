import { deliveryAssetPathSchema } from '../../deliveryAssetPath.js';
import { z } from 'zod';
import { generateContractSchema } from '@evidence/acceptance-compiler';
import { implementationSliceKeySchema } from '@evidence/acceptance-compiler/implementation';
import { compactCanonicalJson } from '@evidence/schema';
import { brunoStages } from './brunoLayout.js';
import {
  brunoBindingEnvelope,
  brunoBindingMetadataSchema,
  brunoCommonFiles,
  brunoOccurrenceBindingSchema,
} from './brunoToolBindingSchema.js';

const index = z.int().nonnegative();
const names = z.array(z.string().min(1));
export const packedBrunoRefSchema = z.tuple([
  index.describe('Index into flows'),
  index.describe('Position in the selected flow’s steps'),
]);
const routeSchema = brunoOccurrenceBindingSchema.pick({
  routeId: true,
  operationId: true,
  method: true,
  path: true,
});
const coverageSchema = z.strictObject({
  obligations: names,
  unsupported: names,
});
const stepSchema = brunoOccurrenceBindingSchema
  .pick({ occurrenceId: true, negativeOf: true })
  .extend({
    route: index.describe('Index into data.routes'),
    coverage: index.describe(
      'Index into data.coverage for obligation suffixes',
    ),
    requestFiles: z
      .array(z.string().regex(/^\d{3,}-[a-z0-9_-]+\.bru$/))
      .max(2)
      .describe(
        'Ordered filenames for this step in its flow folder; empty for native-only flows',
      ),
    requestCount: z.int().positive().optional(),
  });
const flowSchema = z.strictObject({
  flowId: brunoOccurrenceBindingSchema.shape.flowId,
  tier: brunoOccurrenceBindingSchema.shape.tier,
  entry: z.discriminatedUnion('status', [
    z.strictObject({
      status: z.literal('native-only'),
      reason: z.string().min(1),
    }),
    z.strictObject({
      status: z.literal('available'),
      folder: deliveryAssetPathSchema,
    }),
  ]),
  steps: z.array(index.describe('Index into data.steps')).nonempty(),
});
const brunoSliceBindingSchema = z.strictObject({
  cases: z.array(
    z.strictObject({
      binding: packedBrunoRefSchema,
      detailReads: z.array(packedBrunoRefSchema),
    }),
  ),
  negatives: z.array(packedBrunoRefSchema),
  prefixes: z.array(packedBrunoRefSchema),
});
export type BrunoSliceBinding = z.infer<typeof brunoSliceBindingSchema>;

export const brunoToolBindingSchema = z.strictObject({
  ...brunoBindingEnvelope,
  data: brunoBindingMetadataSchema.extend({
    routes: z.array(routeSchema),
    coverage: z.array(coverageSchema),
    steps: z.array(stepSchema),
    flows: z.array(flowSchema),
    bySlice: z.record(implementationSliceKeySchema, brunoSliceBindingSchema),
  }),
});
export type BrunoToolBinding = z.infer<typeof brunoToolBindingSchema>;
export const generateBrunoToolBindingSchema = () =>
  generateContractSchema('bruno-tool-binding', brunoToolBindingSchema);

export type PackedBrunoRef = z.infer<typeof packedBrunoRefSchema>;
type Tables = BrunoToolBinding['data'];
type Step = Tables['steps'][number];
type Flow = Tables['flows'][number];
type ResolvedStep = Omit<Step, 'route' | 'coverage' | 'requestFiles'> &
  Tables['routes'][number] &
  Tables['coverage'][number];
export type PackedBrunoFlow = Omit<Flow, 'entry' | 'steps'> & {
  entry:
    | Extract<Flow['entry'], { status: 'native-only' }>
    | {
        status: 'available';
        folder: string;
        requestFiles: string[];
        configFiles: string[];
      };
  steps: ResolvedStep[];
};

function intern<T>(rows: T[]) {
  const indexes = new Map<string, number>();
  return (value: T) => {
    const key = compactCanonicalJson(value);
    const existing = indexes.get(key);
    if (existing !== undefined) return existing;
    const ref = rows.length;
    indexes.set(key, ref);
    rows.push(value);
    return ref;
  };
}

/** Share exact occurrences across prefixes, without conflating different coverage or requests. */
export function packBrunoFlows(input: PackedBrunoFlow[]) {
  const routes: Tables['routes'] = [];
  const coverage: Tables['coverage'] = [];
  const steps: Step[] = [];
  const routeRef = intern(routes);
  const coverageRef = intern(coverage);
  const stepRef = intern(steps);
  const flows = input.map(({ flowId, tier, entry, steps }) => {
    let offset = 0;
    const refs = steps.map(
      ({
        routeId,
        operationId,
        method,
        path,
        obligations,
        unsupported,
        ...step
      }) => {
        const requestFiles =
          entry.status === 'available'
            ? entry.requestFiles.slice(offset, step.requestCount)
            : [];
        offset += requestFiles.length;
        return stepRef({
          ...step,
          route: routeRef({ routeId, operationId, method, path }),
          coverage: coverageRef({ obligations, unsupported }),
          requestFiles,
        });
      },
    );
    return {
      flowId,
      tier,
      entry:
        entry.status === 'available'
          ? { status: entry.status, folder: entry.folder }
          : entry,
      steps: refs,
    };
  });
  return { routes, coverage, steps, flows };
}

export function resolveBrunoFlows(data: Tables): PackedBrunoFlow[] {
  const usedRoutes = new Set<number>();
  const usedCoverage = new Set<number>();
  const usedSteps = new Set<number>();
  const definitions = data.steps.map(
    ({ route, coverage, requestFiles, ...step }) => {
      const operation = data.routes[route];
      const checks = data.coverage[coverage];
      if (!operation || !checks)
        throw new Error(
          `BRUNO_BINDING_OCCURRENCE: invalid route or coverage for ${step.occurrenceId}`,
        );
      usedRoutes.add(route);
      usedCoverage.add(coverage);
      return { step: { ...step, ...operation, ...checks }, requestFiles };
    },
  );
  const flows = data.flows.map(({ flowId, tier, entry, steps: refs }) => {
    const requestFiles: string[] = [];
    const steps = refs.map((ref) => {
      const definition = definitions[ref];
      if (!definition)
        throw new Error(`BRUNO_BINDING_OCCURRENCE: ${flowId}/${ref}`);
      usedSteps.add(ref);
      const { step, requestFiles: files } = definition;
      requestFiles.push(...files);
      if (
        entry.status === 'available'
          ? !files.length || step.requestCount !== requestFiles.length
          : files.length || step.requestCount !== undefined
      )
        throw new Error(
          `BRUNO_BINDING_OCCURRENCE: ${flowId}/${step.occurrenceId}`,
        );
      return step;
    });
    return {
      flowId,
      tier,
      steps,
      entry:
        entry.status === 'available'
          ? {
              ...entry,
              requestFiles,
              configFiles: [
                ...brunoCommonFiles,
                `${brunoStages[tier].folder}/folder.bru`,
                `${entry.folder}/folder.bru`,
              ],
            }
          : entry,
    };
  });
  if (
    usedRoutes.size !== data.routes.length ||
    usedCoverage.size !== data.coverage.length ||
    usedSteps.size !== data.steps.length
  )
    throw new Error(
      'BRUNO_BINDING_OCCURRENCE: unreferenced binding definition',
    );
  return flows;
}

export function packedBrunoStep(
  flows: PackedBrunoFlow[],
  [flowIndex, stepIndex]: PackedBrunoRef,
) {
  const flow = flows[flowIndex];
  const step = flow?.steps[stepIndex];
  if (!flow || !step)
    throw new Error(`PUBLISHED_SLICE_BINDING_REF: ${flowIndex}/${stepIndex}`);
  return { flow, step };
}
