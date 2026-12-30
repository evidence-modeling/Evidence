import {
  acceptanceObligationPrefix,
  acceptancePlanDigest,
  type AcceptancePlan,
} from '@evidence/acceptance-compiler';
import {
  implementationDetailOccurrences,
  implementationOccurrenceKey,
  type ImplementationContext,
  type ImplementationOccurrence,
} from '@evidence/acceptance-compiler/implementation';
import { digestOf } from '@evidence/model-core';
import { equalJsonData } from '@evidence/schema';
import type { BrunoOccurrenceBinding } from './brunoToolBindingSchema.js';
import {
  packedBrunoStep,
  resolveBrunoFlows,
  type BrunoSliceBinding,
  type BrunoToolBinding,
  type PackedBrunoFlow,
  type PackedBrunoRef,
} from './packedBrunoBindings.js';

const formalAcceptance =
  'Run evidence test for formal plan obligations, including capabilities that Bruno cannot exercise.';
const noEntryReason =
  'No authored Bruno entry is available for this capability.';

type BrunoSliceMetadata = Pick<
  BrunoToolBinding['data'],
  'cwd' | 'cwdBase' | 'requestFileBase' | 'environment'
>;

export function brunoPrefixCommand(
  { cwd, environment }: Pick<BrunoSliceMetadata, 'cwd' | 'environment'>,
  entry: Extract<PackedBrunoFlow['entry'], { status: 'available' }>,
  requestCount: number,
) {
  const targets = entry.requestFiles
    .slice(0, requestCount)
    .map((file) => `"$p/${file}"`)
    .join(' ');
  return `(cd ${cwd} && p=${entry.folder} && npx @usebruno/cli run ${targets} --env ${environment} --bail)`;
}

export function buildBrunoSlices(
  plan: AcceptancePlan,
  context: ImplementationContext,
  flows: PackedBrunoFlow[],
): BrunoToolBinding['data']['bySlice'] {
  if (
    context.planDigest !== acceptancePlanDigest(plan) ||
    !equalJsonData(context.source, plan.source)
  )
    throw new Error('BRUNO_BINDING_SOURCE: implementation context differs');

  const owners = new Map<string, string>();
  for (const { data } of context.slices)
    for (const item of data.cases)
      owners.set(implementationOccurrenceKey(item), data.sliceKey);

  const negativesBySlice = new Map<string, PackedBrunoRef[]>();
  const refs = new Map<string, PackedBrunoRef>();
  for (const [flowIndex, { flowId, steps }] of flows.entries()) {
    for (const [stepIndex, { occurrenceId, negativeOf }] of steps.entries()) {
      const ref: PackedBrunoRef = [flowIndex, stepIndex];
      refs.set(implementationOccurrenceKey({ flowId, occurrenceId }), ref);
      if (!negativeOf) continue;
      const owner = owners.get(implementationOccurrenceKey(negativeOf));
      if (owner === undefined) continue;
      const negatives = negativesBySlice.get(owner);
      if (negatives) negatives.push(ref);
      else negativesBySlice.set(owner, [ref]);
    }
  }
  function refFor(occurrence: ImplementationOccurrence) {
    const key = implementationOccurrenceKey(occurrence);
    const ref = refs.get(key);
    if (!ref) throw new Error(`BRUNO_BINDING_OCCURRENCE: ${key}`);
    return ref;
  }

  const bySlice: BrunoToolBinding['data']['bySlice'] = {};
  for (const { data } of context.slices) {
    const cases = data.cases.map((item) => {
      const binding = refFor(item);
      const [flowIndex, stepIndex] = binding;
      const operation = data.operations.find(
        ({ routeId }) => routeId === item.step.route.id,
      );
      const detailReads: PackedBrunoRef[] = [];
      for (const occurrenceId of implementationDetailOccurrences(
        plan.data.flows[flowIndex]!.steps,
        stepIndex,
        operation,
      )) {
        const occurrence = { flowId: item.flowId, occurrenceId };
        if (owners.has(implementationOccurrenceKey(occurrence)))
          detailReads.push(refFor(occurrence));
      }
      return { binding, detailReads };
    });
    const prefixes = data.derivedPrefixes.map(refFor);
    const negatives = negativesBySlice.get(data.sliceKey) ?? [];
    bySlice[data.sliceKey] = { cases, prefixes, negatives };
  }
  return bySlice;
}

