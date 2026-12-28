import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import {
  ModelingRehearseResponseSchema,
  type ModelingRef,
  type ModelingRequest,
} from '@evidence/protocol/modeling';
import type { DomainModelDocument } from '@evidence/schema';
import { expect, it } from 'vitest';
import { rehearse, type RehearsalRefs } from './rehearse.js';

type Request = Extract<ModelingRequest, { name: 'rehearse' }>['arguments'];
const base = { revision: 1, digest: 'a'.repeat(64) };

function refsForTest(): RehearsalRefs {
  const keys = new Map<string, string>();
  const handles = new Map<string, ModelingRef>();
  return {
    issue(kind, key) {
      const scoped = `${kind}:${key}`;
      let ref = handles.get(scoped);
      if (!ref) {
        ref = { kind, id: `ref-${keys.size + 1}` };
        keys.set(`${kind}:${ref.id}`, key);
        handles.set(scoped, ref);
      }
      return ref;
    },
    resolve: ({ kind, id }) => keys.get(`${kind}:${id}`),
  };
}

function run(
  document: DomainModelDocument,
  refs: RehearsalRefs,
  request: Request,
) {
  return ModelingRehearseResponseSchema.parse(
    rehearse(document, request, refs),
  );
}

it('replays saved evidence and locates a failed runtime assertion at its real step', () => {
  const document = createRehearsablePaymentModel();
  const refs = refsForTest();
  const ref = { ...refs.issue('story', 'payment'), kind: 'story' } as const;
  const request = { ref, base, mode: 'replay' } as const;
  const sign = refs.issue('step', 'payment#sign');
  expect(run(document, refs, request)).toMatchObject({
    status: 'ok',
    passed: true,
    compiledCount: 3,
    totalCount: 3,
    sources: expect.arrayContaining([
      { ref: sign, field: 'values.total_minor_units', value: 200 },
    ]),
  });

  document.stories[0]!.steps[0]!.expect = { '$.total_minor_units': 201 };
  expect(run(document, refs, request)).toMatchObject({
    status: 'ok',
    passed: false,
    compiledCount: 0,
    totalCount: 3,
    data: {
      blockingRef: sign,
      steps: [
        { ref: sign, passed: false },
        { passed: false },
        { passed: false },
      ],
    },
    gaps: [
      expect.objectContaining({
        ref: sign,
        message: expect.stringContaining('total_minor_units'),
      }),
    ],
  });
});

it('keeps private failure identities out of saved payment replay responses', () => {
  const document = createRehearsablePaymentModel();
  const payment = document.stories[0]!;
  payment.steps[2]!.actorRef = payment.steps[1]!.actorRef;
  payment.fixtures = [
    {
      id: 'catalogue-item',
      workObjectRef: document.entities.find(
        ({ key }) => key === 'thing.product',
      )!.id,
      values: {},
    },
  ];
  const refs = refsForTest();
  const ref = { ...refs.issue('story', payment.id), kind: 'story' } as const;
  const result = run(document, refs, { ref, base, mode: 'replay' });
  if (result.status !== 'ok') throw Error(JSON.stringify(result));
  expect(result.gaps).toEqual([
    {
      code: 'execution_failed',
      ref: refs.issue('step', 'payment#sign'),
      message: '领域前提 payment#catalogue-item：尚未输入【商品.商品编码】。',
    },
    {
      code: 'execution_failed',
      ref: refs.issue('step', 'payment#confirm'),
      message: 'HTTP 403。Role cannot emit 付款确认.',
    },
  ]);
});

it('runs what-if caller inputs through the calculation and does not modify the source', () => {
  const document = createRehearsablePaymentModel();
  const original = structuredClone(document);
  const refs = refsForTest();
  const ref = {
    ...refs.issue('example', 'payment:payment#sign'),
    kind: 'example',
  } as const;
  const sign = refs.issue('step', 'payment#sign');
  const result = run(document, refs, {
    mode: 'what_if',
    ref,
    base,
    changes: [{ kind: 'input', ref, field: 'quantity', value: 3 }],
  });
  expect(result).toMatchObject({
    status: 'ok',
    passed: true,
    totalCount: 1,
    data: {
      diff: expect.arrayContaining([
        {
          kind: 'updated',
          ref: sign,
          field: 'input.quantity',
          before: 2,
          after: 3,
        },
        {
          kind: 'updated',
          ref: sign,
          field: 'values.total_minor_units',
          before: 200,
          after: 300,
        },
      ]),
    },
  });
  expect(document).toEqual(original);
  expect(
    run(document, refs, {
      mode: 'what_if',
      ref,
      base,
      changes: [{ kind: 'input', ref, field: 'total_minor_units', value: 999 }],
    }),
  ).toMatchObject({ status: 'denied' });
});

