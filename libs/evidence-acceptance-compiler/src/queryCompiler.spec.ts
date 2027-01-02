import { workspaceConfigSchema } from '@evidence/delivery-contracts';
import { expect, it } from 'vitest';
import { buildDelivery } from '@evidence/api';
import { createAcceptanceModel } from '@evidence/api/testing';
import { evidenceScene } from '@evidence/model-core/testing';
import { projectAcceptanceTests } from './projectSuite.js';

it('trims and aliases the prefix and derives conditional and denied GET probes', () => {
  const model = createAcceptanceModel();
  const story = model.stories.find(({ id }) => id === 'read.payment')!;
  const { steps } = evidenceScene(
    model.stories.find(({ id }) => id === 'payment')!,
  );
  const scene = story.scenes[0]!;
  const step = scene.steps.find(
    (s) =>
      'readKind' in s &&
      s.readKind === 'canonical_detail' &&
      s.objectRef === steps[0]!.objectRef,
  )!;
  if (!('scope' in step)) throw Error('Missing agreement query');
  const denied = steps
    .map((s) => s.actorRef)
    .find((id) => id !== step.actorRef)!;
  story.prerequisites = [
    { storyId: 'payment', stepId: 'signed', alias: 'order' },
  ];
  scene.steps = [
    {
      ...step,
      sequence: 1,
      id: 'check',
      targetRef: 'order#signed',
      deniedActorRefs: [denied],
      expect: { '$.id': 'agreement-001' },
    },
  ];
  const config = workspaceConfigSchema.parse({
    delivery: {
      cache: { etag: 'all-get' },
      auth: { publicReadContexts: [story.contextRef!] },
    },
    acceptance: { clockHeader: null },
  });
  const delivery = buildDelivery(model, config.delivery);
  const project = (storyId?: string) =>
    projectAcceptanceTests(model, delivery.routes, storyId, delivery.openapi, {
      delivery,
      includeDerivedNegative: true,
      execution: { auth: config.delivery.auth, acceptance: config.acceptance },
    });
  expect(project().skippedDerivations).toContainEqual(
    expect.objectContaining({
      rule: 'state.deadline_expired',
      sourceFlowId: 'payment',
      sourceStepRef: 'payment#confirmed',
    }),
  );
  const { flows, examples, skippedDerivations } = project(story.id);
  expect(skippedDerivations).toBeUndefined();
  expect(
    flows.filter(({ origin }) => origin === 'authored').map(({ id }) => id),
  ).toEqual([story.id]);
  const positive = flows.find((f) => f.id === story.id)!;
  expect(positive.steps.map((s) => s.route.method)).toEqual(['POST', 'GET']);
  expect(positive.steps.at(-1)!.route.requiresAuth).toBe(true);
  expect(positive.steps[0]!.ref).toMatch(/^order#/);
  const prefix = positive.steps[0]!;
  expect(examples.get(prefix.exampleRef!)).toMatchObject({
    origin: { storyId: 'payment', stepRef: 'signed' },
    value: { id: prefix.generatedId },
  });
  expect(positive.steps.at(-1)).not.toHaveProperty('exampleRef');
  expect(
    flows.find((flow) => flow.derivation?.rule === 'auth.forbidden_role')!
      .steps[0]!.exampleRef,
  ).toEqual(prefix.exampleRef);
  expect(positive.steps.at(-1)).toMatchObject({
    status: 200,
    assertions: { '$.id': 'agreement-001' },
    actingRoleRef: step.actorRef,
  });
  expect(flows.map((f) => f.steps.at(-1))).toContainEqual(
    expect.objectContaining({
      actingRoleRef: denied,
      status: 403,
      assertions: {
        '$.status': 403,
        '$.code': 'role.forbidden',
        '$.type': 'https://evidence.local/problems/role.forbidden',
      },
    }),
  );
  const conditional = flows
    .flatMap(({ steps }) => steps)
    .find(({ status }) => status === 304);
  expect(conditional?.assertions).toEqual({});
});

it('carries the selected aliased prefix through a second read declared before its providers', () => {
  const model = createAcceptanceModel();
  const first = model.stories.find(({ id }) => id === 'read.payment')!;
  const scene = first.scenes[0]!;
  const detail = scene.steps[0]!;
  if (detail.kind !== 'operation' || !('targetRef' in detail))
    throw Error('Missing agreement detail');
  first.prerequisites = [
    { storyId: 'payment', stepId: 'signed', alias: 'order' },
  ];
  scene.steps = [{ ...detail, targetRef: 'order#signed' }];
  model.stories.unshift({
    ...first,
    id: 'verify-agreement',
    prerequisites: [{ storyId: first.id, alias: 'prior' }],
    scenes: [
      {
        ...scene,
        steps: [{ ...detail, id: 'verify', targetRef: `prior#${detail.id}` }],
      },
    ],
  });
  const project = (id?: string) =>
    projectAcceptanceTests(model, undefined, id, undefined, {
      includeDerivedNegative: false,
    });
  const full = project();
  const scoped = project('verify-agreement');
  expect(scoped.flows.map(({ id }) => id)).toEqual(['verify-agreement']);
  const { steps } = scoped.flows[0]!;
  expect(steps).toEqual(
    full.flows.find(({ id }) => id === 'verify-agreement')!.steps,
  );
  expect(
    steps.map(({ ref, route, status }) => [ref, route.method, status]),
  ).toEqual([
    ['prior.order#signed', 'POST', 201],
    ['prior#agreement', 'GET', 200],
    ['verify-agreement#verify', 'GET', 200],
  ]);
  expect(steps[1]!.dependencies).toEqual(['prior.order#signed']);
  expect(steps[2]!.dependencies).toEqual(['prior#agreement']);
  for (const [index, provider] of steps.slice(0, 2).entries()) {
    const [capture] = Object.values(steps[index + 1]!.parameters);
    expect(provider.captures[capture!]).toBe('$.id');
  }
});
