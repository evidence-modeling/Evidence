import { expect, it, onTestFinished } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { buildDelivery, createHttpDispatcher } from '@evidence/api';
import { createFulfillmentRuntime } from '@evidence/fulfillment';
import { applyStorySources, storySources } from '@evidence/model-core';
import {
  projectAcceptanceTests,
  buildAcceptancePlan,
  validateAcceptancePlan,
  type StoryExecutionInputs,
} from '@evidence/acceptance-compiler';
import { startChainSession } from '@evidence/acceptance/chainSession';
import {
  projectDeliverables,
  renderDeliverables,
} from '../../src/renderDeliverables.js';
import { ref, xiqiaoModel } from '../support/xiqiao.js';

const reader = { type: ref('reader'), id: 'lin', data: {} };
const column = {
  type: ref('column'),
  id: 'design',
  data: { price_minor: 3900, status: 'published' },
};
const trial = {
  type: ref('article'),
  id: 'sample',
  parentId: column.id,
  data: { trial: true },
};
const paid = { ...trial, id: 'chapter', data: { trial: false } };
const authorizeEntitlement: StoryExecutionInputs['authorizeEntitlement'] = ({
  entitlement,
  target,
  inputs,
}) =>
  entitlement.type === ref('reading-right') &&
  entitlement.data?.status === 'active' &&
  entitlement.data.reader === inputs.reader?.id &&
  entitlement.data.column === inputs.column?.id &&
  target.id === paid.id &&
  paid.parentId === inputs.column?.id;

it('publishes only Xiqiao actions and necessary reads with their business scene and step', async () => {
  const { apiContract, operationBindings, projection } =
    await projectDeliverables(xiqiaoModel(), {
      openapi: true,
      tests: true,
      storyInputs: { 'subscribe-and-read': { reader, column, trial, paid } },
      authorizeEntitlement,
    });
  expect(projection.incompleteStories).toEqual([]);
  const routes = apiContract!.data.routes;
  const byAddress = Object.fromEntries(
    routes.map((route) => [`${route.method} ${route.path}`, route]),
  );
  const sources = Object.fromEntries(
    Object.entries(byAddress).map(([address, route]) => [
      address,
      route
        .operationUses!.map((use) => {
          const step = `${use.businessStoryId}/${use.sceneId}#${use.stepId}`;
          return use.origin === 'explicit' ? step : `${step}:${use.dependency}`;
        })
        .sort(),
    ]),
  );
  expect(sources).toEqual({
    'GET /columns': ['subscribe-and-read/browse#columns'],
    'GET /columns/{columnId}': [
      'publish-column/publish#chapter:strong-etag',
      'publish-column/publish#release:strong-etag',
      'subscribe-and-read/browse#intro',
    ],
    'GET /columns/{columnId}/articles': ['subscribe-and-read/browse#catalog'],
    'GET /columns/{columnId}/articles/{articleId}': [
      'subscribe-and-read/browse#trial',
      'subscribe-and-read/reading#full',
    ],
    'POST /columns': ['publish-column/publish#draft'],
    'POST /columns/{columnId}/articles': ['publish-column/publish#chapter'],
    'PATCH /columns/{columnId}': ['publish-column/publish#release'],
    'POST /subscriptions': ['subscribe-and-read/purchase#subscribe'],
    'GET /subscriptions/{contractId}': ['subscribe-and-read/purchase#order'],
    'POST /subscriptions/{contractId}/bills': [
      'subscribe-and-read/purchase#bill',
    ],
    'GET /bills/{billId}': ['subscribe-and-read/purchase#pay:hal'],
    'POST /bills/{billId}/transfers': ['subscribe-and-read/purchase#pay'],
    'GET /transfers/{transferId}': ['subscribe-and-read/purchase#paid:hal'],
    'POST /subscriptions/{contractId}/confirmations/payments': [
      'subscribe-and-read/purchase#paid',
    ],
    'GET /payments/{paymentId}': ['subscribe-and-read/purchase#request:hal'],
    'POST /subscriptions/{contractId}/delivery-requests': [
      'subscribe-and-read/purchase#request',
    ],
    'POST /reading-rights': ['subscribe-and-read/grant#grant'],
    'POST /delivery-requests/{deliveryRequestId}/delivery-receipts': [
      'subscribe-and-read/confirm#receipt',
    ],
  });
  const published = operationBindings!.data.operations.map(
    ({ method, path }) => `${method} ${path}`,
  );
  expect(published.sort()).toEqual(['GET /', ...Object.keys(sources)].sort());
  expect(byAddress['GET /columns/{columnId}']).toMatchObject({
    requiresAuth: false,
    operationUses: expect.arrayContaining([
      expect.objectContaining({ scope: 'public', stepId: 'intro' }),
      ...['chapter', 'release'].map((stepId) =>
        expect.objectContaining({
          stepId,
          scope: 'own',
          actorRef: ref('author'),
          targetRef: 'publish-column/publish#draft',
        }),
      ),
    ]),
  });
  const article = byAddress['GET /columns/{columnId}/articles/{articleId}']!;
  expect(
    byAddress['POST /delivery-requests/{deliveryRequestId}/delivery-receipts']
      ?.delivery,
  ).toEqual({
    requestRef: ref('delivery-request'),
    resourceRef: ref('reading-right'),
    requestUse: 'request',
    resultUse: 'right',
  });
  expect(article).toMatchObject({
    access: [
      { scope: 'authorized', condition: 'target.trial' },
      { scope: 'authorized', entitlementTypeRef: ref('reading-right') },
    ],
    requiresAuth: true,
    allowedPartyRoleRefs: [ref('buyer')],
    operationUses: expect.arrayContaining([
      expect.objectContaining({
        stepId: 'trial',
        scope: 'authorized',
        targetRef: 'subscribe-and-read/input.trial',
      }),
      expect.objectContaining({
        stepId: 'full',
        scope: 'authorized',
        targetRef: 'subscribe-and-read/input.paid',
        entitlementRef: 'subscribe-and-read/grant#grant',
      }),
    ]),
  });
  expect(
    article.operationUses!.find((use) => use.stepId === 'trial'),
  ).not.toHaveProperty('entitlementRef');
  expect(byAddress['GET /subscriptions/{contractId}']).toMatchObject({
    requiresAuth: true,
    allowedPartyRoleRefs: [ref('buyer')],
    operationUses: [
      { scope: 'own', targetRef: 'subscribe-and-read/purchase#subscribe' },
    ],
  });
  expect(byAddress['POST /reading-rights']).toMatchObject({
    allowedPartyRoleRefs: [ref('admin')],
    operationUses: [{ system: 'domain', deniedActorRefs: [ref('buyer')] }],
  });
});

