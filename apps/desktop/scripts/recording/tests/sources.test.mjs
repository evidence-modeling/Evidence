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

async function save(root, tree, value) {
  const dir = path.join(root, '.evidence/model', tree);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${value.id}.json`), JSON.stringify(value));
}

test('count each saved system operation once, never exported prose or repeated scenes', () =>
  withRecordingTemp(async (root) => {
    await save(root, 'business-stories', {
      id: 'order',
      type: 'business_story',
      scenes: [
        { kind: 'domain', storyRef: 'look' },
        { kind: 'domain', storyRef: 'look' },
      ],
    });
    await save(root, 'domain-stories', {
      id: 'look',
      type: 'domain_story',
      steps: [{ operation: 'list' }],
    });
    const payment = {
      id: 'buy',
      type: 'fulfillment_story',
      steps: [{ operation: 'issue' }, { operation: 'read' }],
    };
    await save(root, 'fulfillment-stories', payment);
    const original = await snapshot(root);
    assert.deepEqual(original.counts, {
      businessStories: 1,
      domainStories: 1,
      fulfillmentStories: 1,
      operations: 3,
    });
    await save(root, '../stories', { id: 'stories', type: 'story' });
    assert.equal((await snapshot(root)).digest, original.digest);
    await save(root, 'domain-stories', payment);
    await assert.rejects(snapshot(root), /domain-stories/);
  }));

test('never accept a runtime index in place of a saved story source', () =>
  withRecordingTemp(async (root) => {
    await save(root, 'stories', { type: 'story', id: 'purchase' });
    await assert.rejects(snapshot(root), /stories\/purchase/);
  }));

test('a later turn counts additions once and cannot overwrite an earlier decision or receipt', () => {
  const before = new Map([
    [
      'purchase',
      {
        type: 'business_story',
        scenes: [{ kind: 'narrative', text: '已决定购买' }],
      },
    ],
    [
      'order',
      {
        type: 'fulfillment_story',
        steps: [{ id: 'paid', operation: 'issue', actorRef: 'seller' }],
      },
    ],
  ]);
  const after = structuredClone(before);
  after.get('purchase').scenes.push({ kind: 'domain', storyRef: 'grant' });
  after.set('grant', {
    type: 'domain_story',
    steps: [{ operation: 'create' }],
  });
  assert.deepEqual(appendedSources(before, after), {
    businessStories: 1,
    fulfillmentStories: 0,
    domainStories: 1,
    operations: 1,
  });
  for (const mutate of [
    (m) => m.delete('purchase'),
    (m) => (m.get('purchase').scenes[0].text = '已付款'),
    (m) => (m.get('order').steps[0].actorRef = 'buyer'),
  ]) {
    const bad = structuredClone(after);
    mutate(bad);
    assert.throws(() => appendedSources(before, bad));
  }
});

test('an authored operation must match the saved instance, actor and published method', () => {
  const step = { operation: 'issue', evidenceRef: 'order', actorRef: 'buyer' };
  const operations = [{ ref: 'buy#sign', step }];
  const contract = {
    paths: { '/orders': { post: { operationId: 'issueOrder' } } },
  };
  const issue = {
    occurrenceId: 'buy#sign',
    actingRoleRef: 'buyer',
    status: 201,
    provenance: {},
    route: {
      method: 'POST',
      entityRef: 'order',
      path: '/orders',
      operationId: 'issueOrder',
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
  assert.equal(check(issue), 1);
  for (const wrong of [
    { status: 403 },
    { actingRoleRef: 'seller' },
    { occurrenceId: 'other#sign' },
    { route: { ...issue.route, method: 'GET' } },
    { route: { ...issue.route, operationId: 'another' } },
  ])
    assert.throws(() => check({ ...issue, ...wrong }));
});

function classroom() {
  const files = new Map();
  const sources = new Map();
  const story = {
    id: 'subscription',
    title: '从试读到阅读正文',
    type: 'business_story',
    provenance: 'simulation',
    scenes: [],
  };
  sources.set(story.id, story);
  function scene(kind, id, bindings, steps) {
    story.scenes.push({ id, kind, bindings, storyRef: id });
    sources.set(id, { id, type: `${kind}_story`, steps });
  }
  function issue(id, kind, actorRef, basedOn, uses) {
    files.set(id, { value: { id, type: 'entity', kind } });
    const values = ['bill', 'pay', 'paid'].includes(id)
      ? { amount: { currency: 'CNY', minorUnits: 3900 } }
      : {};
    return {
      id,
      operation: 'issue',
      evidenceRef: id,
      actorRef,
      basedOn,
      uses,
      values,
    };
  }
  scene('domain', 'view', { column: 'input.column', sample: 'input.sample' }, [
    { id: 'list', operation: 'list', scope: 'public', entityRef: 'column' },
    {
      id: 'detail',
      operation: 'read',
      scope: 'public',
      entityRef: 'column',
      targetRef: 'input.column',
    },
    {
      id: 'sample',
      operation: 'read',
      scope: 'public',
      actorRef: 'reader',
      entityRef: 'article',
      targetRef: 'input.sample',
    },
  ]);
  story.scenes.push({ kind: 'narrative', text: '小林决定购买。' });
  scene('fulfillment', 'order', { column: 'view#detail' }, [
    issue('sign', 'contract', 'buyer', [], { item: 'input.column' }),
    issue('bill', 'fulfillment_request', 'seller', ['sign']),
    issue('pay', 'fulfillment_confirmation', 'buyer', ['bill']),
    issue('paid', 'fulfillment_confirmation', 'seller', ['pay']),
    issue('open', 'fulfillment_request', 'buyer', ['paid', 'sign']),
  ]);
  scene('domain', 'grant', { paid: 'order#paid', request: 'order#open' }, [
    {
      id: 'new',
      operation: 'create',
      actorRef: 'platform',
      entityRef: 'access',
      uses: { proof: 'input.paid', request: 'input.request' },
    },
  ]);
  scene(
    'fulfillment',
    'receipt',
    { grant: 'grant#new', request: 'order#open' },
    [
      issue('done', 'fulfillment_confirmation', 'seller', ['input.request'], {
        grant: 'input.grant',
      }),
    ],
  );
  scene('domain', 'read', { article: 'input.paid', right: 'grant#new' }, [
    {
      id: 'full',
      operation: 'read',
      actorRef: 'reader',
      scope: 'authorized',
      entityRef: 'article',
      targetRef: 'input.article',
      entitlementRef: 'input.right',
    },
  ]);
  return { files, sources };
}

test('Xiqiao binds payment, grant, confirmation and full reading to their actual scene instances', () => {
  const { operations } = xiqiao(classroom());
  assert.equal(operations.at(-1).ref, 'subscription/read#full');
  const direct = classroom();
  const order = direct.sources.get('order');
  order.steps.splice(2, 1);
  order.steps[2].basedOn = ['bill'];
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
    ({ sources }) => sources.get('view').steps.pop(),
    ({ files }) =>
      files.set('expiry', {
        value: { type: 'rule', trigger: { event: 'on_deadline' } },
      }),
    ({ sources }) => (sources.get('order').steps[4].basedOn = ['pay']),
    ({ sources }) =>
      (sources.get('order').steps[2].values.amount.minorUnits = 390),
    ({ sources }) => (sources.get('grant').steps[0].actorRef = 'reader'),
    ({ sources }) =>
      (sources.get('subscription').scenes.at(-1).bindings.article =
        'input.sample'),
    ({ sources }) => (sources.get('order').steps[3].actorRef = 'buyer'),
    ({ sources }) =>
      (sources.get('grant').steps[0].uses.proof = 'input.request'),
    ({ sources }) =>
      (sources.get('subscription').scenes.at(-1).bindings.right =
        'receipt#done'),
    ({ sources }) => (sources.get('read').steps[0].scope = 'public'),
  ]) {
    const disk = classroom();
    corrupt(disk);
    assert.throws(() => xiqiao(disk));
  }
});