it('replays a saved journey, applies only its contextual step clocks, and reports missing evidence', () => {
  const document = createRehearsablePaymentModel();
  document.journeys = [
    {
      type: 'journey',
      id: 'checkout',
      title: 'Checkout',
      rootStoryId: 'payment',
      prerequisiteBindings: [],
      roleBindings: [],
    },
  ];
  const refs = refsForTest();
  const ref = {
    ...refs.issue('journey', 'checkout'),
    kind: 'journey',
  } as const;
  const request = {
    ...refs.issue('step', 'checkout:payment#request'),
    kind: 'step',
  } as const;
  const confirm = {
    ...refs.issue('step', 'checkout:payment#confirm'),
    kind: 'step',
  } as const;
  expect(run(document, refs, { mode: 'replay', ref, base })).toMatchObject({
    status: 'ok',
    passed: true,
    data: {
      steps: [
        { passed: true },
        { ref: request, passed: true },
        { ref: confirm, passed: true },
      ],
    },
  });
  expect(
    run(document, refs, {
      mode: 'what_if',
      ref,
      base,
      changes: [{ kind: 'time', ref: confirm, asOf: '2026-01-01T02:00:00Z' }],
    }),
  ).toMatchObject({
    status: 'ok',
    data: {
      diff: expect.arrayContaining([
        {
          kind: 'updated',
          ref: confirm,
          field: 'asOf',
          before: '2026-01-01T00:30:00Z',
          after: '2026-01-01T02:00:00Z',
        },
        {
          kind: 'updated',
          ref: confirm,
          field: 'rules.rule.payment-completed',
          before: true,
          after: false,
        },
      ]),
    },
  });
  expect(
    run(document, refs, {
      mode: 'what_if',
      ref,
      base,
      changes: [{ kind: 'missing_evidence', ref: request }],
    }),
  ).toMatchObject({
    status: 'ok',
    passed: false,
    compiledCount: 1,
    totalCount: 3,
    data: {
      blockingRef: request,
      steps: [
        { passed: true },
        { ref: request, passed: false },
        { ref: confirm, passed: false },
      ],
      diff: expect.arrayContaining([
        { kind: 'removed', ref: request, field: 'evidence', before: true },
        {
          kind: 'updated',
          ref: confirm,
          field: 'status',
          before: 201,
          after: 422,
        },
      ]),
    },
  });
  const other = {
    ...refs.issue('step', 'payment#request'),
    kind: 'step',
  } as const;
  expect(
    run(document, refs, {
      mode: 'what_if',
      ref,
      base,
      changes: [{ kind: 'missing_evidence', ref: other }],
    }),
  ).toMatchObject({ status: 'denied' });
});

it('keeps two journey occurrences of one authored case isolated', () => {
  const document = createRehearsablePaymentModel();
  const payment = document.stories[0]!;
  const provider = { ...payment, id: 'provider', steps: [payment.steps[0]!] };
  payment.steps = payment.steps
    .slice(1)
    .map((step, index) => ({ ...step, sequence: index + 1 }));
  payment.steps[0]!.basedOn = ['left#sign'];
  payment.prerequisites = [
    { storyId: provider.id, alias: 'left' },
    { storyId: provider.id, alias: 'right' },
  ];
  document.stories.push(provider);
  document.journeys.push({
    type: 'journey',
    id: 'checkout',
    title: 'Checkout',
    rootStoryId: payment.id,
    prerequisiteBindings: [],
    roleBindings: [],
  });
  const refs = refsForTest();
  const ref = {
    ...refs.issue('journey', 'checkout'),
    kind: 'journey',
  } as const;
  const left = {
    ...refs.issue('step', 'checkout:left#sign'),
    kind: 'step',
  } as const;
  const right = {
    ...refs.issue('step', 'checkout:right#sign'),
    kind: 'step',
  } as const;
  expect(
    run(document, refs, {
      mode: 'what_if',
      ref,
      base,
      changes: [{ kind: 'input', ref: right, field: 'quantity', value: 3 }],
    }),
  ).toMatchObject({
    status: 'ok',
    passed: true,
    sources: expect.arrayContaining([
      { ref: left, field: 'values.total_minor_units', value: 200 },
      { ref: right, field: 'values.total_minor_units', value: 300 },
    ]),
    data: {
      diff: expect.not.arrayContaining([
        expect.objectContaining({ ref: left }),
      ]),
    },
  });
});

it('reports an undated step as a blocker rather than compiling it by shape', () => {
  const document = createRehearsablePaymentModel();
  const refs = refsForTest();
  const ref = { ...refs.issue('story', 'payment'), kind: 'story' } as const;
  const step = refs.issue('step', 'payment#request');
  delete document.stories[0]!.steps[1]!.asOf;
  expect(run(document, refs, { mode: 'replay', ref, base })).toMatchObject({
    status: 'ok',
    passed: false,
    compiledCount: 1,
    totalCount: 3,
    data: { blockingRef: step },
    gaps: expect.arrayContaining([
      { code: 'missing_as_of', ref: step, message: expect.any(String) },
    ]),
  });
});

it('does not pass an unbound story template even if its local commands could run', () => {
  const document = createRehearsablePaymentModel();
  const payment = document.stories[0]!;
  payment.inputs = [
    { id: 'prior', entityRef: payment.steps[0]!.workObjectRef },
  ];
  const refs = refsForTest();
  const ref = { ...refs.issue('story', 'payment'), kind: 'story' } as const;
  expect(run(document, refs, { mode: 'replay', ref, base })).toMatchObject({
    status: 'ok',
    passed: false,
    compiledCount: 0,
    totalCount: 3,
    gaps: [{ code: 'unbound_story', ref, message: expect.any(String) }],
  });
});
