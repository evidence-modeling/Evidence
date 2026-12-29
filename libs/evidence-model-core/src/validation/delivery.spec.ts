import { expect, it } from 'vitest';
import {
  applyStorySources,
  storySources,
  strictValidateDomainModel,
} from '../index.js';
import { createRehearsablePaymentModel } from '../testing/modelFixture.js';
import { catalogIds, createCatalogModel } from '../testing/aggregateFixture.js';
import type { BusinessStory, StorySet } from '@evidence/schema';

function fixture() {
  const model = createRehearsablePaymentModel();
  const catalog = createCatalogModel();
  model.entities.push(...catalog.entities);
  model.relationships.push(...catalog.relationships);
  const set = storySources(model);
  const payment = set.fulfillmentStories[0]!;
  const [sign, request, confirm] = payment.steps;
  if (
    sign?.operation !== 'issue' ||
    request?.operation !== 'issue' ||
    confirm?.operation !== 'issue'
  )
    throw Error('Expected payment sequence');
  const receipt = model.entities.find((e) => e.id === confirm.evidenceRef);
  if (receipt?.category !== 'evidence') throw Error('Missing receipt');
  const { publisher, context, ops } = catalogIds;
  const requestRef = request.evidenceRef;
  receipt.delivery = {
    requestRef,
    resourceRef: publisher,
    requestUse: 'order',
    resultUse: 'right',
    sharedUses: ['beneficiary', 'contract'],
  };
  payment.steps.pop();
  payment.inputs = { beneficiary: publisher };
  sign.uses = { beneficiary: 'input.beneficiary' };
  const certification: StorySet['fulfillmentStories'][number] = {
    type: 'fulfillment_story',
    id: 'certify',
    title: '确认',
    contextRef: payment.contextRef,
    inputs: { request: requestRef, right: publisher },
    steps: [
      {
        ...confirm,
        sequence: 1,
        basedOn: ['input.request'],
        uses: { right: 'input.right' },
      },
    ],
  };
  set.fulfillmentStories.push(certification);
  set.domainStories.push({
    id: 'grant',
    type: 'domain_story',
    title: '开通',
    contextRef: context,
    rootEntityRef: publisher,
    inputs: {
      order: requestRef,
      beneficiary: publisher,
      contract: sign.evidenceRef,
    },
    steps: [
      {
        id: 'activate',
        operation: 'create',
        activity: '开通',
        entityRef: publisher,
        actorRef: ops,
        uses: {
          order: 'input.order',
          beneficiary: 'input.beneficiary',
          contract: 'input.contract',
        },
        asOf: '2026-01-01T00:15:00Z',
        values: { status: 'active' },
      },
    ],
  });
  const scenes: BusinessStory['scenes'] = [];
  for (const id of ['a', 'b']) {
    scenes.push(
      {
        kind: 'fulfillment',
        id,
        sectionId: id,
        title: id,
        storyRef: payment.id,
        bindings: { beneficiary: `input.${id}` },
      },
      {
        kind: 'domain',
        id: `grant-${id}`,
        sectionId: id,
        title: id,
        storyRef: 'grant',
        bindings: {
          order: `${id}#request`,
          beneficiary: `input.${id}`,
          contract: `${id}#sign`,
        },
      },
    );
  }
  const bindings = { request: 'a#request', right: 'grant-a#activate' };
  scenes.push({
    id: 'receipt',
    sectionId: 'receipt',
    kind: 'fulfillment',
    title: '确认',
    storyRef: 'certify',
    bindings,
  });
  set.businessStories.push({
    id: 'deliver',
    type: 'business_story',
    title: '交付',
    provenance: 'simulation',
    inputs: { a: publisher, b: publisher },
    scenes,
  });
  const check = () => {
    applyStorySources(model, set);
    return strictValidateDomainModel(model).issues;
  };
  return { check, set, bindings, receipt, model, scenes };
}

it('accepts repeated templates and rejects another occurrence of the same request or delivered type', () => {
  const { check, bindings } = fixture();
  expect(check()).toEqual([]);
  bindings.right = 'grant-b#activate';
  expect(check()).toContainEqual(
    expect.objectContaining({
      code: 'businessStory.invalid',
      objectId: 'deliver',
    }),
  );
  bindings.right = 'input.a';
  expect(check()).toContainEqual(
    expect.objectContaining({
      code: 'businessStory.invalid',
      objectId: 'deliver',
    }),
  );
  bindings.right = 'grant-a#activate';
  bindings.request = 'b#request';
  expect(check()).toContainEqual(
    expect.objectContaining({
      code: 'businessStory.invalid',
      objectId: 'deliver',
    }),
  );
});

it('checks declared shared facts on the causal chain, without equating the beneficiary to the buyer', () => {
  const { scenes, check } = fixture();
  const scene = scenes[1]!;
  if (scene.kind !== 'domain') throw Error('Missing grant');
  scene.bindings.beneficiary = 'input.b';
  expect(check()).toContainEqual(
    expect.objectContaining({
      message: expect.stringContaining('beneficiary'),
    }),
  );
  scene.bindings.beneficiary = 'input.a';
  scene.sectionId = 'delayed';
  const last = scenes.splice(1, 1)[0]!;
  scenes.splice(3, 0, last);
  scene.bindings.contract = 'b#sign';
  expect(check()).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining('contract') }),
  );
});

it('accepts an update but rejects stale outputs after writing through an earlier alias', () => {
  const { check, set, bindings } = fixture();
  const grant = set.domainStories[0]!;
  const first = grant.steps[0]!;
  if (first.operation !== 'create') throw Error('Expected grant');
  const update = {
    ...first,
    operation: 'update' as const,
    targetRef: first.id,
  };
  grant.steps.push({ ...update, id: 'adjust' }, { ...update, id: 'renew' });
  bindings.right = 'grant-a#adjust';
  expect(check()).toContainEqual(
    expect.objectContaining({
      code: 'businessStory.invalid',
      message: expect.stringContaining('successful creation or update'),
    }),
  );
  bindings.right = 'grant-a#renew';
  expect(check()).toEqual([]);
});

it('requires the designated invariant, valid delivery endpoints and chronological writes', () => {
  const { check, receipt, set, model } = fixture();
  receipt.delivery!.invariantRefs = ['rule.match'];
  expect(check()).toContainEqual(
    expect.objectContaining({
      path: expect.stringContaining('.delivery.invariantRefs'),
    }),
  );
  model.rules.push({
    type: 'rule',
    id: 'rule.match',
    kind: 'invariant',
    label: '依据',
    description: '核对申请',
    contextRef: catalogIds.context,
    trigger: { subjectRef: catalogIds.publisher, event: 'on_write' },
    bindings: { order: { ref: receipt.delivery!.requestRef } },
    expression: 'order.requested_minor_units > 0',
    resultType: 'bool',
  });
  expect(check()).toEqual([]);
  set.domainStories[0]!.steps[0]!.asOf = '2026-01-01T01:00:00Z';
  expect(check()).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining('precede') }),
  );
  receipt.delivery!.resourceRef = receipt.id;
  expect(check()).toContainEqual(
    expect.objectContaining({
      path: expect.stringContaining('.delivery.resourceRef'),
    }),
  );
});
