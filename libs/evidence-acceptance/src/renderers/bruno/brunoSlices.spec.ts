import { beforeAll, expect, it } from 'vitest';
import {
  buildAcceptancePlan,
  serializeAcceptancePlan,
  summarizeCoverage,
  validateAcceptancePlan,
  type AcceptancePlan,
} from '@evidence/acceptance-compiler';
import {
  buildImplementationContext,
  type ImplementationContext,
} from '@evidence/acceptance-compiler/implementation';
import { compactCanonicalJson, digestBytes } from '@evidence/schema';
import { loadExample } from '../../../tests/support/fulfillmentExamples.js';
import {
  projectBrunoImplementation,
  projectImplementationArtifacts,
} from '../../extensions.js';
import { brunoSliceDigest, readBrunoSlice } from './brunoSlices.js';
import type { PackedBrunoRef } from './packedBrunoBindings.js';
import {
  readProjectionResult,
  type ProjectionResult,
} from './projectionResult.js';

let plan: AcceptancePlan;
let context: ImplementationContext;
let projection: ProjectionResult;
let sliceKey: string;

beforeAll(async () => {
  const fixture = await loadExample('commodity-rfp');
  plan = buildAcceptancePlan(
    fixture.document,
    fixture.projection,
    { kind: 'workspace' },
    fixture.deliveryPolicy,
  );
  context = buildImplementationContext({
    model: fixture.document,
    delivery: fixture.snapshot,
    plan,
  });
  projection = projectBrunoImplementation(
    plan,
    fixture.snapshot,
    undefined,
    context,
  );
  sliceKey = context.slices.find(({ data }) =>
    data.operations.some(
      ({ method, path }) => method === 'POST' && path === '/commodity-orders',
    ),
  )!.data.sliceKey;
});

it('keeps subscription delivery within budget without dropping a branch or capability', async () => {
  const { document, snapshot, projection, deliveryPolicy } = await loadExample(
    'column-subscription',
  );
  const plan = buildAcceptancePlan(
    document,
    projection,
    { kind: 'workspace' },
    deliveryPolicy,
  );
  const context = buildImplementationContext({
    model: document,
    delivery: snapshot,
    plan,
  });
  const wire = serializeAcceptancePlan(plan);
  const bytes = compactCanonicalJson(wire) + '\n';
  expect(Buffer.byteLength(bytes)).toBeLessThanOrEqual(6_000_000);
  const restored = validateAcceptancePlan(JSON.parse(bytes));
  expect(summarizeCoverage(restored)).toEqual(summarizeCoverage(plan));
  expect(restored.data.flows).toEqual(plan.data.flows);
  const { files } = projectImplementationArtifacts({
    model: document,
    delivery: snapshot,
    plan,
  });
  expect(Buffer.byteLength(files['plan.json']!)).toBeLessThanOrEqual(1_000_000);
  expect(Buffer.byteLength(files['manifest.json']!)).toBeLessThanOrEqual(
    300_000,
  );
  const { data } = projectBrunoImplementation(
    plan,
    snapshot,
    undefined,
    context,
  );
  expect(Object.keys(data.binding.data.bySlice).sort()).toEqual(
    context.slices.map(({ data }) => data.sliceKey).sort(),
  );
  expect(
    Buffer.byteLength(data.files['bruno-tool-binding.json']!),
  ).toBeLessThanOrEqual(500_000);
}, 45_000);

it('keeps slice digests stable when unrelated global indexes change and includes prerequisite bytes', () => {
  const { binding, files } = projection.data;
  const digests = Object.fromEntries(
    Object.entries(files).map(([file, bytes]) => [
      file,
      `sha256:${digestBytes(bytes)}`,
    ]),
  );
  const original = brunoSliceDigest(binding, sliceKey, digests);
  const shifted = structuredClone(binding);
  const slice = shifted.data.bySlice[sliceKey]!;
  shifted.data.bySlice = { [sliceKey]: slice };
  shifted.data.flows.unshift({
    ...shifted.data.flows[0]!,
    flowId: 'unrelated',
  });
  shifted.data.planDigest = `sha256:${digestBytes('updated plan')}`;
  const move = ([flowIndex, stepIndex]: PackedBrunoRef): PackedBrunoRef => [
    flowIndex + 1,
    stepIndex,
  ];
  slice.cases = slice.cases.map(({ binding: ref, detailReads }) => ({
    binding: move(ref),
    detailReads: detailReads.map(move),
  }));
  slice.negatives = slice.negatives.map(move);
  slice.prefixes = slice.prefixes.map(move);
  expect(brunoSliceDigest(shifted, sliceKey, digests)).toBe(original);

  const { entry } = readBrunoSlice(binding, sliceKey)!.cases.find(
    ({ binding: { flowId, occurrenceId } }) =>
      flowId === 'order-from-quotation' &&
      occurrenceId === 'order-from-quotation#sign',
  )!.binding;
  expect(entry.status).toBe('available');
  if (entry.status !== 'available')
    throw new Error('Expected runnable signing case');
  const prerequisite = entry.prefixFiles[0]!;
  expect(prerequisite).not.toBe(entry.file);
  expect(
    brunoSliceDigest(binding, sliceKey, {
      ...digests,
      [prerequisite]: `sha256:${digestBytes('updated prerequisite')}`,
    }),
  ).not.toBe(original);
});

it('rejects reordered slice cases even when the projected binding file agrees', () => {
  const changed = structuredClone(projection);
  const { binding, files } = changed.data;
  const { cases } = binding.data.bySlice[sliceKey]!;
  [cases[0], cases[1]] = [cases[1]!, cases[0]!];
  files['bruno-tool-binding.json'] = `${compactCanonicalJson(binding)}\n`;
  expect(() => readProjectionResult(changed, plan, context)).toThrow(
    'BRUNO_BINDING_SLICE',
  );
});
