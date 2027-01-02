import { resolve } from 'node:path';
import { readWorkspaceSnapshot } from '../workspaces.js';
import {
  createDomainGraph,
  strictValidateDomainModel,
  upsertStoryComposition,
} from '@evidence/model-core';
import {
  evidenceScene,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import {
  ModelingInspectResponseSchema,
  ModelingRehearseResponseSchema,
  type ModelingRef,
} from '@evidence/protocol/modeling';
import { digestCanonicalJson, type RuleAST } from '@evidence/schema';
import { expect, it } from 'vitest';
import { inspect, References } from './inspect.js';
import { inspectRuleScope } from './inspectEvidence.js';
import { rehearse } from './rehearse.js';

const base = { revision: 1, digest: 'a'.repeat(64) };
const scope = { contexts: 'all', createContexts: false } as const;

it('only exposes previous, next and operation on resource writes', () => {
  const model = createRehearsablePaymentModel();
  const graph = createDomainGraph(model);
  const refs = new References();
  const product = model.entities.find(({ key }) => key === 'thing.product')!;
  if (product.category !== 'participant') throw Error('Expected a resource');
  const payment = model.rules.find(
    ({ id }) => id === 'rule.payment-completed',
  )!;
  const writeFields = (rule: RuleAST) =>
    inspectRuleScope(graph, rule, refs, (name) =>
      ['previous', 'next', 'operation'].includes(name),
    ).map(({ name }) => name);
  expect(writeFields(payment)).toEqual([]);
  expect(
    writeFields({
      type: 'rule',
      kind: 'invariant',
      id: 'rule.product-code',
      label: '商品编码不能为空',
      description: '商品变更后仍须有编码。',
      contextRef: product.contextRef,
      trigger: { event: 'on_write', subjectRef: product.id },
      bindings: {},
      expression: 'next.product_code != ""',
      resultType: 'bool',
    }),
  ).toEqual(['previous', 'next', 'operation']);
});

it('discovers a narrative draft only with full visibility and never reports it as verified', async () => {
  const model = createRehearsablePaymentModel();
  model.stories.push({
    type: 'story',
    id: 'consider',
    title: '小林考虑购买',
    provenance: 'simulation',
    inputs: {},
    scenes: [
      {
        id: 'think',
        title: '决定',
        steps: [{ id: 'think', kind: 'narrative', text: '小林想再考虑一下。' }],
      },
    ],
  });
  const refs = new References();
  const query = { view: 'search', query: '小林考虑购买', limit: 10 } as const;
  const result = ModelingInspectResponseSchema.parse(
    await inspect('', model, base, scope, refs, query, new Map()),
  );
  if (result.status !== 'ok' || result.data.view !== 'search')
    throw Error('Missing story catalog');
  expect(result.data.items).toMatchObject([
    { title: '小林考虑购买', provenance: 'simulation' },
  ]);
  const ref = result.data.items[0]!.ref;
  if (ref.kind !== 'story') throw Error('Missing story handle');
  expect(
    ModelingRehearseResponseSchema.parse(
      rehearse(
        model,
        { ref: { kind: 'story', id: ref.id }, base, mode: 'replay' },
        refs,
      ),
    ),
  ).toMatchObject({
    status: 'ok',
    passed: false,
    compiledCount: 0,
    totalCount: 0,
  });
  expect(
    await inspect(
      '',
      model,
      base,
      { ...scope, contexts: [] },
      refs,
      query,
      new Map(),
    ),
  ).toMatchObject({ data: { items: [] } });
});
it('paginates the selected repeated call and reopens its projected clock and upstream fields', async () => {
  const { document } = await readWorkspaceSnapshot(
    resolve(
      import.meta.dirname,
      '../../../evidence-model-core/tests/fixtures/regression/commodity-rfp',
    ),
  );
  const model = structuredClone(document);
  const order = model.stories.find(({ id }) => id === 'direct-order')!;
  const [sign, bill] = evidenceScene(order).steps;
  const { narration: _sign, ...signed } = sign!;
  const { narration: _bill, ...requested } = bill!;
  model.stories.push({
    type: 'story',
    id: 'payment-child',
    title: '申请付款',
    provenance: 'simulation',
    inputs: { order: signed.objectRef },
    contextRef: order.contextRef,
    scenes: [
      {
        id: 'main',
        title: '付款',
        steps: [
          {
            ...requested,
            basedOn: ['input.order'],
            values: { id: 'bill' },
            sequence: 1,
          },
        ],
      },
    ],
  });
  model.stories.push({
    type: 'story',
    id: 'pair',
    title: '两次调用与对照',
    provenance: 'simulation',
    inputs: {},
    contextRef: order.contextRef,
    scenes: [
      {
        id: 'main',
        title: '付款',
        steps: ['A', 'B', 'C'].flatMap((id, i) => {
          const key = id.toLowerCase();
          const contract = `order-${key}`;
          return [
            {
              ...signed,
              id: contract,
              sequence: i * 2 + 1,
              values: { ...signed.values, id, quantity: i ? 8 : 3 },
            },
            {
              kind: 'reference' as const,
              id: `call-${key}`,
              storyRef: 'payment-child',
              bindings: { order: contract },
              overrides: { steps: { bill: { values: { id: `bill-${id}` } } } },
            },
          ];
        }),
      },
    ],
  });
  const refs = new References();
  const step = refs.issue('step', 'pair/call-b#bill');
  const read = async (query: {
    ref: ModelingRef;
    cursor?: string;
    limit: number;
    fields?: string[];
    depth?: number;
  }) => {
    const output = ModelingInspectResponseSchema.parse(
      await inspect(
        '',
        model,
        base,
        scope,
        refs,
        { view: 'sources', ...query },
        new Map(),
      ),
    );
    if (output.status !== 'ok' || output.data.view !== 'sources')
      throw Error('Missing sources');
    return output.data;
  };
  const first = await read({ ref: step, limit: 3 });
  expect(first.nextCursor).toBeDefined();
  const second = await read({ ref: step, limit: 3, cursor: first.nextCursor });
  expect(second.nextCursor).toBeDefined();
  const third = await read({ ref: step, limit: 3, cursor: second.nextCursor });
  const pages = [...first.items, ...second.items, ...third.items];
  let cursor = third.nextCursor;
  while (cursor) {
    const page = await read({ ref: step, limit: 3, cursor });
    pages.push(...page.items);
    cursor = page.nextCursor;
  }
  const upstream = pages.find(
    ({ field, value }) => field === 'values.id' && value === 'B',
  );
  const billed = pages.find(({ field }) => field === 'values.started_at');
  if (!upstream || !billed) throw Error('Missing exact evidence');
  expect(
    pages
      .filter(({ field }) => field === 'values.quantity')
      .map(({ ref, value }) => ({ ref, value })),
  ).toEqual([{ ref: upstream.ref, value: 8 }]);
  expect(billed).toMatchObject({
    value: requested.asOf,
    origin: { step, valueSource: { kind: 'clock' } },
  });
  expect(
    (
      await read({
        ref: billed.ref,
        fields: [billed.field],
        depth: 0,
        limit: 1,
      })
    ).items,
  ).toEqual([billed]);
  expect(pages.some(({ value }) => value === 'A' || value === 'C')).toBe(false);
});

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
    const ref = refs.issue('story', 'accounting');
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
      step: { kind: 'step' },
      valueSource: { kind: 'authored' },
      instancePath: expect.arrayContaining(['@accounting-call']),
    });
    for (const item of items) {
      const step = item.origin?.step;
      if (!step) throw Error('Missing receipt occurrence');
      expect(refs.resolve(step)).toBe(refs.resolve(item.ref));
    }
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