it('replays published stories using the same input instances and grant policy as acceptance', async () => {
  const { storyFiles } = await renderDeliverables(xiqiaoModel(), {
    openapi: true,
    tests: true,
    storyInputs: { 'subscribe-and-read': { reader, column, trial, paid } },
    authorizeEntitlement,
  });
  const reports = JSON.parse(storyFiles!['stories.json']);
  expect(reports.businessStories).toContainEqual(
    expect.objectContaining({
      id: 'subscribe-and-read',
      replay: expect.objectContaining({ passed: true, gaps: [] }),
    }),
  );
});

it('protects the issued subscription from another reader and denies self-grants', () => {
  const document = xiqiaoModel();
  const delivery = buildDelivery(document);
  const runtime = createFulfillmentRuntime(document, {
    clock: () => '2026-08-10T09:00:00Z',
    idGenerator: (_, n) => `order-${n}`,
  });
  for (const seed of [reader, column]) {
    runtime.seedDomainFact({
      entityRef: seed.type,
      instanceId: seed.id,
      values: seed === reader ? seed.data : { ...seed.data, id: seed.id },
      parentRefs: [],
    });
  }
  const { handle } = createHttpDispatcher({
    document,
    runtime,
    routes: delivery.routes,
    hypermedia: {
      links: delivery.hypermedia,
      affordances: delivery.affordances,
    },
  });
  const principal = {
    roleRef: ref('buyer'),
    actor: reader.id,
  };
  const issued = handle({
    method: 'POST',
    path: '/subscriptions',
    principal,
    body: { reader: reader.id, column: column.id, unit_price_minor: 3900 },
    parentInstanceIds: [reader.id, column.id],
  });
  expect(issued.status).toBe(201);
  const path = issued.headers.Location!;
  expect(handle({ method: 'GET', path, principal })).toMatchObject({
    status: 200,
    body: { reader: reader.id, column: column.id, unit_price_minor: 3900 },
  });
  expect(
    handle({
      method: 'GET',
      path: `${path}?readerId=${reader.id}`,
      principal: { ...principal, actor: 'another-reader' },
    }),
  ).toMatchObject({ status: 403, body: { code: 'role.forbidden' } });
  expect(
    handle({ method: 'POST', path: '/reading-rights', principal }),
  ).toMatchObject({
    status: 403,
    body: { code: 'role.forbidden' },
  });
});

