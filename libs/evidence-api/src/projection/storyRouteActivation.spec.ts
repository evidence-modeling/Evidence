import { expect, it } from 'vitest';
import { createAcceptanceModel } from '../testing/acceptance.js';
import { operationFor } from '../testing/contract.js';
import { buildDelivery } from './projector.js';
import { buildDeliveryRoutes } from './routes.js';
import { resolveEffectiveRoutes } from './storyRouteActivation.js';
import {
  createCatalogModel,
  catalogIds,
  evidenceScene,
} from '@evidence/model-core/testing';
import { applyStoryCatalog, authoredStories } from '@evidence/model-core';

it('keeps both caller identities on a route shared by two calls to the same story', () => {
  const model = createCatalogModel();
  const [source] = authoredStories(model);
  applyStoryCatalog(model, [
    source!,
    {
      type: 'story',
      id: 'twice',
      title: '登记两个出版方',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: '登记',
          steps: ['first', 'second'].map((id) => ({
            kind: 'reference' as const,
            id,
            storyRef: source!.id,
            bindings: {},
          })),
        },
      ],
    },
  ]);
  const { effectiveRoutes } = resolveEffectiveRoutes(
    model,
    buildDeliveryRoutes(model),
  );
  const route = effectiveRoutes.find(
    (r) => r.id === `route.create.${catalogIds.publisher}`,
  );
  expect(
    route?.operationUses
      ?.filter((use) => use.origin === 'explicit')
      .map((use) => [
        use.system,
        use.operation,
        use.rootStoryId,
        use.sceneId,
        use.storyId,
      ]),
  ).toEqual([
    ['domain', 'create', 'twice', 'first', source!.id],
    ['domain', 'create', 'twice', 'second', source!.id],
  ]);
});

it('keeps nested local, canonical and input-based HTTP targets in the selected invocation', () => {
  const model = createCatalogModel({
    publisher: [{ operation: 'read', scope: 'public' }],
  });
  const [source] = authoredStories(model);
  const { publisher, ops } = catalogIds;
  const release = source!.scenes[0]!.steps[2]!;
  if (!('targetRef' in release)) throw Error('missing release');
  release.targetRef = 'publish#new';
  const reference = (
    id: string,
    storyRef: string,
    bindings: Record<string, string> = {},
  ) => ({ kind: 'reference' as const, id, storyRef, bindings });
  applyStoryCatalog(model, [
    source!,
    {
      type: 'story',
      id: 'lookup',
      title: '查看',
      inputs: { item: publisher },
      scenes: [
        {
          id: 'main',
          title: '查看',
          steps: [
            {
              id: 'detail',
              kind: 'operation',
              operation: { action: 'read', cardinality: 'one' },
              actorRef: ops,
              objectRef: publisher,
              activity: '查看',
              targetRef: 'input.item',
              scope: 'public',
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'wrap',
      title: '发布并查看',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'main',
          title: '流程',
          steps: [
            reference('write', 'publish'),
            reference('show', 'lookup', { item: 'write#new' }),
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'twice',
      title: '重复发布',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'main',
          title: '两次',
          steps: [reference('first', 'wrap'), reference('second', 'wrap')],
        },
      ],
    },
  ]);
  const { effectiveRoutes, diagnostics } = resolveEffectiveRoutes(
    model,
    buildDeliveryRoutes(model),
  );
  expect(diagnostics).toEqual([]);
  const actual = effectiveRoutes
    .flatMap((r) => r.operationUses ?? [])
    .filter((u) => u.rootStoryId === 'twice');
  for (const call of ['first', 'second']) {
    const targetRef = `twice/${call}.write#new`;
    expect(actual.filter((u) => u.sceneId === `${call}.show`)).toMatchObject([
      { stepId: 'detail', targetRef },
    ]);
    expect(
      actual.filter(
        (u) => u.sceneId === `${call}.write` && u.stepId === 'release',
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ origin: 'explicit', targetRef }),
        expect.objectContaining({ dependency: 'strong-etag', targetRef }),
      ]),
    );
  }
});