it('returns only applicable policies for authored steps, reused stories and composition instances', async () => {
  const { model, payment, requestRef } = createFinanceReplayFixture('shared');
  const finance = model.stories.find(({ id }) => id === 'finance')!;
  const policy = {
    type: 'assumption' as const,
    category: 'pricing_and_derivation' as const,
    status: 'ai_assumed' as const,
    impact: 'high' as const,
    rationale: '合同尚未确认。',
    currentChoice: '暂用方案',
    alternatives: [
      {
        id: 'retain-alternative',
        label: '另提方案',
        businessEffect: '重新核对口径',
      },
    ],
  };
  model.assumptions = [
    {
      ...policy,
      id: 'request-fee',
      summary: '付款申请手续费',
      targetRefs: [{ storyId: payment.id, entityIds: [requestRef] }],
    },
    {
      ...policy,
      id: 'contract-total',
      summary: '合同总额算法',
      targetRefs: [{ storyId: payment.id, ruleIds: ['rule.contract-total'] }],
    },
    {
      ...policy,
      id: 'paid-quote',
      summary: '付款确认口径',
      targetRefs: [{ storyId: payment.id, stepId: 'confirm' }],
    },
  ];
  finance.assumptionRefs = ['paid-quote'];
  const refs = new References();
  const paths = new Map<string, string>();
  const linkedPolicies = async (ref: ModelingRef) => {
    const response = ModelingInspectResponseSchema.parse(
      await inspect(
        '',
        model,
        base,
        scope,
        refs,
        { view: 'impact', ref, limit: 30 },
        paths,
      ),
    );
    if (response.status !== 'ok' || response.data.view !== 'impact')
      throw Error('Missing impact');
    return response.data.items
      .filter(({ ref }) => ref.kind === 'assumption')
      .map(({ summary }) => summary)
      .sort();
  };
  expect(
    await linkedPolicies(refs.issue('step', 'payment/payment#sign')),
  ).toEqual(['合同总额算法']);
  expect(
    await linkedPolicies(refs.issue('step', 'payment/payment#request')),
  ).toEqual(['付款申请手续费']);
  expect(
    await linkedPolicies(refs.issue('step', 'payment/payment#confirm')),
  ).toEqual(['付款确认口径']);
  expect(
    await linkedPolicies(refs.issue('step', 'finance/finance#handoff')),
  ).toEqual(['付款确认口径']);
  const composition = refs.issue('story', 'accounting');
  expect(await linkedPolicies(composition)).toEqual([
    '付款申请手续费',
    '付款确认口径',
    '合同总额算法',
  ]);
  const result = ModelingInspectResponseSchema.parse(
    await inspect(
      '',
      model,
      base,
      scope,
      refs,
      {
        view: 'sources',
        ref: composition,
        fields: ['requested_minor_units', 'recognized_minor_units'],
        limit: 12,
      },
      paths,
    ),
  );
  if (result.status !== 'ok' || result.data.view !== 'sources')
    throw Error('Missing composition receipts');
  const request = result.data.items.find(
    ({ field }) => field === 'values.requested_minor_units',
  )?.origin?.step;
  const handoff = result.data.items.find(
    ({ field }) => field === 'values.recognized_minor_units',
  )?.origin?.step;
  if (!request || !handoff)
    throw Error('Missing exact composition occurrences');
  expect(await linkedPolicies(request)).toEqual(['付款申请手续费']);
  expect(await linkedPolicies(handoff)).toEqual(['付款确认口径']);
});

