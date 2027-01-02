import { evidenceScene } from '@evidence/model-core/testing';
import { createModelSession } from '@evidence/model-session';
import {
  identities,
  model,
  promotion,
} from '../../tests/support/domainRoutesFixtures.js';
import { buildDeliveryRoutes } from './routes.js';
import { resolveEffectiveRoutes } from './storyRouteActivation.js';
import { bindStoryFlowsToRoutes } from './storyBinding.js';

it('renames a domain party and keeps authored captures, inherited bindings and story-bound route IDs together', () => {
  const document = model();
  const subscriber = document.entities.find(
    ({ key }) => key === 'party.author',
  )!;
  Object.assign(subscriber, {
    access: [
      {
        operation: 'list',
        scope: 'authorized',
        roleRefs: [identities['role.promoter']!],
      },
    ],
    key: 'party.subscriber',
    name: 'Subscriber',
    label: '订阅者',
  });
  promotion(document, subscriber.id);
  const capture = { stepRef: 'register', jsonpath: '$.account_number' };
  const asOf = '2026-01-01T00:00:00Z';
  const actorRef = identities['role.promoter']!;
  const brief = {
    id: 'brief',
    sequence: 1,
    activity: '征询',
    kind: 'operation' as const,
    operation: { action: 'create' as const },
    objectRef: identities['rfp.promotion']!,
    asOf,
    actorRef,
    basedOn: ['register'],
    values: { expired_at: '2026-01-02T00:00:00Z' },
    pathParameters: { subscriberId: capture },
  };
  document.stories = [
    {
      type: 'story',
      id: 'main',
      kind: 'primary',
      contextRef: identities['a-channel']!,
      inputs: {},
      title: '签约',
      fixtures: [
        {
          id: 'register',
          objectRef: subscriber.id,
          values: {},
        },
        {
          id: 'column',
          objectRef: identities['thing.column']!,
          values: {},
          pathParameters: { subscriberId: capture },
        },
      ],
      scenes: [{ id: 'main', title: '签约', steps: [brief] }],
    },
    {
      type: 'story',
      id: 'retry',
      kind: 'primary',
      contextRef: identities['a-channel']!,
      inputs: {},
      title: '再次征询',
      prerequisites: [{ storyId: 'main', stepId: brief.id }],
      scenes: [
        {
          id: 'main',
          title: '再次征询',
          steps: [
            {
              ...brief,
              id: 'retry',
              basedOn: ['main#brief'],
              pathParameters: {
                subscriberId: { ...capture, stepRef: 'main#register' },
              },
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      inputs: {},
      id: 'read.subscribers',
      title: '查阅订阅者',
      origin: 'authored',
      contextRef: identities.domain!,
      scenes: [
        {
          id: 'main',
          title: '查阅订阅者',
          steps: [
            {
              id: 'list',
              sequence: 1,
              readKind: 'top_level_collection',
              activity: 'list',
              kind: 'operation',
              operation: { action: 'read', cardinality: 'many' },
              scope: 'authorized',
              objectRef: subscriber.id,
              actorRef,
            },
          ],
        },
      ],
    },
  ];
  const session = createModelSession({ document });
  const before = buildDeliveryRoutes(document);
  const detail = before.find(
    (route) => route.id === `route.read.${subscriber.id}`,
  )!;
  const list = before.find(
    (route) =>
      route.entityRef === subscriber.id &&
      route.collectionRel === 'ev:subscribers',
  )!;
  expect(detail.path).toBe('/subscribers/{subscriberId}');
  expect(before.find(({ purpose }) => purpose === 'open')?.path).toBe(
    '/subscribers/{subscriberId}/promotion',
  );
  const { document: renamed } = session.dispatch({
    operator: 'upsert_entities',
    input: {
      entities: [
        { ref: subscriber.id, key: 'party.user', label: '用户', name: 'User' },
      ],
    },
  });
  const routes = buildDeliveryRoutes(renamed);
  expect(routes.find(({ id }) => id === detail.id)).toMatchObject({
    path: '/users/{userId}',
    operationId: 'readPartyUser',
  });
  expect(routes.find(({ purpose }) => purpose === 'open')?.path).toBe(
    '/users/{userId}/promotion',
  );
  const selected = resolveEffectiveRoutes(renamed, routes);
  expect(selected.diagnostics).toEqual([]);
  expect(
    selected.effectiveRoutes.find(({ id }) => id === list.id)?.collectionRel,
  ).toBe('ev:users');
  const [main, retry] = renamed.stories;
  expect(main!.fixtures![1]!.pathParameters).toEqual({ userId: capture });
  expect(evidenceScene(main!).steps[0]!.pathParameters).toEqual({
    userId: capture,
  });
  expect(evidenceScene(retry!).steps[0]!.pathParameters).toEqual({
    userId: { ...capture, stepRef: 'main#register' },
  });
  const flows = bindStoryFlowsToRoutes(renamed, routes);
  expect(flows[1]!.fixtures.every(({ origin }) => origin !== 'local')).toBe(
    true,
  );
  for (const flow of flows)
    for (const call of flow.steps)
      expect(call.route, call.bindingError).not.toBeNull();
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toEqual(document);
  expect(session.redo()).toBe(true);
  expect(session.getDocument()).toEqual(renamed);
});
