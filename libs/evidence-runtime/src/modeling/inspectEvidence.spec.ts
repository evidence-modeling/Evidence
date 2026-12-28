import { strictValidateDomainModel } from '@evidence/model-core';
import {
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import {
  ModelingInspectResponseSchema,
  ModelingRehearseResponseSchema,
  type ModelingRef,
} from '@evidence/protocol/modeling';
import { digestCanonicalJson } from '@evidence/schema';
import { expect, it } from 'vitest';
import { inspect, References } from './inspect.js';
import { rehearse } from './rehearse.js';

const base = { revision: 1, digest: 'a'.repeat(64) };
const scope = { contexts: 'all', createContexts: false } as const;

function installmentFixture() {
  const fixture = createFinanceReplayFixture('installments');
  const { model } = fixture;
  const unusedSlot = model.entities.find(
    ({ key }) => key === 'role.finance-handoff',
  );
  model.entities = model.entities.filter((entity) => entity !== unusedSlot);
  model.relationships = model.relationships.filter(
    ({ targetRef }) => targetRef !== unusedSlot?.id,
  );
  return fixture;
}

it('traces one original across delegated paths and does not conflate independent receipts with equal values', async () => {
  for (const mode of ['shared', 'independent'] as const) {
    const { model } = createFinanceReplayFixture(mode);
    const refs = new References();
    const ref = refs.issue('journey', 'accounting');
    const result = ModelingInspectResponseSchema.parse(
      await inspect(
        '',
        model,
        base,
        scope,
        refs,
        {
          view: 'sources',
          ref,
          fields: ['paid_minor_units'],
          limit: 30,
        },
        new Map(),
      ),
    );
    expect(result.status).toBe('ok');
    if (result.status !== 'ok' || result.data.view !== 'sources')
      throw Error('Missing sources');
    const { items } = result.data;
    expect(items).toHaveLength(mode === 'shared' ? 1 : 2);
    expect(items.map(({ value }) => value)).toEqual(items.map(() => 40));
    expect(new Set(items.map(({ ref }) => ref.id)).size).toBe(items.length);
    expect(items[0]?.origin).toMatchObject({
      flow: ref,
      story: refs.issue('story', 'payment'),
      step: refs.issue('step', 'payment#confirm'),
      valueSource: { kind: 'authored' },
      instancePath: expect.arrayContaining(['@accounting-call']),
    });
    const limited = await inspect(
      '',
      model,
      base,
      { ...scope, contexts: [] },
      refs,
      {
        view: 'sources',
        ref: items[0]!.ref,
        limit: 30,
      },
      new Map(),
    );
    expect(limited).not.toHaveProperty('data');
  }
});

it.each(['slot', 'provider'] as const)(
  'keeps simulation provenance from the %s during delegated replay',
  async (origin) => {
    const { model } = createFinanceReplayFixture('shared');
    const template = model.stories.find(
      ({ id }) => id === (origin === 'slot' ? 'caller' : 'finance'),
    )!;
    const marked = origin === 'slot' ? template.steps[0]! : template;
    marked.provenance = 'simulation';
    const refs = new References();
    const read = async (kind: 'story' | 'journey', id: string) =>
      ModelingInspectResponseSchema.parse(
        await inspect(
          '',
          model,
          base,
          scope,
          refs,
          {
            view: 'sources',
            ref: refs.issue(kind, id),
            fields: ['recognized_minor_units', 'paid_minor_units'],
            limit: 10,
          },
          new Map(),
        ),
      );
    expect(await read('journey', 'accounting')).toMatchObject({
      status: 'ok',
      data: {
        items: [
          {
            field: 'values.paid_minor_units',
            value: 40,
            provenance: 'simulation',
          },
          {
            field: 'values.recognized_minor_units',
            value: 40,
            provenance: 'simulation',
          },
        ],
      },
    });
    const independent = await read('story', 'payment');
    if (independent.status !== 'ok' || independent.data.view !== 'sources')
      throw Error('Missing payment sources');
    expect(independent.data.items[0]?.value).toBe(40);
    expect(independent.data.items[0]).not.toHaveProperty('provenance');
  },
);

it('marks aggregate replay decisions that use another simulated payment', () => {
  const { model } = installmentFixture();
  const branch = model.stories.find(({ id }) => id === 'remainder')!;
  branch.steps[0]!.provenance = 'simulation';
  // Both payments attach to the request, not to one another. The completion
  // decision binds both receipts even though the second is not marked.
  branch.steps[1]!.basedOn = ['payment#request'];
  expect(strictValidateDomainModel(model).issues).toEqual([]);
  const refs = new References();
  const result = ModelingRehearseResponseSchema.parse(
    rehearse(
      model,
      {
        mode: 'replay',
        base,
        ref: { kind: 'story', id: refs.issue('story', branch.id).id },
      },
      refs,
    ),
  );
  if (result.status !== 'ok' || result.mode !== 'replay')
    throw Error('Missing replay');
  const second = result.data.steps.find(
    ({ ref }) => refs.resolve(ref) === 'remainder#remainder',
  )?.ref;
  if (!second) throw Error(JSON.stringify(result.gaps));
  expect(result.sources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        ref: second,
        field: 'requestTransitions',
        provenance: 'simulation',
        value: [expect.objectContaining({ nextState: 'completed' })],
      }),
      expect.objectContaining({
        ref: refs.issue('rule', 'rule.payment-completed'),
        field: 'outcome',
        provenance: 'simulation',
        value: { step: second, value: true },
      }),
    ]),
  );
  const receipt = result.sources.find(
    ({ field, ref }) =>
      field === 'values.paid_minor_units' && ref.id === second.id,
  );
  expect(receipt?.value).toBe(160);
  expect(receipt).not.toHaveProperty('provenance');
});

