import { expect, it } from 'vitest';
import type { Story } from '@evidence/schema';
import { catalogIds, createCatalogModel } from '../testing/aggregateFixture.js';
import {
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
} from '../testing/modelFixture.js';
import { digestOf } from '../validation/modelDigest.js';
import { storyBusinessEvidenceErrors } from '../validation/storyBusinessEvidence.js';
import {
  storyExecutionPlan,
  storyExecutionPlans,
  storyTarget,
} from './executionPlan.js';
import {
  applyStoryCatalog,
  authoredStories,
  migrateStorySet,
} from './storyCatalog.js';
import { storySources } from './storySources.js';

it('rejects a missing, forward or collection-valued binding instead of guessing the nearest matching type', () => {
  const model = createCatalogModel();
  const set = storySources(model);
  const source = set.domainStories[0]!;
  const { publisher, admin } = catalogIds;
  source.steps.push({
    id: 'list',
    actorRef: admin,
    operation: 'list',
    entityRef: publisher,
    activity: 'list',
    scope: 'public',
  });
  set.domainStories.push({
    ...source,
    id: 'inspect',
    inputs: { item: publisher },
    steps: [
      {
        id: 'read',
        operation: 'read',
        activity: 'read',
        entityRef: publisher,
        scope: 'authorized',
        actorRef: admin,
        targetRef: 'input.item',
      },
    ],
  });
  const base = {
    kind: 'domain' as const,
    id: 'start',
    sectionId: 'main',
    title: 'main',
    storyRef: 'publish',
    bindings: {},
  };
  const bindings: Record<string, string> = {};
  set.businessStories.push({
    type: 'business_story',
    id: 'pair',
    title: 'pair',
    provenance: 'simulation',
    inputs: {},
    scenes: [
      base,
      { ...base, id: 'view', storyRef: 'inspect', bindings },
      { ...base, id: 'end' },
    ],
  });
  for (const ref of [undefined, 'end#new', 'start#list']) {
    if (ref) bindings.item = ref;
    model.stories = migrateStorySet(set);
    const plan = storyExecutionPlan(model, 'pair')!;
    expect(plan.diagnostics).toMatchObject([{ code: 'unresolved_binding' }]);
    expect(plan.rows).toEqual([]);
    expect(storyTarget(model, 'pair', 'view#read')).toBeUndefined();
  }
  bindings.item = 'start#new';
  model.stories = migrateStorySet(set);
  expect(storyTarget(model, 'pair', 'view#read')).toMatchObject({
    targetRef: 'start#new',
  });
  expect(storyTarget(model, 'pair', 'start#list')?.output?.cardinality).toBe(
    'many',
  );
});

function call(
  id: string,
  storyRef: string,
  bindings: Record<string, string> = {},
) {
  return { kind: 'reference' as const, id, storyRef, bindings };
}
function root(id: string, steps: Story['scenes'][number]['steps']): Story {
  return {
    type: 'story',
    id,
    title: id,
    provenance: 'simulation',
    inputs: {},
    scenes: [{ id: 'main', title: 'main', steps }],
  };
}

it('keys nested calls by their actual root, keeps the exact write and rejects ambiguous shortcuts', () => {
  const model = createCatalogModel();
  const [publish] = authoredStories(model);
  const wrap = root('wrap', [call('inner', 'publish')]);
  const pair = root('pair', [call('left', 'wrap'), call('right', 'wrap')]);
  applyStoryCatalog(model, [publish!, wrap, pair]);
  const plans = storyExecutionPlans(model);
  const plan = plans.find((p) => p.storyId === 'pair')!;
  expect(plan.snapshot).toEqual({
    modelId: model.manifest.id,
    modelDigest: digestOf(model),
  });
  expect(plan.diagnostics).toEqual([]);
  expect(plan.rows.map((r) => r.ref)).toEqual([
    'left.inner#new',
    'left.inner#add',
    'left.inner#release',
    'right.inner#new',
    'right.inner#add',
    'right.inner#release',
  ]);
  expect(plan.rows[4]).toMatchObject({
    rootId: 'pair',
    storyId: 'publish',
    sceneId: 'right.inner',
    stepId: 'add',
    path: ['right', 'inner'],
    instanceId: 'pair/right.inner#add',
    parentRef: 'right.inner#new',
    dependencies: ['right.inner#new'],
    output: {
      ref: 'right.inner#add',
      type: catalogIds.chapter,
      cardinality: 'one',
    },
  });
  expect(storyTarget(model, 'pair', 'release')).toBeUndefined();
  expect(storyTarget(model, 'pair', 'publish#release')).toBeUndefined();
  expect(storyTarget(model, 'pair', 'right.inner#release')).toMatchObject({
    targetRef: 'right.inner#new',
  });
  expect(storyTarget(model, 'pair', 'wrap/inner#release')).toBeUndefined();
  model.manifest.id = 'changed';
  expect(storyExecutionPlan(model, 'pair')!.snapshot.modelDigest).not.toBe(
    plan.snapshot.modelDigest,
  );
});

