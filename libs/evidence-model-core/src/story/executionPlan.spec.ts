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
import { applyStoryCatalog, authoredStories } from './storyCatalog.js';
import { selectStoryPlans } from './selectStoryPlans.js';
import { executeStoryRowsSync } from './executeStoryRows.js';
import { isEvidenceCreation } from './operationSemantics.js';
import { authoredStoryLinkIssues, resourcePrograms } from './operationFacts.js';

it('rejects a missing, forward or collection-valued binding instead of guessing the nearest matching type', () => {
  const model = createCatalogModel();
  const { publisher, admin } = catalogIds;
  const source = model.stories[0]!;
  source.scenes[0]!.steps.push({
    kind: 'operation',
    id: 'list',
    actorRef: admin,
    operation: { action: 'read', cardinality: 'many' },
    objectRef: publisher,
    activity: 'list',
    scope: 'public',
  });
  const bindings: Record<string, string> = {};
  model.stories.push(
    {
      ...root('inspect', [
        {
          kind: 'operation',
          id: 'read',
          operation: { action: 'read', cardinality: 'one' },
          activity: 'read',
          objectRef: publisher,
          scope: 'authorized',
          actorRef: admin,
          targetRef: 'input.item',
        },
      ]),
      inputs: { item: publisher },
    },
    root('pair', [
      call('start', 'publish'),
      call('view', 'inspect', bindings),
      call('end', 'publish'),
    ]),
  );
  for (const ref of [undefined, 'end#new', 'start#list']) {
    if (ref) bindings.item = ref;
    const plan = storyExecutionPlan(model, 'pair')!;
    expect(plan.diagnostics).toMatchObject([{ code: 'unresolved_binding' }]);
    expect(plan.rows).toEqual([]);
    expect(storyTarget(model, 'pair', 'view#read')).toBeUndefined();
  }
  bindings.item = 'start#new';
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

it('scopes changes to callers, without treating nested instances as independent template edits', () => {
  const model = createCatalogModel();
  const wrap = root('wrap', [call('inner', 'publish')]);
  const pair = root('pair', [call('left', 'wrap'), call('right', 'wrap')]);
  const other = root('other', [call('another', 'wrap')]);
  model.stories.push(pair, other, wrap);
  const plans = storyExecutionPlans(model);
  const ids = (options: Parameters<typeof selectStoryPlans>[1]) =>
    selectStoryPlans(plans, options).map((plan) => plan.storyId);
  expect(ids({ rootsOnly: true })).toEqual(['pair', 'other']);
  expect(ids({ affected: new Set(['publish']), rootsOnly: true })).toEqual([
    'pair',
    'other',
  ]);
  expect(ids({ affected: new Set(['pair/right.inner#add']) })).toEqual([
    'pair',
  ]);
  expect(ids({ affected: new Set(['pair/inner#add']) })).toEqual([]);
  expect(ids({ affected: new Set(['wrap/inner#add']) })).toEqual(['wrap']);
  expect(ids({ rootId: 'wrap' })).toEqual(['wrap']);
  expect(ids({ rootId: 'unknown' })).toEqual([]);
  other.prerequisites = [{ storyId: 'publish' }];
  expect(
    selectStoryPlans(model, {
      rootId: 'other',
      includePrerequisites: true,
    }).map((plan) => plan.storyId),
  ).toEqual(['publish', 'other']);
  model.stories.push(
    root('cycle', [call('one', 'again')]),
    root('again', [call('two', 'cycle')]),
  );
  expect(
    selectStoryPlans(model, { rootsOnly: true })
      .filter((plan) =>
        plan.diagnostics.some((issue) => issue.code === 'reference_cycle'),
      )
      .map((plan) => plan.storyId),
  ).toEqual(['cycle', 'again']);
});

it('tracks live outputs across calls and invalidates derived resource facts after edits', () => {
  const model = createCatalogModel();
  const { publisher, admin } = catalogIds;
  const remove = {
    ...root('remove', [
      {
        kind: 'operation',
        id: 'delete',
        operation: { action: 'delete' },
        activity: 'delete',
        actorRef: admin,
        objectRef: publisher,
        targetRef: 'input.item',
      },
    ]),
    inputs: { item: publisher },
  };
  const order = root('order', [
    call('create', 'publish'),
    call('first', 'remove', { item: 'create#new' }),
    call('again', 'remove', { item: 'create#release' }),
  ]);
  model.stories.push(remove, order);
  expect(authoredStoryLinkIssues(model)).toEqual([
    {
      path: ['stories', 2, 'scenes', 0, 'steps', 2, 'bindings', 'item'],
      message: expect.stringContaining('deleted instance'),
    },
  ]);
  const before = resourcePrograms(model);
  const step = model.stories[0]!.scenes[0]!.steps[0]!;
  if (!('values' in step)) throw Error('Expected resource write');
  step.values!.status = 'pending';
  expect(before[0]!.steps[0]!.values.status).toBe('draft');
  expect(resourcePrograms(model)[0]!.steps[0]!.values.status).toBe('pending');
});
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
    step: {
      operation: 'create',
      objectKind: 'resource',
      objectRef: catalogIds.chapter,
      parentRef: 'new',
    },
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

it('executes payment rows directly with the same evidence and causal inputs as a nested call', () => {
  const model = createRehearsablePaymentModel();
  model.stories.push(root('checkout', [call('pay', 'payment')]));
  const run = (id: string) => {
    const plan = storyExecutionPlan(model, id)!;
    const receipts: [string, string[]][] = [];
    executeStoryRowsSync(plan.rows, {}, {}, ({ step, basedOn }) => {
      if (!isEvidenceCreation(step)) throw Error('Expected evidence creation');
      const instance = String(step.values?.id ?? step.id);
      receipts.push([instance, (basedOn ?? []).map((parent) => parent.id)]);
      return { type: step.objectRef, id: instance };
    });
    return receipts;
  };
  const payment = run('payment');
  expect(payment).toEqual([
    ['contract-17', []],
    ['request-17', ['contract-17']],
    ['confirm', ['request-17']],
  ]);
  expect(run('checkout')).toEqual(payment);
});

it('selects graph visits inside their root, including shared and delegated facts', () => {
  const { model } = createFinanceReplayFixture('shared');
  const plan = storyExecutionPlan(model, 'accounting')!;
  expect(plan.diagnostics).toEqual([]);
  const returned = plan.rows.find((r) => r.stepId === 'return')!;
  expect(returned.path).toEqual(['caller', '@accounting-call', 'finance']);
  const provider = model.stories.find(({ id }) => id === 'finance')!;
  const original = provider.scenes[0]!.steps.find(({ id }) => id === 'return');
  if (original?.kind !== 'operation') throw Error('Missing provider return');
  expect(returned.step).toMatchObject({
    operation: 'create',
    objectKind: 'evidence',
    objectRef: original.objectRef,
    actorRef: original.actorRef,
    basedOn: ['caller/@accounting-call/finance#handoff'],
  });
  expect(returned.lineage?.origin).toBe('delegated');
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
    { code: 'unavailable_composition' },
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
