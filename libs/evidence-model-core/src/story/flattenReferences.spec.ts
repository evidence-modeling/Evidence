import {
  StoryCatalogSchema,
  type OperationStep,
  type Story,
  type StoryContent,
} from '@evidence/schema';
import { describe, expect, it } from 'vitest';
import { flattenReferences } from '../testing/flattenReferences.js';

const actorRef = '00000000-0000-4000-8000-000000000001';
const pay: OperationStep = {
  kind: 'operation',
  id: 'pay',
  operation: { action: 'create' },
  actorRef,
  objectRef: 'receipt',
  activity: 'Pay',
  asOf: '2026-04-01T10:00:00Z',
  values: { amount: 20, currency: 'CNY' },
};

function story(
  id: string,
  steps: StoryContent[],
  inputs: Story['inputs'] = {},
): Story {
  return {
    type: 'story',
    id,
    title: id,
    inputs,
    scenes: [{ id: 'opening', title: 'Opening', steps }],
  };
}

function call(
  id: string,
  storyRef: string,
  bindings: Record<string, string> = {},
): Extract<StoryContent, { kind: 'reference' }> {
  return { kind: 'reference', id, storyRef, bindings };
}

const payment: Story = { ...story('payment', [pay]), contextRef: 'billing' };
const record: Story = {
  ...story(
    'record',
    [{ ...pay, id: 'store', objectRef: 'entry', basedOn: ['input.proof'] }],
    { proof: 'receipt' },
  ),
  contextRef: 'ledger',
};