it('publishes each payment call with its own input, computed response and hand-off', () => {
  const model = createAcceptanceModel();
  const payment = model.stories[0]!;
  model.stories = [
    payment,
    {
      type: 'story',
      id: 'checkout',
      title: '分次付款',
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: '结账',
          steps: ['deposit', 'balance'].map((id, i) => ({
            kind: 'reference' as const,
            id,
            storyRef: payment.id,
            bindings: {},
            overrides: {
              steps: { requested: { values: { quantity: i ? 7 : 2 } } },
            },
          })),
        },
      ],
    },
  ];
  const projection = buildDelivery(model);
  const request = projection.routes.find((r) => r.purpose === 'request')!;
  const confirmation = projection.routes.find((r) => r.purpose === 'confirm')!;
  const inputs = operationFor(projection, request.id).requestBody!.content[
    'application/json'
  ]!.examples!;
  const outputs = operationFor(projection, confirmation.id).responses['201']!
    .content!['application/hal+json']!.examples!;
  expect(Object.values(inputs)).toMatchObject([
    { summary: 'checkout/deposit#requested', value: { quantity: 2 } },
    { summary: 'checkout/balance#requested', value: { quantity: 7 } },
  ]);
  expect(Object.values(outputs)).toMatchObject([
    { summary: 'checkout/deposit#confirmed', value: { total_amount: 100 } },
    { summary: 'checkout/balance#confirmed', value: { total_amount: 350 } },
  ]);
  expect(
    projection.routes.find((r) => r.id === `route.read.${request.entityRef}`)
      ?.operationUses,
  ).toMatchObject(
    ['deposit', 'balance'].map((call) => ({
      origin: 'required_dependency',
      dependency: 'hal',
      storyId: payment.id,
      instanceId: `checkout/${call}#confirmed`,
      targetRef: `checkout/${call}#requested`,
    })),
  );
});

it('binds an unauthorized command to the tested route without granting it or creating a hand-off', () => {
  const model = createAcceptanceModel();
  const payment = model.stories[0]!;
  const scene = evidenceScene(payment);
  const [, request, confirmation] = scene.steps;
  const denied = {
    ...payment,
    id: 'refusal',
    scenes: [
      {
        ...scene,
        steps: [
          ...scene.steps.slice(0, 2),
          {
            ...confirmation!,
            actorRef: request!.actorRef,
            expect: { '$.status': 403 },
          },
        ],
      },
    ],
  };
  model.stories = [payment, denied];
  const { effectiveRoutes, diagnostics } = resolveEffectiveRoutes(
    model,
    buildDeliveryRoutes(model),
  );
  expect(diagnostics).toEqual([]);
  const route = effectiveRoutes.find((r) => r.purpose === 'confirm')!;
  expect(route.allowedPartyRoleRefs).toEqual([confirmation!.actorRef]);
  expect(route.operationUses).toMatchObject([
    {
      system: 'fulfillment',
      operation: 'create',
      instanceId: 'payment/payment#confirmed',
      actorRef: confirmation!.actorRef,
    },
    {
      system: 'fulfillment',
      operation: 'create',
      instanceId: 'refusal/refusal#confirmed',
      actorRef: request!.actorRef,
      expectedStatus: 403,
    },
  ]);
  expect(route.examples.map((e) => e.flowId)).toEqual(['payment']);
  expect(
    effectiveRoutes
      .flatMap((r) => r.operationUses ?? [])
      .filter(
        (use) =>
          use.instanceId === 'refusal/refusal#confirmed' &&
          use.origin === 'required_dependency',
      ),
  ).toEqual([]);
});

it('does not activate a status resource for a request expected to fail before acceptance', () => {
  const model = createAcceptanceModel();
  const payment = model.stories[0]!;
  model.stories = [payment];
  const scene = evidenceScene(payment);
  const request = scene.steps[1]!;
  const entity = model.entities.find((e) => e.id === request.objectRef);
  if (entity?.category !== 'evidence' || entity.kind !== 'fulfillment_request')
    throw new Error('Missing payment request');
  entity.asyncAcceptance = true;
  scene.steps = [scene.steps[0]!, { ...request, expect: { '$.status': 409 } }];
  const { effectiveRoutes } = resolveEffectiveRoutes(
    model,
    buildDeliveryRoutes(model),
  );
  expect(
    effectiveRoutes.find((r) => r.purpose === 'request')?.operationUses,
  ).toMatchObject([
    {
      instanceId: 'payment/payment#requested',
      actorRef: request.actorRef,
      expectedStatus: 409,
    },
  ]);
  expect(
    effectiveRoutes.some((r) => r.id === `route.read.${request.objectRef}`),
  ).toBe(false);
});

it('does not grant template operations when the only invocation cannot bind its input', () => {
  const model = createCatalogModel();
  const source = model.stories[0]!;
  source.inputs = { item: catalogIds.publisher };
  model.stories.push({
    type: 'story',
    id: 'invalid',
    title: '缺少输入',
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: '出版',
        steps: [
          {
            kind: 'reference',
            id: 'attempt',
            storyRef: source.id,
            bindings: {},
          },
        ],
      },
    ],
  });
  const { effectiveRoutes, diagnostics } = resolveEffectiveRoutes(
    model,
    buildDeliveryRoutes(model),
  );
  expect(effectiveRoutes).toEqual([]);
  expect(diagnostics).toContainEqual(
    expect.objectContaining({ targetRef: 'invalid' }),
  );
});

