import { it, expect } from 'vitest';
import {
  buildDeliveryRoutes,
  resolveEffectiveRoutes,
} from '@evidence/api/delivery';
import { authoredStories } from '@evidence/model-core';
import {
  storyExecutionIndex,
  createPaymentSource,
  issueScene,
  createProcurementModel,
} from '@evidence/model-core/testing';
import { createModelSession } from '@evidence/model-session';

it('maintains an explicit query index in one undo step and respects an authored role restriction', () => {
  const document = createProcurementModel();
  const story = createPaymentSource();
  const { steps } = issueScene(story);
  const step = steps[0]!;
  const session = createModelSession({ document });
  session.dispatch({
    operator: 'upsert_stories',
    input: {
      storySources: {
        upsert: [story],
      },
    },
  });
  const before = session.getDocument();
  expect(storyExecutionIndex(before).readStories).toEqual([]);
  session.dispatch({
    operator: 'upsert_stories',
    input: {
      storySources: {
        upsert: [
          {
            type: 'story',
            id: 'payment-read',
            title: '核对付款',
            contextRef: story.contextRef,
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
                    objectRef: step.objectRef,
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
  const read = storyExecutionIndex(session.getDocument()).readStories[0]!;
  const deniedActorRefs = [steps[1]!.actorRef];
  const sources = authoredStories(session.getDocument());
  const authored = sources.find((s) => s.id === read.id)!;
  const first = authored.scenes[0]!.steps[0]!;
  if (first.kind !== 'operation') throw Error('Missing query');
  first.deniedActorRefs = deniedActorRefs;
  session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [authored] } },
  });
  session.dispatch({
    operator: 'upsert_stories',
    input: {
      storySources: {
        upsert: [
          { ...sources.find((s) => s.id === story.id)!, title: '修订付款流程' },
        ],
      },
    },
  });
  const edited = session.getDocument();
  expect(authoredStories(edited)).toContainEqual(authored);
  expect(storyExecutionIndex(edited).sources.fulfillmentStories).toContainEqual(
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
      (r) => r.id === `route.read.${step.objectRef}`,
    ),
  ).toMatchObject({
    allowedPartyRoleRefs: [step.actorRef],
    activatedByStories: [read.id],
  });
  session.dispatch({
    operator: 'delete_stories',
    input: { storyIds: [read.id] },
  });
  expect(storyExecutionIndex(session.getDocument()).readStories).toEqual([]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toEqual(edited);
});
