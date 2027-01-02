import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  appendedSources,
  checkDelivery,
  snapshot,
} from '../runtime/sources.mjs';
import { withRecordingTemp } from '../runtime/workspace.mjs';
import { xiqiao } from '../live/xiqiao.mjs';

async function save(root, file, value) {
  const target = path.join(root, '.evidence/model', file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(value));
}

function story(id, steps, inputs = {}) {
  return {
    id,
    type: 'story',
    title: id,
    inputs,
    scenes: [{ id: 'main', title: id, steps }],
  };
}

function call(id, storyRef, bindings = {}) {
  return { kind: 'reference', id, storyRef, bindings };
}

function create(id, objectRef, actorRef, options = {}) {
  return {
    kind: 'operation',
    id,
    objectRef,
    actorRef,
    activity: id,
    operation: { action: 'create' },
    ...options,
  };
}

function read(id, objectRef, targetRef) {
  return {
    kind: 'operation',
    id,
    objectRef,
    actorRef: 'reader',
    activity: id,
    operation: { action: 'read', cardinality: targetRef ? 'one' : 'many' },
    scope: 'public',
    ...(targetRef && { targetRef }),
  };
}

const decision = { id: 'decision', kind: 'narrative', text: '小林决定购买。' };

test('count only authored operations, never repeated calls, overrides, or published reports', () =>
  withRecordingTemp(async (root) => {
    const purchase = story('purchase', [
      read('list', 'column'),
      decision,
      call('first', 'payment'),
      {
        ...call('second', 'payment'),
        overrides: { steps: { paid: { values: { amount_minor: 3900 } } } },
      },
    ]);
    const payment = story('payment', [
      create('paid', 'receipt', 'seller'),
      read('proof', 'receipt', 'paid'),
    ]);
    await save(root, 'model.json', { type: 'fm_model' });
    await save(root, 'stories/story--purchase.json', purchase);
    await save(root, 'stories/story--payment.json', payment);
    const original = await snapshot(root);
    assert.deepEqual(original.counts, { stories: 2, operations: 3 });
    assert.deepEqual(original.sources.get('purchase'), purchase);
    await save(root, '../stories/stories.json', {
      stories: [purchase, payment],
    });
    assert.equal((await snapshot(root)).digest, original.digest);
    await save(root, 'domain-stories/domain-story--payment.json', payment);
    await assert.rejects(snapshot(root), /domain-stories/);
  }));