it('can stop at trial without any trading operation, deadline or grant', async () => {
  const model = xiqiaoModel();
  const set = storySources(model);
  const business = set.businessStories.find(
    ({ id }) => id === 'subscribe-and-read',
  )!;
  business.id = 'preview';
  business.inputs = { column: column.type, trial: trial.type };
  business.scenes = business.scenes.filter(({ id }) => id === 'browse');
  applyStorySources(model, {
    businessStories: [business],
    domainStories: set.domainStories.filter(({ id }) => id === 'browse'),
    fulfillmentStories: [],
  });
  const { apiContract, projection } = await projectDeliverables(model, {
    openapi: true,
    tests: true,
    storyInputs: { preview: { column, trial } },
  });
  const routes = apiContract!.data.routes;
  expect(routes.map(({ method, path }) => `${method} ${path}`).sort()).toEqual([
    'GET /columns',
    'GET /columns/{columnId}',
    'GET /columns/{columnId}/articles',
    'GET /columns/{columnId}/articles/{articleId}',
  ]);
  const fields = routes.flatMap((route) => [
    ...route.fields,
    ...route.stamped,
    ...route.outputFields,
  ]);
  expect(fields.filter((field) => field.timeRole === 'deadline')).toEqual([]);
  const flow = projection.flows.find(({ id }) => id === 'preview')!;
  expect(
    flow.steps.map(({ ref, status, omitAuth }) => [ref, status, omitAuth]),
  ).toEqual([
    ['preview/browse#columns', 200, true],
    ['preview/browse#intro', 200, true],
    ['preview/browse#catalog', 200, true],
    ['preview/browse#trial', 200, undefined],
  ]);
});

