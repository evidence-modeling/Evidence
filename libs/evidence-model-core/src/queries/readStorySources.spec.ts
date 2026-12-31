import { expect, it } from 'vitest';
import { queryPrograms } from '../story/operationFacts.js';
import { createDomainGraph } from '../model/graph.js';
import {
  createRehearsablePaymentModel,
  issueScene,
} from '../testing/modelFixture.js';
import { createWorkspaceSearchRecords } from '../trace/glossaryOccurrences.js';
import { readStoryRoute } from '../trace/storyLocations.js';
import { createReadStoryResolver } from './readStorySources.js';

it('indexes repeated reads by actual call and rejects a route attached to a sibling instance', () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  const [sign] = issueScene(payment).steps;
  payment.scenes[0]!.steps.push({
    kind: 'operation',
    id: 'lookup',
    activity: '查阅合同',
    operation: { action: 'read', cardinality: 'one' },
    actorRef: sign!.actorRef,
    objectRef: sign!.objectRef,
    scope: 'authorized',
    targetRef: 'sign',
  });
  model.stories.push({
    type: 'story',
    id: 'repeat',
    title: '分期付款',
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: '付款与核对',
        steps: ['deposit', 'balance'].map((id) => ({
          kind: 'reference',
          id,
          storyRef: payment.id,
          bindings: {},
        })),
      },
    ],
  });
  const { stories } = createWorkspaceSearchRecords(
    createDomainGraph(model),
    [],
  );
  const reads = stories.byEntity
    .get(sign!.objectRef)!
    .filter((item) => item.flowId === 'repeat');
  expect(
    reads.map((item) => [item.storyId, item.stepKey, item.ordinal]),
  ).toEqual([
    ['payment', 'deposit#lookup', 4],
    ['payment', 'balance#lookup', 8],
  ]);
  const routes = new Map([['detail', { method: 'GET' }]]);
  const binding = {
    storyId: 'repeat',
    sourceStoryId: payment.id,
    stepId: 'lookup',
    ref: 'balance#lookup',
    instanceId: 'repeat/balance#lookup',
    routeId: 'detail',
  };
  expect(readStoryRoute(binding, routes)).toBe(routes.get('detail'));
  expect(
    readStoryRoute({ ...binding, ref: 'deposit#lookup' }, routes),
  ).toBeUndefined();
  expect(
    readStoryRoute({ ...binding, stepId: 'other' }, routes),
  ).toBeUndefined();
});

it('binds the selected call output and entitlement separately, never a sibling shortcut', () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  const [sign, request] = issueScene(payment).steps;
  const query = {
    kind: 'operation' as const,
    id: 'lookup',
    activity: '查阅合同',
    operation: { action: 'read', cardinality: 'one' } as const,
    actorRef: sign!.actorRef,
    objectRef: sign!.objectRef,
    scope: 'authorized' as const,
    targetRef: 'balance#sign',
    entitlementRef: 'deposit#request',
  };
  model.stories.push({
    type: 'story',
    id: 'split',
    title: '分期付款',
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: '付款与核对',
        steps: [
          {
            kind: 'reference',
            id: 'deposit',
            storyRef: payment.id,
            bindings: {},
          },
          {
            kind: 'reference',
            id: 'balance',
            storyRef: payment.id,
            bindings: {},
          },
          query,
        ],
      },
    ],
  });
  const resolve = () =>
    createReadStoryResolver(model)(queryPrograms(model)[0]!).steps[0]!;
  expect(resolve()).toMatchObject({
    source: { kind: 'prerequisite', entityRef: sign!.objectRef },
    entitlement: { kind: 'prerequisite', entityRef: request!.objectRef },
  });
  query.targetRef = 'sign';
  expect(resolve().source).toBeUndefined();
});

it('does not let a rejected local write expose an identically named prerequisite', () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  const [sign] = issueScene(payment).steps;
  const query = {
    kind: 'operation' as const,
    id: 'lookup',
    activity: '查阅合同',
    operation: { action: 'read', cardinality: 'one' } as const,
    actorRef: sign!.actorRef,
    objectRef: sign!.objectRef,
    scope: 'authorized' as const,
    targetRef: 'sign',
  };
  model.stories.push({
    ...payment,
    id: 'amend',
    prerequisites: [{ storyId: payment.id, alias: 'prior', stepId: 'sign' }],
    scenes: [
      {
        id: 'main',
        title: '修订',
        steps: [{ ...sign!, expect: { '$.status': 403 } }, query],
      },
    ],
  });
  const resolve = () =>
    createReadStoryResolver(model)(queryPrograms(model)[0]!).steps[0]!;
  expect(resolve().source).toBeUndefined();
  query.targetRef = 'prior#sign';
  expect(resolve().source).toEqual({
    kind: 'prerequisite',
    entityRef: sign!.objectRef,
  });
});
