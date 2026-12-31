import { expect, it } from 'vitest';
import { createAcceptanceModel } from '../testing/acceptance.js';
import { buildDeliveryRoutes } from './routes.js';
import { resolveEffectiveRoutes } from './storyRouteActivation.js';
import {
  createCatalogModel,
  catalogIds,
  issueScene,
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
      .map((use) => [use.businessStoryId, use.sceneId, use.storyId]),
  ).toEqual([
    ['twice', 'first', source!.id],
    ['twice', 'second', source!.id],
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
    .filter((u) => u.businessStoryId === 'twice');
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
    issueScene(model.stories[0]!)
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