it('keeps inline read denials separate from the successful role and its exact target', () => {
  const model = createCatalogModel();
  const { publisher, ops, admin } = catalogIds;
  const source = model.stories[0]!;
  const read = {
    kind: 'operation' as const,
    id: 'inspect',
    activity: '查看',
    operation: { action: 'read', cardinality: 'one' } as const,
    objectRef: publisher,
    actorRef: ops,
    targetRef: 'new',
    scope: 'authorized' as const,
  };
  source.scenes = [
    { id: 'first', title: '登记', steps: [source.scenes[0]!.steps[0]!] },
    {
      id: 'second',
      title: '核对',
      steps: [
        read,
        {
          ...read,
          id: 'refusal',
          actorRef: admin,
          expect: { '$.status': 403 },
        },
      ],
    },
  ];
  const { effectiveRoutes, diagnostics } = resolveEffectiveRoutes(
    model,
    buildDeliveryRoutes(model),
  );
  expect(diagnostics).toEqual([]);
  const route = effectiveRoutes.find(
    (r) => r.id === `route.read.${publisher}`,
  )!;
  expect(route).toMatchObject({
    requiresAuth: true,
    allowedPartyRoleRefs: [ops],
    access: [{ roleRefs: [ops] }],
    operationUses: [
      {
        instanceId: 'publish/inspect#inspect',
        actorRef: ops,
        targetRef: 'publish/new#new',
      },
      {
        instanceId: 'publish/refusal#refusal',
        actorRef: admin,
        targetRef: 'publish/new#new',
        expectedStatus: 403,
      },
    ],
  });
});

it('only publishes actions of living stories and never suggests dormant resources', () => {
  const model = createAcceptanceModel();
  const candidates = buildDeliveryRoutes(model);
  const original = resolveEffectiveRoutes(model, candidates);
  expect(original.effectiveRoutes.some((r) => r.method === 'GET')).toBe(true);
  expect(
    original.effectiveRoutes.every((r) => r.activatedByStories?.length),
  ).toBe(true);
  model.stories = model.stories.filter(({ id }) => id === 'payment');
  const writes = resolveEffectiveRoutes(model, candidates);
  expect(
    writes.effectiveRoutes
      .filter((r) => r.method === 'GET')
      .map((r) => r.id)
      .sort(),
  ).toEqual(
    evidenceScene(model.stories[0]!)
      .steps.slice(0, 2)
      .map((s) => `route.read.${s.objectRef}`)
      .sort(),
  );
  expect(
    writes.effectiveRoutes
      .filter((r) => r.method === 'GET')
      .every((r) =>
        r.operationUses?.every(
          (use) =>
            use.origin === 'required_dependency' && use.dependency === 'hal',
        ),
      ),
  ).toBe(true);
  expect(writes.uncoveredCapabilities.some((r) => r.method === 'GET')).toBe(
    true,
  );
  expect(
    writes.effectiveRoutes
      .filter((r) => r.method === 'POST')
      .map((r) => r.path),
  ).toEqual(
    original.effectiveRoutes
      .filter((r) => r.method === 'POST')
      .map((r) => r.path),
  );
  model.stories = [];
  expect(resolveEffectiveRoutes(model, candidates)).toMatchObject({
    effectiveRoutes: [],
    uncoveredCapabilities: [],
  });
});
it('does not activate missing, broader or denial-only access, even on an otherwise active resource', () => {
  const { admin, ops, publisher } = catalogIds;
  const model = createCatalogModel({
    publisher: [{ operation: 'read', scope: 'own', roleRefs: [admin] }],
  });
  const scene = model.stories[0]!.scenes[0]!;
  const read = {
    kind: 'operation' as const,
    id: 'detail',
    activity: 'detail',
    operation: { action: 'read', cardinality: 'one' } as const,
    actorRef: admin,
    objectRef: publisher,
    targetRef: 'new',
    scope: 'authorized' as const,
  };
  const candidates = buildDeliveryRoutes(model);
  for (const step of [
    { ...read, scope: 'public' as const },
    read,
    { ...read, scope: 'own' as const, actorRef: ops },
    { ...read, expect: { '$.status': 403 } },
    {
      ...read,
      operation: { action: 'read', cardinality: 'many' } as const,
      targetRef: undefined,
      scope: 'public' as const,
    },
  ]) {
    scene.steps = [scene.steps[0]!, step];
    const result = resolveEffectiveRoutes(model, candidates);
    expect(result.effectiveRoutes.map((r) => r.id)).toEqual([
      `route.create.${publisher}`,
    ]);
    expect(result.effectiveRoutes[0]?.allowedPartyRoleRefs).toEqual([ops]);
    expect(result.diagnostics.map((d) => d.code)).toContain(
      'expect' in step
        ? 'API_OPERATION_UNGRANTED'
        : 'API_DOMAIN_OPERATION_INVALID',
    );
  }
});