test('reject a wrong manifest type, a runtime index, misplaced or duplicate stories', () =>
  withRecordingTemp(async (root) => {
    const purchase = story('purchase', [decision]);
    await save(root, 'model.json', { type: 'entity' });
    await assert.rejects(snapshot(root), /model.json/);
    await save(root, 'model.json', { type: 'fm_model' });
    await save(root, 'stories/story--purchase.json', {
      type: 'story',
      id: 'purchase',
      steps: [],
    });
    await assert.rejects(snapshot(root), /stories\/story--purchase/);
    await save(root, 'stories/story--purchase.json', purchase);
    await save(root, 'entities/other.json', purchase);
    await assert.rejects(snapshot(root), /entities\/other/);
    await save(root, 'entities/other.json', { type: 'entity' });
    await save(root, 'stories/duplicate.json', purchase);
    await assert.rejects(snapshot(root), /stories\//);
  }));

test('a later turn can append to a scene but cannot overwrite a decision, receipt, or call override', () => {
  const before = new Map([
    [
      'purchase',
      story('purchase', [
        decision,
        {
          ...call('pay', 'order'),
          overrides: { steps: { paid: { values: { amount_minor: 3900 } } } },
        },
      ]),
    ],
    ['order', story('order', [create('paid', 'receipt', 'seller')])],
  ]);
  const after = structuredClone(before);
  const purchase = after.get('purchase');
  purchase.scenes[0].steps.push(call('grant', 'grant'));
  purchase.scenes.push({
    id: 'read',
    title: '阅读',
    steps: [read('list', 'article')],
  });
  after.set('grant', story('grant', [create('open', 'right', 'platform')]));
  assert.deepEqual(appendedSources(before, after), {
    stories: 2,
    operations: 2,
  });
  for (const mutate of [
    (m) => m.delete('purchase'),
    (m) => (m.get('purchase').scenes[0].steps[0].text = '已付款'),
    (m) =>
      (m.get(
        'purchase',
      ).scenes[0].steps[1].overrides.steps.paid.values.amount_minor = 3800),
    (m) => (m.get('order').scenes[0].steps[0].actorRef = 'buyer'),
  ]) {
    const bad = structuredClone(after);
    mutate(bad);
    assert.throws(() => appendedSources(before, bad));
  }
});

test('an authored operation must match the saved instance, actor and published method', () => {
  const step = create('sign', 'order', 'buyer');
  const operations = [{ ref: 'buy#sign', step }];
  const contract = {
    paths: { '/orders': { post: { operationId: 'createOrder' } } },
  };
  const creation = {
    occurrenceId: 'buy#sign',
    actingRoleRef: 'buyer',
    status: 201,
    provenance: {},
    route: {
      method: 'POST',
      entityRef: 'order',
      path: '/orders',
      operationId: 'createOrder',
    },
  };
  const check = (item) =>
    checkDelivery(
      {
        data: {
          flows: [
            {
              origin: 'authored',
              id: 'buy',
              steps: [{ provenance: { purpose: 'discovery' } }, item],
            },
          ],
        },
      },
      contract,
      'buy',
      operations,
    );
  assert.equal(check(creation), 1);
  for (const wrong of [
    { status: 403 },
    { actingRoleRef: 'seller' },
    { occurrenceId: 'other#sign' },
    { route: { ...creation.route, method: 'GET' } },
    { route: { ...creation.route, entityRef: 'another' } },
    { route: { ...creation.route, operationId: 'another' } },
  ])
    assert.throws(() => check({ ...creation, ...wrong }));
  for (const [mode, method] of [
    ['full', 'PUT'],
    ['partial', 'PATCH'],
  ]) {
    step.operation = { action: 'update', mode };
    step.targetRef = 'signed';
    contract.paths['/orders'][method.toLowerCase()] = { operationId: mode };
    const update = {
      ...creation,
      route: { ...creation.route, method, operationId: mode },
    };
    assert.equal(check(update), 1);
    assert.throws(() => check(creation));
  }
});

function classroom() {
  const files = new Map();
  const sources = new Map();
  function register(id, category, kind, contextRef) {
    files.set(id, {
      value: { type: 'entity', id, category, kind, contextRef },
    });
  }
  register('column', 'participant', 'thing', 'content');
  register('article', 'participant', 'thing', 'content');
  register('access', 'participant', 'thing', 'rights');
  function evidence(id, kind, actorRef, basedOn, uses) {
    register(id, 'evidence', kind, 'sale');
    const values = ['bill', 'pay', 'paid'].includes(id)
      ? { amount: { currency: 'CNY', minorUnits: 3900 } }
      : {};
    return create(id, id, actorRef, { basedOn, uses, values });
  }
  const purchase = story(
    'subscription',
    [
      read('list', 'column'),
      read('detail', 'column', 'input.column'),
      read('sample', 'article', 'input.sample'),
      decision,
    ],
    { column: 'column', sample: 'article', paid: 'article' },
  );
  purchase.title = '从试读到阅读正文';
  purchase.provenance = 'simulation';
  purchase.scenes.push({
    id: 'subscribe',
    title: '订阅',
    steps: [
      call('purchase', 'order', { column: 'detail' }),
      create('grant', 'access', 'platform', {
        uses: { proof: 'purchase#paid', request: 'purchase#open' },
      }),
      evidence(
        'done',
        'fulfillment_confirmation',
        'seller',
        ['purchase#open'],
        {
          grant: 'grant',
        },
      ),
      call('read', 'read', { article: 'input.paid', right: 'grant' }),
    ],
  });
  sources.set(purchase.id, purchase);
  sources.set(
    'order',
    story(
      'order',
      [
        evidence('sign', 'contract', 'buyer', [], { item: 'input.column' }),
        evidence('bill', 'fulfillment_request', 'seller', ['sign']),
        evidence('pay', 'fulfillment_confirmation', 'buyer', ['bill']),
        evidence('paid', 'fulfillment_confirmation', 'seller', ['pay']),
        evidence('open', 'fulfillment_request', 'buyer', ['paid', 'sign']),
      ],
      { column: 'column' },
    ),
  );
  sources.set(
    'read',
    story(
      'read',
      [
        {
          ...read('full', 'article', 'input.article'),
          scope: 'authorized',
          entitlementRef: 'input.right',
        },
      ],
      { article: 'article', right: 'access' },
    ),
  );
  return {
    files,
    sources,
    browse: purchase.scenes[0].steps,
    subscription: purchase.scenes[1].steps,
    order: sources.get('order').scenes[0].steps,
  };
}

test('Xiqiao binds payment, grant, confirmation and full reading to their actual scene instances', () => {
  const { operations } = xiqiao(classroom());
  assert.equal(operations.at(-1).ref, 'subscription/read#full');
  assert.equal(
    operations.find((op) => op.step.id === 'paid').ref,
    'subscription/purchase#paid',
  );
  const direct = classroom();
  direct.order.splice(2, 1);
  direct.order[2].basedOn = ['bill'];
  assert.throws(() => xiqiao(direct));
  const timed = classroom();
  timed.files.get('bill').value.attributes = [{ timeRole: 'deadline' }];
  assert.equal(xiqiao(timed).operations.at(-1).ref, 'subscription/read#full');
  for (const corrupt of [
    ({ files }) =>
      files.set('fake', { value: { type: 'entity', kind: 'rfp' } }),
    ({ files }) =>
      files.set('fake', {
        value: {
          type: 'entity',
          category: 'participant',
          attributes: [{ timeRole: 'deadline' }],
        },
      }),
    ({ browse }) => browse.splice(2, 1),
    ({ files }) =>
      files.set('expiry', {
        value: { type: 'rule', trigger: { event: 'on_deadline' } },
      }),
    ({ order }) => (order[4].basedOn = ['pay']),
    ({ order }) => (order[2].values.amount.minorUnits = 390),
    ({ subscription }) => (subscription[1].actorRef = 'reader'),
    ({ subscription }) => (subscription[3].bindings.article = 'input.sample'),
    ({ order }) => (order[3].actorRef = 'buyer'),
    ({ subscription }) => (subscription[1].uses.proof = 'purchase#open'),
    ({ subscription }) => (subscription[3].bindings.right = 'done'),
    ({ sources }) => (sources.get('read').scenes[0].steps[0].scope = 'public'),
    ({ files }) => (files.get('paid').value.category = 'participant'),
  ]) {
    const disk = classroom();
    corrupt(disk);
    assert.throws(() => xiqiao(disk));
  }
});

test('validate the effective payment on this call, not the shared sample', () => {
  const disk = classroom();
  const payment = disk.order[2];
  const amount = { currency: 'CNY', minorUnits: 3800 };
  disk.subscription[0].overrides = { steps: { pay: { values: { amount } } } };
  assert.throws(() => xiqiao(disk), /39 CNY/);
  payment.values.amount.minorUnits = 3800;
  amount.minorUnits = 3900;
  const { operations } = xiqiao(disk);
  assert.equal(
    operations.find((op) => op.key === 'purchase#pay').step.values.amount
      .minorUnits,
    3900,
  );
  assert.equal(payment.values.amount.minorUnits, 3800);
});