it('keeps actual resource and evidence input paths across two nested calls, with no synthetic template root', () => {
  const model = createRehearsablePaymentModel();
  const catalog = createCatalogModel();
  model.entities.push(...catalog.entities);
  model.relationships.push(...catalog.relationships);
  const [payment] = authoredStories(model);
  const [publish] = authoredStories(catalog);
  const [sign, request] = payment!.scenes[0]!.steps;
  if (sign?.kind !== 'operation' || request?.kind !== 'operation')
    throw Error('expected sign and request');
  const deliver = root('deliver', [
    call('account', 'publish'),
    { ...sign, uses: { publisher: 'account#new' } },
    request,
  ]);
  const pair = root('pair', [
    call('first', 'deliver'),
    call('second', 'deliver'),
  ]);
  applyStoryCatalog(model, [publish!, deliver, pair]);
  const plan = storyExecutionPlan(model, 'pair')!;
  expect(plan.diagnostics).toEqual([]);
  const signed = storyTarget(model, 'pair', 'second.sign#sign')!;
  expect(signed).toMatchObject({
    uses: { publisher: 'second.account#new' },
    dependencies: ['second.account#new'],
  });
  expect(storyTarget(model, 'pair', 'second.request#request')).toMatchObject({
    basedOn: ['second.sign#sign'],
    dependencies: ['second.sign#sign'],
  });
  expect(signed.storyId).toBe('deliver');
  expect(storyTarget(model, 'deliver', 'sign')).toMatchObject({
    ref: 'sign#sign',
  });
  expect(storyTarget(model, 'pair', 'sign')).toBeUndefined();
});

it('selects graph visits inside their root, including shared and delegated facts', () => {
  const { model } = createFinanceReplayFixture('shared');
  const plan = storyExecutionPlan(model, 'accounting')!;
  expect(plan.diagnostics).toEqual([]);
  const returned = plan.rows.find((r) => r.stepId === 'return')!;
  expect(returned.path).toEqual(['caller', '@accounting-call', 'finance']);
  expect(returned.dependencies).toEqual([
    'caller/@accounting-call/finance#handoff',
  ]);
  expect(storyTarget(model, 'accounting', returned.ref)?.storyId).toBe(
    'finance',
  );
  expect(storyTarget(model, 'accounting', 'forward')).toBeUndefined();
});

it('reports broken bindings and duplicate execution references without selecting the first occurrence', () => {
  const model = createCatalogModel();
  const scene = call('one', 'publish');
  model.stories.push(root('pair', [scene, { ...scene }]));
  expect(storyExecutionPlan(model, 'pair')?.diagnostics).toMatchObject([
    { code: 'ambiguous_step' },
  ]);
  expect(storyTarget(model, 'pair', 'one#new')).toBeUndefined();
  scene.storyRef = 'absent';
  expect(storyExecutionPlan(model, 'pair')?.diagnostics).toMatchObject([
    { message: expect.stringContaining('absent') },
  ]);
  expect(storyTarget(model, 'pair', 'one#new')).toBeUndefined();
});

it('validates quantitative references against the bound call, not the sibling with matching amounts', () => {
  const model = createRehearsablePaymentModel();
  const [payment] = authoredStories(model);
  const [sign, request] = payment!.scenes[0]!.steps;
  if (sign?.kind !== 'operation' || request?.kind !== 'operation')
    throw Error('expected payment');
  const due = model.entities
    .find((e) => e.id === request.objectRef)!
    .attributes!.find((a) => a.name === 'requested_minor_units')!;
  due.source = {
    kind: 'reference',
    entityRef: sign.objectRef,
    attribute: 'total_minor_units',
  };
  const contract = root('contract', [
    { ...sign, values: { total_minor_units: 200 } },
  ]);
  const submit = {
    ...root('submit', [
      { ...request, basedOn: ['input.contract'], sequence: 1 },
    ]),
    inputs: { contract: sign.objectRef },
  };
  const pair = root('pair', [
    call('first', 'contract'),
    {
      ...call('second', 'contract'),
      overrides: { steps: { sign: { values: { total_minor_units: 300 } } } },
    },
    call('charge', 'submit', { contract: 'second#sign' }),
  ]);
  applyStoryCatalog(model, [contract, submit, pair]);
  expect(storyBusinessEvidenceErrors(model)).toEqual([
    expect.stringContaining('pair/charge#request'),
  ]);
});