it('blocks conflicting grants and leaves explicit query sources intact', () => {
  const model = createAcceptanceModel();
  const candidates = buildDeliveryRoutes(model);
  const base = model.stories.find((s) => s.id === 'read.payment')!;
  const scene = base.scenes[0]!;
  const step = scene.steps.find(
    (s) => 'targetRef' in s && s.targetRef === 'payment#confirmed',
  )!;
  if (!('scope' in step)) throw Error('Missing query');
  const one = {
    ...base,
    id: 'read.one',
    origin: 'authored' as const,
    scenes: [{ ...scene, steps: [{ ...step, sequence: 1 }] }],
  };
  model.stories = [model.stories[0]!, one];
  const first = resolveEffectiveRoutes(model, candidates);
  const route = first.effectiveRoutes.find(
    (r) => r.id === `route.read.${step.objectRef}`,
  )!;
  expect(route.allowedPartyRoleRefs).toEqual([step.actorRef]);
  const other = candidates
    .find((r) => r.id === route.id)!
    .allowedPartyRoleRefs.find((id) => id !== step.actorRef)!;
  expect(other).toBeTruthy();
  model.stories.push({
    ...one,
    id: 'read.two',
    scenes: [
      {
        ...scene,
        steps: [
          {
            ...step,
            sequence: 1,
            actorRef: other,
            deniedActorRefs: [step.actorRef],
          },
        ],
      },
    ],
  });
  const result = resolveEffectiveRoutes(model, candidates);
  expect(result.effectiveRoutes.some((r) => r.id === route.id)).toBe(false);
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({ code: 'API_READ_ROLE_CONFLICT' }),
  );
  expect(model.stories.slice(1)).toEqual([
    one,
    expect.objectContaining({ id: 'read.two' }),
  ]);
});

it('retains per-scene sources and author-only ETag reads without publishing unused CRUD or collections', () => {
  const model = createCatalogModel({
    publisher: [{ operation: 'read', scope: 'public' }],
  });
  const publish = model.stories[0]!;
  const { context, publisher, admin, ops } = catalogIds;
  model.stories.push(
    {
      type: 'story',
      id: 'browse',
      title: '了解专栏',
      contextRef: context,
      rootEntityRef: publisher,
      inputs: { column: publisher },
      scenes: [
        {
          id: 'main',
          title: '了解专栏',
          steps: [
            {
              id: 'intro',
              kind: 'operation',
              activity: 'intro',
              actorSlot: 'primary',
              operation: { action: 'read', cardinality: 'one' },
              actorRef: ops,
              objectRef: publisher,
              targetRef: 'input.column',
              scope: 'public',
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'preview',
      title: '两次阅读',
      inputs: { first: publisher, second: publisher },
      provenance: 'simulation',
      scenes: ['first', 'second'].map((id) => ({
        id,
        title: id,
        steps: [
          {
            id,
            kind: 'reference' as const,
            storyRef: 'browse',
            bindings: { column: `input.${id}` },
          },
        ],
      })),
    },
  );
  const { effectiveRoutes, diagnostics } = resolveEffectiveRoutes(
    model,
    buildDeliveryRoutes(model),
  );
  expect(diagnostics).toEqual([]);
  expect(effectiveRoutes.map((r) => r.id).sort()).toEqual(
    [
      `route.create.${publisher}`,
      `route.create.${catalogIds.chapter}`,
      `route.read.${publisher}`,
      `route.update.${publisher}`,
    ].sort(),
  );
  const reads = effectiveRoutes.find((r) => r.method === 'GET')!;
  expect(reads.operationUses).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        storyId: publish.id,
        stepId: 'release',
        actorRef: admin,
        scope: 'own',
        dependency: 'strong-etag',
      }),
      ...['first', 'second'].map((sceneId) =>
        expect.objectContaining({
          sceneId,
          stepId: 'intro',
          scope: 'public',
          targetRef: `preview/input.${sceneId}`,
        }),
      ),
    ]),
  );
});