it('keeps authored and overridden instances distinct through reordering and does not reassign a removed occurrence', async () => {
  const model = createRehearsablePaymentModel();
  const root = model.stories[0];
  const first = root?.steps[0];
  if (!root || !first) throw Error('Missing payment story');
  const provider = { ...root, id: 'provider', steps: [first] };
  root.steps = root.steps
    .slice(1)
    .map((step, i) => ({ ...step, sequence: i + 1 }));
  const request = root.steps[0];
  if (!request) throw Error('Missing request');
  request.basedOn = ['left#sign'];
  root.prerequisites = [
    { storyId: provider.id, alias: 'left' },
    { storyId: provider.id, alias: 'right' },
  ];
  model.stories.push(provider);
  const journey = {
    type: 'journey' as const,
    id: 'checkout',
    title: 'Checkout',
    rootStoryId: root.id,
    roleBindings: [],
    prerequisiteBindings: [
      {
        targetRef: 'left',
        instanceOverrides: { steps: { sign: { values: { quantity: 2 } } } },
      },
    ],
  };
  model.journeys.push(journey);
  const refs = new References();
  const flow = refs.issue('journey', journey.id);
  const sources = async (ref: ModelingRef = flow) =>
    ModelingInspectResponseSchema.parse(
      await inspect(
        '',
        model,
        { ...base, digest: digestCanonicalJson(model) },
        scope,
        refs,
        {
          view: 'sources',
          ref,
          limit: 30,
          fields: ['quantity'],
        },
        new Map(),
      ),
    );
  const left = refs.issue('source', 'checkout:left#sign');
  const right = refs.issue('source', 'checkout:right#sign');
  for (const [ref, kind] of [
    [left, 'instance'],
    [right, 'authored'],
  ] as const)
    expect(await sources(ref)).toMatchObject({
      status: 'ok',
      data: { items: [{ ref, value: 2, origin: { valueSource: { kind } } }] },
    });
  root.prerequisites.reverse();
  const reordered = await sources();
  expect(reordered).toMatchObject({
    status: 'ok',
    data: {
      items: expect.arrayContaining([
        expect.objectContaining({ ref: left, value: 2 }),
        expect.objectContaining({ ref: right, value: 2 }),
      ]),
    },
  });
  root.prerequisites = root.prerequisites.filter(
    ({ alias }) => alias !== 'right',
  );
  expect(await sources(right)).toMatchObject({ status: 'stale' });
  expect(await sources(left)).toMatchObject({
    status: 'ok',
    data: { items: [{ ref: left, value: 2 }] },
  });
});