describe('flattenReferences', () => {
  it('threads caller inputs and earlier results through nested scopes and across scene boundaries', () => {
    const transfer = story(
      'transfer',
      [
        { kind: 'narrative', id: 'intro', text: 'Collect a deposit' },
        call('book', 'record', { proof: 'input.deposit' }),
        call('balance', 'payment'),
        call('close', 'record', { proof: 'balance#pay' }),
      ],
      { deposit: 'receipt' },
    );
    const bundle = story(
      'bundle',
      [call('settle', 'transfer', { deposit: 'input.initial' })],
      { initial: 'receipt' },
    );
    const root = story(
      'root',
      [
        call('deposit', 'payment'),
        call('first', 'bundle', { initial: 'deposit#pay' }),
      ],
      { other: 'receipt' },
    );
    root.composition = { rootStoryRef: 'payment', status: 'NEEDS_REBIND' };
    root.scenes.push({
      id: 'end',
      title: 'End',
      steps: [
        call('second', 'bundle', { initial: 'input.other' }),
        call('archive', 'record', { proof: 'first#pay' }),
      ],
    });
    const [flat, unchanged] = StoryCatalogSchema.parse(
      flattenReferences([root, transfer, bundle, payment, record]),
    );
    expect(unchanged).toEqual(transfer);
    expect(flat).toEqual({
      ...root,
      scenes: [
        {
          id: 'opening',
          title: 'Opening',
          steps: [
            call('deposit', 'payment'),
            {
              kind: 'narrative',
              id: 'first.settle.intro',
              text: 'Collect a deposit',
            },
            call('first.settle.book', 'record', { proof: 'deposit#pay' }),
            call('first.settle.balance', 'payment'),
            call('first.settle.close', 'record', {
              proof: 'first.settle.balance#pay',
            }),
          ],
        },
        {
          id: 'end',
          title: 'End',
          steps: [
            {
              kind: 'narrative',
              id: 'second.settle.intro',
              text: 'Collect a deposit',
            },
            call('second.settle.book', 'record', { proof: 'input.other' }),
            call('second.settle.balance', 'payment'),
            call('second.settle.close', 'record', {
              proof: 'second.settle.balance#pay',
            }),
            call('archive', 'record', { proof: 'first.settle.balance#pay' }),
          ],
        },
      ],
    });
  });

  it('keeps nested prose and operation corrections local to the selected call', () => {
    const intro = story('intro', [
      { kind: 'narrative', id: 'note', text: '原说明' },
    ]);
    const order = story('order', [
      call('terms', 'intro'),
      call('deposit', 'payment'),
    ]);
    const root = story('root', [
      call('first', 'order'),
      {
        ...call('second', 'order'),
        overrides: {
          narratives: { 'terms.note': '新说明' },
          steps: { 'deposit.pay': { text: '预付定金' } },
        },
      },
    ]);
    const [flat, , , , local] = flattenReferences([
      root,
      intro,
      order,
      payment,
    ]);
    expect(flat!.scenes[0]!.steps).toMatchObject([
      { text: '原说明' },
      { storyRef: payment.id },
      { text: '新说明' },
      { storyRef: local!.id },
    ]);
    expect(local!.scenes[0]!.steps[0]).toMatchObject({ narration: '预付定金' });
    expect(pay).not.toHaveProperty('narration');
    const wrong = story('wrong', [
      {
        ...call('terms', 'intro'),
        overrides: { narratives: { missing: '更正' } },
      },
    ]);
    expect(() => flattenReferences([wrong, intro])).toThrow(/terms.missing/);
  });
  it('requires a qualified return when two calls expose the same operation', () => {
    const pair = story('pair', [
      call('first', 'payment'),
      call('second', 'payment'),
    ]);
    const root = story('root', [
      call('batch', 'pair'),
      call('archive', 'record', { proof: 'batch#pay' }),
    ]);
    expect(() => flattenReferences([root, pair, payment, record])).toThrow(
      /ambiguous.*batch#pay/i,
    );
    root.scenes[0]!.steps[1] = call('archive', 'record', {
      proof: 'batch#second.pay',
    });
    root.scenes[0]!.steps.push(
      call('verify', 'record', { proof: 'batch.first#pay' }),
    );
    const [flat] = flattenReferences([root, pair, payment, record]);
    expect(flat!.scenes[0]!.steps.slice(-2)).toEqual([
      call('archive', 'record', { proof: 'batch.second#pay' }),
      call('verify', 'record', { proof: 'batch.first#pay' }),
    ]);
  });

  it('isolates repeated calls, rebases local references and gives explicit clocks precedence over a shift', () => {
    const provider: Story = {
      ...payment,
      cast: [{ roleRef: actorRef, name: 'Original' }],
      scenes: [
        {
          ...payment.scenes[0]!,
          steps: [
            pay,
            {
              ...pay,
              id: 'confirm',
              objectRef: 'confirmation',
              basedOn: ['payment#pay'],
            },
          ],
        },
      ],
    };
    const root = story('root', [
      {
        ...call('deposit_1', 'payment'),
        overrides: {
          label: 'Deposit',
          timeShift: '-PT1H',
          cast: [{ roleRef: actorRef, name: 'First' }],
          steps: {
            pay: { values: { amount: 5 } },
            confirm: { asOf: '2026-04-01T09:30:00Z' },
          },
        },
      },
      {
        ...call('remainder', 'payment'),
        overrides: {
          timeShift: '+P1D',
          steps: { pay: { values: { amount: 15 } } },
        },
      },
      call('normal', 'payment'),
    ]);
    const original = structuredClone([root, provider]);
    const flat = flattenReferences([root, provider]);
    const [result, , first, second] = StoryCatalogSchema.parse(flat);
    expect([root, provider]).toEqual(original);
    expect(first!.id).not.toBe(second!.id);
    expect(result!.scenes[0]!.steps).toEqual([
      call('deposit_1', first!.id),
      call('remainder', second!.id),
      call('normal', 'payment'),
    ]);
    expect(first).toMatchObject({
      title: 'Deposit',
      cast: [{ roleRef: actorRef, name: 'First' }],
      scenes: [
        {
          id: 'opening',
          steps: [
            {
              values: { amount: 5, currency: 'CNY' },
              asOf: '2026-04-01T09:00:00Z',
            },
            { basedOn: [`${first!.id}#pay`], asOf: '2026-04-01T09:30:00Z' },
          ],
        },
      ],
    });
    expect(second!.cast).toBeUndefined();
    expect(second!.scenes[0]!.steps[0]).toMatchObject({
      values: { amount: 15 },
      asOf: '2026-04-02T10:00:00Z',
    });
    expect(flattenReferences(flat)).toEqual(flat);
  });

  it('layers outer overrides over inner samples without changing the nested template', () => {
    const batch = story('batch', [
      { ...call('a', 'payment'), overrides: { timeShift: 'PT30M' } },
      call('b', 'payment'),
    ]);
    const root = story('root', [
      {
        ...call('run', 'batch'),
        overrides: {
          timeShift: 'PT1H',
          steps: { 'b.pay': { values: { amount: 9 } } },
        },
      },
    ]);
    const [flat, nested, , a, b, template] = flattenReferences([
      root,
      batch,
      payment,
    ]);
    expect(flat!.scenes[0]!.steps).toEqual([
      call('run.a', a!.id),
      call('run.b', b!.id),
    ]);
    expect(nested!.scenes[0]!.steps).toEqual([
      call('a', template!.id),
      call('b', 'payment'),
    ]);
    expect(a!.scenes[0]!.steps[0]).toMatchObject({
      asOf: '2026-04-01T11:30:00Z',
      values: { amount: 20 },
    });
    expect(b!.scenes[0]!.steps[0]).toMatchObject({
      asOf: '2026-04-01T11:00:00Z',
      values: { amount: 9 },
    });
    expect(template!.scenes[0]!.steps[0]).toMatchObject({
      asOf: '2026-04-01T10:30:00Z',
    });
  });

  it('reports the cycle path, dangling references, and collisions with generated aliases', () => {
    const a = story('a', [call('one', 'b')]);
    expect(() => flattenReferences([a])).toThrow(/Unknown story 'b'/);
    expect(() =>
      flattenReferences([a, story('b', [call('two', 'a')])]),
    ).toThrow(/cycle.*a -> b -> a/);
    a.scenes[0]!.steps.push(call('one.two', 'payment'));
    expect(() =>
      flattenReferences([a, story('b', [call('two', 'payment')]), payment]),
    ).toThrow(/Duplicate.*one.two/);
  });

  it.each([
    ['missing', 'first#missing'],
    ['forward', 'later#pay'],
    ['undeclared', 'input.unbound'],
    ['failed', 'first#failed'],
    ['collection', 'first#list'],
    ['delete', 'first#remove'],
  ])('rejects a %s output binding', (_, proof) => {
    const common = {
      kind: 'operation',
      actorRef,
      objectRef: 'receipt',
      activity: 'Check',
    } as const;
    const source = story('source', [
      pay,
      { ...pay, id: 'failed', expect: { '$.status': 409 } },
      {
        ...common,
        id: 'list',
        operation: { action: 'read', cardinality: 'many' },
        scope: 'public',
      },
      {
        ...common,
        id: 'remove',
        operation: { action: 'delete' },
        targetRef: 'pay',
      },
    ]);
    const root = story('root', [
      call('first', 'source'),
      call('save', 'record', { proof }),
      call('later', 'source'),
    ]);
    expect(() => flattenReferences([root, source, record])).toThrow(
      /earlier single-instance output/,
    );
  });

  it('rejects values on a read even if it is the only operation with that id', () => {
    const lookup = story('lookup', [
      {
        kind: 'operation',
        id: 'inspect',
        activity: 'Check',
        actorRef,
        objectRef: 'receipt',
        operation: { action: 'read', cardinality: 'many' },
        scope: 'public',
      },
    ]);
    const root = story('root', [
      {
        ...call('run', 'lookup'),
        overrides: { steps: { inspect: { values: { amount: 9 } } } },
      },
    ]);
    expect(() => flattenReferences([root, lookup])).toThrow(
      expect.objectContaining({
        ownerId: 'root',
        path: ['stories', 0, 'scenes', 0, 'steps', 0, 'overrides'],
        message: expect.stringMatching(/Cannot override values.*run#inspect/),
      }),
    );
  });
  it('points nested binding failures at the declaring scene, not the expanding root', () => {
    const nested = story('nested', [call('first', 'payment')]);
    nested.scenes.push({
      id: 'closing',
      title: 'Closing',
      steps: [call('last', 'payment'), call('archive', 'record')],
    });
    const root = story('root', [call('visit', 'nested')]);
    expect(() => flattenReferences([root, payment, nested, record])).toThrow(
      expect.objectContaining({
        ownerId: 'nested',
        path: ['stories', 2, 'scenes', 1, 'steps', 1, 'bindings', 'proof'],
        message: 'archive: Missing binding: proof',
      }),
    );
  });

  it('rejects missing inputs, type mismatches and invalid overrides before they disappear in expansion', () => {
    const root = story('root', [call('archive', 'record')], { other: 'other' });
    expect(() => flattenReferences([root, record])).toThrow(
      /Missing binding: proof/,
    );
    root.scenes[0]!.steps[0] = call('archive', 'record', {
      proof: 'input.other',
    });
    expect(() => flattenReferences([root, record])).toThrow(
      /has type other; expected receipt/,
    );
    root.scenes[0]!.steps[0] = {
      ...call('send', 'payment'),
      overrides: { steps: { absent: { values: { amount: 5 } } } },
    };
    expect(() => flattenReferences([root, payment])).toThrow(
      /Unknown story instance step 'send#absent'/,
    );
  });
});