it.each([
  'valid',
  'remote-grant',
  'wrong-reader',
  'no-grant',
  'no-request',
  'forged-result',
] as const)(
  'checks the captured delivery and protected GET over HTTP: %s',
  async (scenario) => {
    const model = xiqiaoModel();
    const id = 'subscribe-and-read';
    const story = model.businessStories!.find((s) => s.id === id)!;
    story.provenance = 'record';
    const delivery = buildDelivery(model);
    const suite = projectAcceptanceTests(
      model,
      delivery.routes,
      id,
      delivery.openapi,
      {
        delivery,
        storyInputs: { [id]: { reader, column, trial, paid } },
        includeDerivedNegative: false,
        authorizeEntitlement: () => {
          throw new Error('record must not use simulation policy');
        },
      },
    );
    const plan = validateAcceptancePlan(buildAcceptancePlan(model, suite));
    const steps = plan.data.flows[0]!.steps;
    const receipt = steps.find((step) =>
      step.occurrenceId.endsWith('#receipt'),
    )!;
    expect(receipt).toMatchObject({
      basedOn: [`${id}/purchase#request`],
      factBindings: { right: `${id}/grant#grant` },
    });
    expect(steps.at(-1)).toMatchObject({
      actor: 'lin',
      entitlementRef: `${id}/grant#grant`,
      inputs: {},
    });
    const flow = suite.flows.find((f) => f.id === id)!;
    const confirmation = flow.steps.find(
      (step) => step.ref === receipt.occurrenceId,
    )!;
    const full = flow.steps.at(-1)!;
    if (scenario === 'wrong-reader') full.actor = 'other';
    if (scenario === 'no-grant') delete full.entitlementRef;
    if (scenario === 'no-request') delete confirmation.basedOn;
    if (scenario === 'forged-result')
      confirmation.inputs = {
        ...confirmation.inputs,
        right: 'unobserved-right',
      };
    let backend: string | undefined;
    if (scenario === 'remote-grant') {
      const { handle } = createHttpDispatcher({
        document: model,
        routes: delivery.routes,
        hypermedia: {
          links: delivery.hypermedia,
          affordances: delivery.affordances,
        },
        runtime: createFulfillmentRuntime(model, {
          clock: () => '2026-08-10T09:05:00Z',
          idGenerator: () => 'observed-grant',
        }),
      });
      const server = createServer(async (req, res) => {
        if (req.headers.authorization !== 'Bearer access-service') {
          res.writeHead(401).end();
          return;
        }
        let text = '';
        for await (const chunk of req) text += chunk;
        const result = handle({
          method: req.method!,
          path: req.url!,
          principal: { roleRef: ref('admin'), actor: 'operator' },
          body: text ? JSON.parse(text) : undefined,
          injectedInstanceId: 'observed-grant',
        });
        res
          .writeHead(result.status, result.headers)
          .end(JSON.stringify(result.body));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      onTestFinished(() => server[Symbol.asyncDispose]());
      const address = server.address();
      if (!address || typeof address === 'string')
        throw Error('Missing grant service address');
      backend = `http://127.0.0.1:${address.port}`;
    }
    const run = await startChainSession(
      suite,
      {
        ...delivery,
        model,
        document: delivery.openapi,
        contextIds: [ref('checkout'), ref('content'), ref('access')],
      },
      id,
      backend
        ? {
            mode: 'backend',
            baseUrl: backend,
            stubMap: { [ref('checkout')]: null, [ref('content')]: null },
          }
        : { mode: 'stub' },
      new AbortController().signal,
      async () =>
        JSON.stringify({
          primary: { [ref('admin')]: { token: 'access-service' } },
        }),
    );
    try {
      const failure =
        scenario === 'valid' || scenario === 'remote-grant'
          ? undefined
          : scenario === 'no-request' || scenario === 'forged-result'
            ? confirmation
            : full;
      for (const { ref } of run.snapshot().steps) {
        const { receipt } = await run.invoke({ stepRef: ref });
        if (ref === failure?.ref) {
          expect(receipt.passed).toBe(false);
          expect(receipt.status, JSON.stringify(receipt)).toBe(
            failure === full
              ? suite.execution.acceptance.ownership.rejectionStatus
              : 422,
          );
          return;
        }
        expect(receipt.passed, JSON.stringify(receipt)).toBe(true);
        if (backend && ref === confirmation.ref)
          expect(receipt.body).toMatchObject({ right: 'observed-grant' });
      }
      expect(failure).toBeUndefined();
    } finally {
      await run.close();
    }
  },
);

it('buys without a trial and binds the receipt and full read to the grant, never the payment', async () => {
  const model = xiqiaoModel();
  const set = storySources(model);
  const business = set.businessStories.find(
    ({ id }) => id === 'subscribe-and-read',
  )!;
  business.id = 'direct';
  delete business.inputs.trial;
  business.scenes = business.scenes.filter(
    ({ id }) => id !== 'browse' && id !== 'decide',
  );
  set.businessStories = [business];
  set.domainStories = set.domainStories.filter(
    ({ id }) => id === 'grant' || id === 'reading',
  );
  applyStorySources(model, set);
  const options = {
    openapi: true,
    tests: true,
    storyInputs: { direct: { reader, column, paid } },
    authorizeEntitlement,
  };
  const { projection } = await projectDeliverables(model, options);
  const flow = projection.flows.find(({ id }) => id === 'direct')!;
  expect(
    flow.steps
      .filter((step) => !step.provenance?.purpose)
      .map((step) => step.ref),
  ).toEqual([
    'direct/purchase#subscribe',
    'direct/purchase#bill',
    'direct/purchase#pay',
    'direct/purchase#paid',
    'direct/purchase#request',
    'direct/purchase#order',
    'direct/grant#grant',
    'direct/confirm#receipt',
    'direct/reading#full',
  ]);
  const step = (id: string) =>
    flow.steps.find(({ ref }) => ref === `direct/${id}`)!;
  expect(step('purchase#subscribe').inputs).toEqual({
    reader: reader.id,
    column: column.id,
    unit_price_minor: 3900,
  });
  const bill = step('purchase#bill');
  expect(bill.generatedId).toBeTruthy();
  expect(step('purchase#paid').inputs).toMatchObject({
    request_ids: [bill.generatedId],
  });
  expect(step('purchase#paid').dependencies).toContain(bill.ref);
  expect(step('purchase#request').dependencies).toContain(
    'direct/purchase#paid',
  );
  expect(step('grant#grant').factBindings).toEqual({
    reader: 'direct#input.reader',
    column: 'direct#input.column',
    payment: 'direct/purchase#paid',
    request: 'direct/purchase#request',
  });
  expect(step('confirm#receipt')).toMatchObject({
    dependencies: expect.arrayContaining([
      'direct/purchase#request',
      'direct/grant#grant',
    ]),
    factBindings: { right: 'direct/grant#grant' },
    inputs: { right: step('grant#grant').generatedId },
  });
  expect(step('reading#full').dependencies).toContain('direct/grant#grant');
  expect(step('reading#full').dependencies).not.toContain(
    'direct/confirm#receipt',
  );

  // A receipt still exists, but the right belongs to a different reader.
  const grant = business.scenes.find(({ id }) => id === 'grant')!;
  if (grant.kind !== 'domain') throw new Error('Expected the access scene');
  business.inputs.other = reader.type;
  grant.bindings.reader = 'input.other';
  applyStorySources(model, set);
  await expect(
    projectDeliverables(model, {
      ...options,
      storyInputs: {
        direct: { reader, column, paid, other: { ...reader, id: 'other' } },
      },
    }),
  ).rejects.toThrow(/full.*无权/);
});
