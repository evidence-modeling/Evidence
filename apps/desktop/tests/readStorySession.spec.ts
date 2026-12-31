import { it, expect } from 'vitest';
import {
  buildDeliveryRoutes,
  resolveEffectiveRoutes,
} from '@evidence/api/delivery';
import { storySources } from '@evidence/model-core';
import { createModelSession } from '@evidence/model-session';
import {
  createPaymentStory,
  createProcurementModel,
} from '@evidence/model-core/testing';

it('maintains an explicit query index in one undo step and respects an authored role restriction', () => {
  const document = createProcurementModel();
  const story = createPaymentStory();
  const step = story.steps[0]!;
  const session = createModelSession({ document });
  session.dispatch({
    operator: 'upsert_stories',
    input: { stories: [{ kind: 'fulfillment', story }] },
  });
  const before = session.getDocument();
  expect(before.readStories).toEqual([]);
  session.dispatch({
    operator: 'upsert_stories',
    input: {
      storySources: {
        upsert: [
          {
            type: 'story',
            id: 'payment-read',
            title: '核对付款',
            contextRef: story.primaryContextRef,
            inputs: {},
            prerequisites: [{ storyId: story.id }],
            scenes: [
              {
                id: 'main',
                title: '核对付款',
                steps: [
                  {
                    kind: 'operation',
                    id: 'read',
                    operation: { action: 'read', cardinality: 'one' },
                    targetRef: `${story.id}#${step.id}`,
                    activity: '核对协议',
                    objectRef: step.workObjectRef,
                    actorRef: step.actorRef,
                    scope: 'authorized',
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  });
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  expect(session.redo()).toBe(true);
  const read = session.getDocument().readStories[0]!;
  const deniedActorRefs = [story.steps[1]!.actorRef];
  const authored = {
    ...read,
    steps: [{ ...read.steps[0]!, deniedActorRefs }],
  };
  session.dispatch({
    operator: 'upsert_stories',
    input: { stories: [{ kind: 'read', story: authored }] },
  });
  session.dispatch({
    operator: 'upsert_stories',
    input: {
      stories: [
        { kind: 'fulfillment', story: { ...story, title: '修订付款流程' } },
      ],
    },
  });
  const edited = session.getDocument();
  expect(edited.readStories).toContainEqual(authored);
  expect(storySources(edited).fulfillmentStories).toContainEqual(
    expect.objectContaining({
      id: read.id,
      steps: [expect.objectContaining({ deniedActorRefs })],
    }),
  );
  const projection = resolveEffectiveRoutes(
    edited,
    buildDeliveryRoutes(edited),
  );
  expect(projection.diagnostics).toEqual([]);
  expect(
    projection.effectiveRoutes.find(
      (r) => r.id === `route.read.${step.workObjectRef}`,
    ),
  ).toMatchObject({
    allowedPartyRoleRefs: [step.actorRef],
    activatedByStories: [read.id],
  });
  session.dispatch({
    operator: 'delete_stories',
    input: { storyIds: [read.id] },
  });
  expect(session.getDocument().readStories.some((s) => s.id === read.id)).toBe(
    false,
  );
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toEqual(edited);
});