it.each(['slot', 'provider'] as const)(
  'keeps simulation provenance from the %s during delegated replay',
  async (origin) => {
    const { model } = createFinanceReplayFixture('shared');
    const template = model.stories.find(
      ({ id }) => id === (origin === 'slot' ? 'caller' : 'finance'),
    )!;
    const marked =
      origin === 'slot' ? evidenceScene(template).steps[0]! : template;
    marked.provenance = 'simulation';
    const refs = new References();
    const read = async (id: string) =>
      ModelingInspectResponseSchema.parse(
        await inspect(
          '',
          model,
          base,
          scope,
          refs,
          {
            view: 'sources',
            ref: refs.issue('story', id),
            fields: ['recognized_minor_units', 'paid_minor_units'],
            limit: 10,
          },
          new Map(),
        ),
      );
    expect(await read('accounting')).toMatchObject({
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
    const independent = await read('payment');
    if (independent.status !== 'ok' || independent.data.view !== 'sources')
      throw Error('Missing payment sources');
    expect(independent.data.items[0]?.value).toBe(40);
    expect(independent.data.items[0]).not.toHaveProperty('provenance');
  },
);

it('marks aggregate replay decisions that use another simulated payment', () => {
  const { model } = installmentFixture();
  const branch = model.stories.find(({ id }) => id === 'remainder')!;
  evidenceScene(branch).steps[0]!.provenance = 'simulation';
  evidenceScene(branch).steps[1]!.basedOn = ['payment#request'];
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
    ({ ref }) => refs.resolve(ref) === 'remainder/remainder#remainder',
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
  const first = root && evidenceScene(root).steps[0];
  if (!root || !first) throw Error('Missing payment story');
  const provider = {
    ...root,
    id: 'provider',
    scenes: [{ ...evidenceScene(root), steps: [first] }],
  };
  evidenceScene(root).steps = evidenceScene(root)
    .steps.slice(1)
    .map((step, i) => ({ ...step, sequence: i + 1 }));
  const request = evidenceScene(root).steps[0];
  if (!request) throw Error('Missing request');
  request.basedOn = ['left#sign'];
  root.prerequisites = [
    { storyId: provider.id, alias: 'left' },
    { storyId: provider.id, alias: 'right' },
  ];
  model.stories.push(provider);
  const composition = {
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
  upsertStoryComposition(model, composition);
  const refs = new References();
  const flow = refs.issue('story', composition.id);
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
  const left = refs.issue('source', 'checkout/left#sign');
  const right = refs.issue('source', 'checkout/right#sign');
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
  const { model, financeRule, confirmationRef } = installmentFixture();
  model.entities
    .find(({ id }) => id === confirmationRef)!
    .attributes!.push({
      name: 'bank_fee',
      label: '银行手续费',
      meaning: '可在回单上登记的手续费',
      valueType: 'int',
      required: false,
    });
  const refs = new References();
  const flow = {
    kind: 'story',
    id: refs.issue('story', 'remainder').id,
  } as const;
  const sourceRef = (id: string) => ({
    kind: 'source' as const,
    id: refs.issue('source', id).id,
  });
  const receipt = sourceRef('remainder/remainder#remainder');
  const handoff = refs.issue('step', 'remainder/remainder#handoff');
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
  const source = await query('sources', receipt);
  if (source.status !== 'ok' || source.data.view !== 'sources')
    throw Error('Missing receipt sources');
  const paid = source.data.items.find(
    ({ fieldLabel }) => fieldLabel === '确认金额',
  );
  expect(paid).toMatchObject({ ref: receipt, value: 160 });
  if (!paid) throw Error('Missing paid field');
  const change = {
    kind: 'input',
    ref: receipt,
    field: paid.field,
    value: 150,
  } as const;
  const changed = ModelingRehearseResponseSchema.parse(
    rehearse(model, { ...request, changes: [change] }, refs),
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
  for (const invalid of [
    { ...change, field: 'expect.paid_minor_units' },
    { ...change, field: `values.${change.field}` },
    { ...change, field: `${change.field}.minorUnits` },
    { ...change, field: 'values.bank_fee' },
    { ...change, value: 150.5 },
    {
      ...change,
      ref: sourceRef('remainder/remainder#handoff'),
      field: 'values.recognized_minor_units',
    },
    { ...change, ref: sourceRef('payment/payment#confirm') },
  ])
    expect(
      rehearse(model, { ...request, changes: [invalid] }, refs),
      JSON.stringify(invalid),
    ).toMatchObject({ status: 'denied' });
  expect(
    rehearse(
      model,
      {
        ...request,
        changes: [change, { ...change, field: 'paid_minor_units', value: 140 }],
      },
      refs,
    ),
  ).toMatchObject({ status: 'denied', reason: '同一字段不能重复更改。' });
  expect(
    rehearse(
      model,
      {
        ...request,
        changes: [{ ...change, field: 'bank_fee', value: 5 }],
      },
      refs,
    ),
  ).toMatchObject({
    status: 'ok',
    passed: true,
    data: {
      diff: expect.arrayContaining([
        expect.objectContaining({ field: 'input.bank_fee', after: 5 }),
      ]),
    },
  });
  expect(model).toEqual(original);
  const remainder = model.stories.find(({ id }) => id === 'remainder')!;
  evidenceScene(remainder).steps.at(-1)!.basedOn.push('partial');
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
    evidenceScene(
      original.stories.find(({ id }) => id === 'remainder')!,
    ).steps.at(-1)!.basedOn,
  ).toEqual(['remainder']);
});