function selectedFlows(flows: PackedBrunoFlow[], slice: BrunoSliceBinding) {
  const selected = new Map<number, Set<number>>();
  function include(ref: PackedBrunoRef) {
    const [flowIndex, stepIndex] = ref;
    packedBrunoStep(flows, ref);
    const indexes = selected.get(flowIndex);
    if (indexes) indexes.add(stepIndex);
    else selected.set(flowIndex, new Set([stepIndex]));
  }
  for (const { binding, detailReads } of slice.cases) {
    include(binding);
    detailReads.forEach(include);
  }
  slice.prefixes.forEach(include);
  slice.negatives.forEach(include);

  return [...selected]
    .sort(([a], [b]) => a - b)
    .map(([flowIndex, indexes]) => {
      const flow = flows[flowIndex]!;
      const steps = [...indexes]
        .sort((a, b) => a - b)
        .map((index) => flow.steps[index]!);
      const entry =
        flow.entry.status === 'available'
          ? {
              ...flow.entry,
              requestFiles: flow.entry.requestFiles.slice(
                0,
                steps.at(-1)!.requestCount!,
              ),
            }
          : flow.entry;
      return { ...flow, steps, entry };
    });
}

/** Check slice ownership and positions when the domain context is unavailable. */
export function checkBrunoSliceReferences(
  binding: BrunoToolBinding,
  flows = resolveBrunoFlows(binding.data),
): void {
  for (const [sliceKey, slice] of Object.entries(binding.data.bySlice)) {
    for (const ref of slice.prefixes) packedBrunoStep(flows, ref);
    const authored = new Set<string>();
    for (const { binding: ref, detailReads } of slice.cases) {
      const { flow, step } = packedBrunoStep(flows, ref);
      if (!step.negativeOf)
        authored.add(
          implementationOccurrenceKey({
            flowId: flow.flowId,
            occurrenceId: step.occurrenceId,
          }),
        );
      for (const detail of detailReads) {
        const read = packedBrunoStep(flows, detail);
        if (read.flow !== flow || read.step.method !== 'GET')
          throw new Error(`PUBLISHED_SLICE_DETAIL: ${sliceKey}`);
      }
    }
    for (const ref of slice.negatives) {
      const { step } = packedBrunoStep(flows, ref);
      if (
        !step.negativeOf ||
        !authored.has(implementationOccurrenceKey(step.negativeOf))
      )
        throw new Error(`PUBLISHED_SLICE_NEGATIVE: ${sliceKey}`);
    }
  }
}

export type ResolvedBrunoSlice = BrunoSliceMetadata & {
  firstEntry?: ImplementationOccurrence;
  noEntryReason?: string;
  formalAcceptance: string;
  flows: PackedBrunoFlow[];
  cases: {
    binding: BrunoOccurrenceBinding;
    inPlaceNegatives: BrunoOccurrenceBinding[];
    otherNegatives: BrunoOccurrenceBinding[];
    detailReads: BrunoOccurrenceBinding[];
  }[];
  prefixes: BrunoOccurrenceBinding[];
};

