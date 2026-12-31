import {
  applyStoryCatalog,
  createDomainGraph,
  previewJourneyStep,
  projectModelStories,
  storyCatalog,
  storySources,
} from '@evidence/model-core';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import { buildDeterministicWhatIfTriggers } from '@evidence/fulfillment';
import { StoryReader } from './storyService.js';
import { expect, it } from 'vitest';
import { resolve } from 'node:path';
import { readWorkspaceSnapshot } from './workspaces.js';
import {
  projectFlow,
  simulateSourceStory,
  simulateStory,
} from './simulation.js';
const root = resolve(
  import.meta.dirname,
  '../../evidence-model-core/tests/fixtures/regression/column-subscription',
);
it('replays the selected journey, preserving its authored business clock and facts after a what-if', async () => {
  const { document } = await readWorkspaceSnapshot(root);
  const original = structuredClone(document);
  const id = 'journey-subscribe-prepaid';
  const { flow } = projectFlow(root, document, id);
  expect(flow.journey).toBe(true);
  expect(flow.flowId).toBe(id);
  const request = flow.steps.find(
    (s) => s.entityKind === 'fulfillment_request' && s.asOf,
  );
  if (!request) throw Error('Fixture missing request');
  const { triggers } = simulateStory(root, document, id, request.ref);
  expect(triggers.length).toBeGreaterThan(0);
  const result = simulateStory(root, document, id, request.ref, triggers[0].id);
  expect(result.evaluation?.trigger.id).toBe(triggers[0].id);
  expect(document).toEqual(original);
  expect(
    new StoryReader(document).read(id).flow.steps.map(({ ref }) => ref),
  ).toEqual(flow.steps.map(({ ref }) => ref));
  expect(() => projectFlow(root, document, 'not-a-flow')).toThrow(
    'FLOW_NOT_FOUND',
  );
}, 15000);

it('simulates the selected invocation without promoting its private override to a root', () => {
  const model = createRehearsablePaymentModel();
  const [payment] = storyCatalog(storySources(model));
  applyStoryCatalog(model, [
    payment!,
    {
      type: 'story',
      id: 'pair',
      title: '两次付款',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'payments',
          title: '付款',
          steps: [
            {
              kind: 'reference',
              id: 'first',
              storyRef: 'payment',
              bindings: {},
            },
            {
              kind: 'reference',
              id: 'second',
              storyRef: 'payment',
              bindings: {},
              overrides: { label: '第二笔付款' },
            },
          ],
        },
      ],
    },
  ]);
  const helper = model.storyLayout!.generated[0]!;
  expect(() =>
    simulateSourceStory(
      root,
      model,
      helper,
      `${helper}#request`,
      undefined,
      true,
    ),
  ).toThrow('FLOW_NOT_FOUND');
  expect(() => simulateStory(root, model, helper, `${helper}#request`)).toThrow(
    'FLOW_NOT_FOUND',
  );
  const step = 'second#request';
  const { triggers } = simulateStory(root, model, 'pair', step);
  expect(triggers).toMatchObject([{ id: 'missing_evidence', stepRef: step }]);
  const { evaluation } = simulateSourceStory(
    root,
    model,
    'pair',
    step,
    'missing_evidence',
  );
  expect(evaluation).toMatchObject({
    passed: false,
    observation: 'simulation',
    status: 'incomplete',
    results: expect.arrayContaining([
      expect.objectContaining({ sceneId: 'first', stepId: 'request' }),
    ]),
    gaps: expect.arrayContaining([
      expect.objectContaining({
        code: 'missing_evidence',
        sceneId: 'second',
        stepId: 'request',
      }),
    ]),
  });
});

it('matches full projections for authored, journey and structural step details', async () => {
  const { document } = await readWorkspaceSnapshot(root);
  for (const model of [
    document,
    { ...document, stories: [], businessStories: [] },
  ]) {
    const { flows } = projectModelStories(model, { allFlows: true });
    expect(
      flows.some((flow) =>
        model.stories.length ? flow.journey : flow.source === 'structural',
      ),
    ).toBe(true);
    const first = flows[0];
    if (!first) throw Error('Fixture missing flow');
    const graph = createDomainGraph(model);
    const reader = new StoryReader(model);
    for (const flow of flows) {
      for (const step of flow.steps) {
        expect(reader.step(flow.flowId, step.ref)).toEqual({
          preview: previewJourneyStep(model, flow, step),
          triggers: buildDeterministicWhatIfTriggers(graph, flow, step),
        });
      }
    }
    expect(() => reader.step(first.flowId, 'missing')).toThrow(
      'STEP_NOT_FOUND',
    );
    expect(() => reader.step('missing', 'missing')).toThrow('STEP_NOT_FOUND');
  }
});