it('retains nested narrative locations, stops before invalid later calls and invalidates the shared revision', () => {
  const model = createCatalogModel();
  const intro = root('intro', [
    { kind: 'narrative', id: 'text', text: 'Before' },
  ]);
  const order = root('order', [
    { ...call('start', 'intro'), overrides: { narratives: { text: 'After' } } },
    call('write', 'publish'),
    call('later', 'absent'),
  ]);
  model.stories.push(intro, order);
  const plan = storyExecutionPlan(model, 'order')!;
  expect(plan.diagnostics).toMatchObject([
    { storyId: 'order', message: expect.stringContaining('absent') },
  ]);
  expect(plan.program('write#new').rows.map((row) => row.ref)).toEqual([
    'write#new',
  ]);
  expect(storyExecutionPlan(model, 'intro')!.narrativeOnly).toBe(true);
  order.scenes[0]!.steps.pop();
  const revised = storyExecutionPlan(model, 'order')!;
  expect(revised.snapshot.modelDigest).not.toBe(plan.snapshot.modelDigest);
  expect(revised.timeline[0]).toMatchObject({
    storyId: 'intro',
    stepId: 'text',
    id: 'start.text',
    path: ['start', 'text'],
    text: 'After',
  });
  expect(revised.rows.map((row) => row.ref)).toEqual([
    'write#new',
    'write#add',
    'write#release',
  ]);
  expect(storyExecutionPlan(model, 'intro')!.timeline[0]!.text).toBe('Before');
  order.scenes[0]!.steps.push(call('again', 'order'));
  expect(storyExecutionPlan(model, 'order')!.diagnostics).toMatchObject([
    { code: 'reference_cycle', path: ['again'] },
  ]);
  order.composition = { rootStoryRef: 'publish', status: 'NEEDS_REBIND' };
  expect(storyExecutionPlan(model, 'order')!.diagnostics).toMatchObject([
    { code: 'unavailable_journey' },
  ]);
});

it('requires the receipt bound in this nested call and rejects an ambiguous return from a wrapper', () => {
  const model = createRehearsablePaymentModel();
  const [sign, request] = model.stories[0]!.scenes[0]!.steps;
  if (sign?.kind !== 'operation' || request?.kind !== 'operation')
    throw Error('expected payment');
  const contract = root('contract', [sign]);
  const charge = {
    ...root('charge', [{ ...request, basedOn: ['input.order'] }]),
    inputs: { order: sign.objectRef },
  };
  const wrap = root('wrap', [
    call('own', 'contract'),
    call('pay', 'charge', { order: 'own#sign' }),
  ]);
  const pair = root('pair', [call('deposit', 'wrap'), call('balance', 'wrap')]);
  model.stories = [contract, charge, wrap, pair];
  expect(storyTarget(model, 'pair', 'balance.pay#request')).toMatchObject({
    storyId: 'charge',
    bindings: { order: 'balance.own#sign' },
    basedOn: ['balance.own#sign'],
  });
  expect(storyTarget(model, 'pair', 'request')).toBeUndefined();
  const consume = call('after', 'charge', { order: 'both#sign' });
  const test = root('test', [call('both', 'pair'), consume]);
  model.stories.push(test);
  expect(storyExecutionPlan(model, 'test')!.diagnostics).toMatchObject([
    { message: expect.stringContaining('Ambiguous'), storyId: 'test' },
  ]);
  consume.bindings.order = 'both#balance.own.sign';
  expect(storyTarget(model, 'test', 'after#request')?.basedOn).toEqual([
    'both.balance.own#sign',
  ]);
  const op = charge.scenes[0]!.steps[0]!;
  if (op.kind !== 'operation' || !('basedOn' in op))
    throw Error('missing request');
  op.basedOn = ['deposit.own#sign'];
  expect(storyExecutionPlan(model, 'pair')!.diagnostics).toMatchObject([
    { code: 'unresolved_binding', path: ['deposit', 'pay'] },
  ]);
});