it('reports actual collection bindings, downstream fields, and replays one exact receipt removal or replacement', async () => {
  const { model, financeRule } = installmentFixture();
  const refs = new References();
  const flow = {
    kind: 'story',
    id: refs.issue('story', 'remainder').id,
  } as const;
  const receipt = {
    kind: 'source',
    id: refs.issue('source', 'remainder#remainder').id,
  } as const;
  const handoff = refs.issue('step', 'remainder#handoff');
  const query = async (
    view: 'rule_scope' | 'impact' | 'sources',
    ref: ModelingRef,
  ) =>
    ModelingInspectResponseSchema.parse(
      await inspect(
        '',
        model,
        base,
        scope,
        refs,
        { view, ref, limit: 30 },
        new Map(),
      ),
    );
  expect(
    await query('rule_scope', refs.issue('rule', financeRule)),
  ).toMatchObject({
    status: 'ok',
    data: {
      items: [
        {
          name: 'receipts',
          type: 'list',
          value: {
            cardinality: 'many',
            fields: expect.arrayContaining([
              {
                name: 'paid_minor_units',
                label: expect.any(String),
                required: true,
                type: 'int',
              },
            ]),
            operations: expect.arrayContaining(['sum']),
            example: expect.stringContaining('paid_minor_units'),
          },
        },
      ],
    },
  });
  expect(await query('impact', receipt)).toMatchObject({
    status: 'ok',
    data: {
      items: expect.arrayContaining([
        expect.objectContaining({
          ref: handoff,
          fields: ['values.recognized_minor_units'],
        }),
      ]),
    },
  });
  expect(strictValidateDomainModel(model).issues).toEqual([]);
  const original = structuredClone(model);
  const request = { base, ref: flow, mode: 'what_if' } as const;
  const changed = ModelingRehearseResponseSchema.parse(
    rehearse(
      model,
      {
        ...request,
        changes: [
          {
            kind: 'input',
            ref: receipt,
            field: 'paid_minor_units',
            value: 150,
          },
        ],
      },
      refs,
    ),
  );
  expect(changed).toMatchObject({
    status: 'ok',
    passed: true,
    gaps: [],
    data: {
      diff: expect.arrayContaining([
        {
          kind: 'updated',
          ref: handoff,
          field: 'values.recognized_minor_units',
          before: 200,
          after: 190,
        },
      ]),
    },
  });
  expect(model).toEqual(original);
  // Both receipts are directly bound so omitting the second leaves the first in scope.
  model.stories
    .find(({ id }) => id === 'remainder')!
    .steps.at(-1)!
    .basedOn.push('partial');
  const withDirectBinding = structuredClone(model);
  const omitted = ModelingRehearseResponseSchema.parse(
    rehearse(
      model,
      {
        ...request,
        changes: [{ kind: 'missing_evidence', ref: receipt }],
      },
      refs,
    ),
  );
  expect(omitted).toMatchObject({
    status: 'ok',
    passed: true,
    data: {
      diff: expect.arrayContaining([
        {
          kind: 'updated',
          ref: handoff,
          field: 'values.recognized_minor_units',
          before: 200,
          after: 40,
        },
      ]),
    },
  });
  expect(model).toEqual(withDirectBinding);
  expect(
    original.stories.find(({ id }) => id === 'remainder')!.steps.at(-1)!
      .basedOn,
  ).toEqual(['remainder']);
});