/** Resolve one slice for presentation using its references into the Bruno binding. */
export function readBrunoSlice(
  { data }: BrunoToolBinding,
  sliceKey: string,
): ResolvedBrunoSlice | undefined {
  if (!Object.hasOwn(data.bySlice, sliceKey)) return undefined;
  const slice = data.bySlice[sliceKey]!;
  const flows = resolveBrunoFlows(data);
  const resolved = new Map<string, BrunoOccurrenceBinding>();
  function resolve(ref: PackedBrunoRef): BrunoOccurrenceBinding {
    const { flow, step } = packedBrunoStep(flows, ref);
    const { flowId, tier, entry } = flow;
    const { obligations, unsupported, requestCount, ...details } = step;
    const { occurrenceId } = step;
    const key = implementationOccurrenceKey({ flowId, occurrenceId });
    const existing = resolved.get(key);
    if (existing) return existing;
    const prefix = acceptanceObligationPrefix(flowId, occurrenceId);
    let resolvedEntry: BrunoOccurrenceBinding['entry'];
    if (entry.status === 'available') {
      const prefixFiles = entry.requestFiles
        .slice(0, requestCount!)
        .map((file) => `${entry.folder}/${file}`);
      const file = prefixFiles.at(-1);
      if (!file) throw new Error(`PUBLISHED_SLICE_COMMAND: ${key}`);
      const command = brunoPrefixCommand(data, entry, requestCount!);
      resolvedEntry = {
        status: 'available',
        folder: entry.folder,
        configFiles: entry.configFiles,
        prefixFiles,
        file,
        command,
      };
    } else {
      resolvedEntry = entry;
    }
    const binding: BrunoOccurrenceBinding = {
      ...details,
      flowId,
      tier,
      obligationIds: obligations.map((suffix) => prefix + suffix),
      unsupportedObligationIds: unsupported.map((suffix) => prefix + suffix),
      entry: resolvedEntry,
    };
    resolved.set(key, binding);
    return binding;
  }

  const allNegatives = slice.negatives.map(resolve);
  const negativesBySource = Map.groupBy(allNegatives, ({ negativeOf }) => {
    if (!negativeOf) throw new Error(`PUBLISHED_SLICE_NEGATIVE: ${sliceKey}`);
    return implementationOccurrenceKey(negativeOf);
  });
  const cases = slice.cases.map(({ binding: ref, detailReads }) => {
    const binding = resolve(ref);
    const key = implementationOccurrenceKey(binding);
    const inPlaceNegatives = negativesBySource.get(key) ?? [];
    return {
      binding,
      inPlaceNegatives,
      otherNegatives: binding.negativeOf
        ? []
        : inPlaceNegatives.length
          ? allNegatives.filter(
              (negative) =>
                implementationOccurrenceKey(negative.negativeOf!) !== key,
            )
          : allNegatives,
      detailReads: detailReads.map(resolve),
    };
  });
  const first = cases.find(
    ({ binding }) =>
      binding.entry.status === 'available' && !binding.negativeOf,
  )?.binding;
  const { cwd, cwdBase, requestFileBase, environment } = data;
  return {
    cwd,
    cwdBase,
    requestFileBase,
    environment,
    formalAcceptance,
    ...(first
      ? {
          firstEntry: {
            flowId: first.flowId,
            occurrenceId: first.occurrenceId,
          },
        }
      : { noEntryReason }),
    flows: selectedFlows(flows, slice),
    cases,
    prefixes: slice.prefixes.map(resolve),
  };
}

/** Bind a slice to only its selected occurrences and the assets their prefixes use. */
export function brunoSliceDigest(
  { data }: BrunoToolBinding,
  sliceKey: string,
  byteDigests: Readonly<Record<string, string>>,
  flows = resolveBrunoFlows(data),
): string {
  if (!Object.hasOwn(data.bySlice, sliceKey))
    throw new Error(`PUBLISHED_SLICE_BINDING: ${sliceKey}`);
  const slice = data.bySlice[sliceKey]!;
  const { cwd, cwdBase, requestFileBase, environment } = data;
  const selected = selectedFlows(flows, slice);
  const inputs = new Set<string>();
  for (const { entry } of selected) {
    if (entry.status === 'native-only') continue;
    for (const file of entry.configFiles) inputs.add(file);
    for (const file of entry.requestFiles)
      inputs.add(`${entry.folder}/${file}`);
  }
  function occurrenceKey(ref: PackedBrunoRef) {
    const { flow, step } = packedBrunoStep(flows, ref);
    return implementationOccurrenceKey({
      flowId: flow.flowId,
      occurrenceId: step.occurrenceId,
    });
  }
  return digestOf({
    cwd,
    cwdBase,
    requestFileBase,
    environment,
    flows: selected,
    cases: slice.cases.map(({ binding, detailReads }) => ({
      binding: occurrenceKey(binding),
      detailReads: detailReads.map(occurrenceKey),
    })),
    prefixes: slice.prefixes.map(occurrenceKey),
    negatives: slice.negatives.map(occurrenceKey),
    bytes: [...inputs].sort().map((file) => {
      if (!Object.hasOwn(byteDigests, file))
        throw new Error(`PUBLISHED_SLICE_FILE: ${file}`);
      return [file, byteDigests[file]];
    }),
  });
}
