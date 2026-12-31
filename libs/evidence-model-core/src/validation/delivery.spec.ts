import { expect, it } from 'vitest';
import { strictValidateDomainModel } from '../index.js';
import {
  createRehearsablePaymentModel,
  issueScene,
} from '../testing/modelFixture.js';
import { catalogIds, createCatalogModel } from '../testing/aggregateFixture.js';
import type { OperationStep, Story } from '@evidence/schema';

function fixture() {
  const model = createRehearsablePaymentModel();
  const catalog = createCatalogModel();
  model.entities.push(...catalog.entities);
  model.relationships.push(...catalog.relationships);
  const payment = model.stories[0]!;
  const { steps } = issueScene(payment);
  const [sign, request, confirm] = steps;
  if (!sign || !request || !confirm) throw Error('Expected payment sequence');
  const receipt = model.entities.find((e) => e.id === confirm.objectRef);
  if (receipt?.category !== 'evidence') throw Error('Missing receipt');
  const { publisher, context, ops } = catalogIds;
  const requestRef = request.objectRef;
  receipt.delivery = {
    requestRef,
    resourceRef: publisher,
    requestUse: 'order',
    resultUse: 'right',
    sharedUses: ['beneficiary', 'contract'],
  };
  steps.pop();
  payment.inputs = { beneficiary: publisher };
  sign.uses = { beneficiary: 'input.beneficiary' };
  const certification: Story = {
    type: 'story',
    id: 'certify',
    title: '确认',
    contextRef: payment.contextRef,
    inputs: { request: requestRef, right: publisher },
    scenes: [
      {
        id: 'main',
        title: '确认',
        steps: [
          {
            ...confirm,
            sequence: 1,
            basedOn: ['input.request'],
            uses: { right: 'input.right' },
          },
        ],
      },
    ],
  };
  const activate: OperationStep = {
    kind: 'operation',
    id: 'activate',
    operation: { action: 'create' },
    activity: '开通',
    objectRef: publisher,
    actorRef: ops,
    uses: {
      order: 'input.order',
      beneficiary: 'input.beneficiary',
      contract: 'input.contract',
    },
    asOf: '2026-01-01T00:15:00Z',
    values: { status: 'active' },
  };
  const grantSteps: OperationStep[] = [activate];
  model.stories.push(certification, {
    id: 'grant',
    type: 'story',
    title: '开通',
    contextRef: context,
    rootEntityRef: publisher,
    inputs: {
      order: requestRef,
      beneficiary: publisher,
      contract: sign.objectRef,
    },
    scenes: [{ id: 'main', title: '开通', steps: grantSteps }],
  });
  const scenes: Story['scenes'] = [];
  for (const id of ['a', 'b']) {
    scenes.push({
      id,
      title: id,
      steps: [
        {
          kind: 'reference',
          id,
          storyRef: payment.id,
          bindings: { beneficiary: `input.${id}` },
        },
        {
          kind: 'reference',
          id: `grant-${id}`,
          storyRef: 'grant',
          bindings: {
            order: `${id}#request`,
            beneficiary: `input.${id}`,
            contract: `${id}#sign`,
          },
        },
      ],
    });
  }
  const bindings = { request: 'a#request', right: 'grant-a#activate' };
  scenes.push({
    id: 'receipt',
    title: '确认',
    steps: [
      { id: 'receipt', kind: 'reference', storyRef: 'certify', bindings },
    ],
  });
  model.stories.push({
    id: 'deliver',
    type: 'story',
    title: '交付',
    provenance: 'simulation',
    inputs: { a: publisher, b: publisher },
    scenes,
  });
  const check = () => strictValidateDomainModel(model).issues;
  return { check, activate, grantSteps, bindings, receipt, model, scenes };
}

it('accepts repeated templates and rejects another occurrence of the same request or delivered type', () => {
  const { check, bindings } = fixture();
  expect(check()).toEqual([]);
  bindings.right = 'grant-b#activate';
  expect(check()).toContainEqual(
    expect.objectContaining({
      code: 'businessStory.invalid',
      objectId: 'deliver',
      path: 'stories[3].scenes[2].steps[0].bindings',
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
  const scene = scenes[0]!.steps[1]!;
  if (scene.kind !== 'reference') throw Error('Missing grant');
  scene.bindings.beneficiary = 'input.b';
  expect(check()).toContainEqual(
    expect.objectContaining({
      message: expect.stringContaining('beneficiary'),
    }),
  );
  scene.bindings.beneficiary = 'input.a';
  scenes[0]!.steps.pop();
  scenes.splice(2, 0, { id: 'delayed', title: '延后开通', steps: [scene] });
  scene.bindings.contract = 'b#sign';
  expect(check()).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining('contract') }),
  );
});

it('accepts an update but rejects stale outputs after writing through an earlier alias', () => {
  const { check, grantSteps, activate, bindings } = fixture();
  const update = {
    ...activate,
    operation: { action: 'update', mode: 'partial' } as const,
    targetRef: activate.id,
  };
  grantSteps.push({ ...update, id: 'adjust' }, { ...update, id: 'renew' });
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
  const { check, receipt, activate, model } = fixture();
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
  activate.asOf = '2026-01-01T01:00:00Z';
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
