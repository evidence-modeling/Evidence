import {
  applyStoryCatalog,
  createDomainGraph,
  previewJourneyStep,
  projectModelStories,
  storyCatalog,
  storySources,
} from '@evidence/model-core';
import {
  catalogIds,
  createCatalogModel,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import {
  buildDeterministicWhatIfTriggers,
  createWhatIfScenario,
} from '@evidence/fulfillment';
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
  const helper = model.storyCatalog!.generated[0]!;
  expect(() =>
    simulateSourceStory(root, model, helper, `${helper}#request`),
  ).toThrow('FLOW_NOT_FOUND');
  expect(() => simulateStory(root, model, helper, `${helper}#request`)).toThrow(
    'FLOW_NOT_FOUND',
  );
  const step = 'second#request';
  const reader = new StoryReader(model, root);
  const target = reader.scenario('pair', step);
  const branch = createWhatIfScenario(
    reader.index.graph,
    target.flow,
    target.step,
  );
  const replay = (ref: string, paid: number) =>
    branch.apply({
      replay: {
        stepRef: ref,
        through: ref,
        values: { paid_minor_units: paid },
      },
    });
  expect(() => replay('first#confirm', 200)).toThrow('must follow');
  expect(replay('second#confirm', 200).requestState).toBe('completed');
  expect(replay('second#confirm', 199).requestState).toBe('open');
  const { triggers } = simulateStory(root, model, 'pair', step);
  expect(triggers).toContainEqual(
    expect.objectContaining({ id: 'missing_evidence', stepRef: step }),
  );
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

it('replays a confirmation with its bound resource created after the request, without leaking the trial', () => {
  const model = createRehearsablePaymentModel();
  const catalog = createCatalogModel();
  model.entities.push(...catalog.entities);
  model.relationships.push(...catalog.relationships);
  const [publish] = storyCatalog(storySources(catalog));
  const [payment] = storyCatalog(storySources(model));
  const [sign, request, confirm] = payment!.scenes[0]!.steps;
  if (confirm?.kind !== 'operation') throw Error('Expected a confirmation');
  model.relationships.push({
    type: 'relationship',
    kind: 'references',
    id: 'confirmation-account',
    label: '账户',
    sourceRef: confirm.objectRef,
    targetRef: catalogIds.publisher,
  });
  applyStoryCatalog(model, [
    publish!,
    {
      type: 'story',
      id: 'mixed',
      title: '付款',
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: '确认',
          steps: [
            sign!,
            request!,
            {
              kind: 'reference',
              id: 'account',
              storyRef: 'publish',
              bindings: {},
            },
            { ...confirm, uses: { account: 'account#release' } },
          ],
        },
      ],
    },
  ]);
  const reader = new StoryReader(model);
  const { flow, step } = reader.scenario('mixed', 'request#request');
  const scenario = createWhatIfScenario(reader.index.graph, flow, step);
  const replay = (paid: number) =>
    scenario.apply({
      replay: {
        through: 'confirm#confirm',
        stepRef: 'confirm#confirm',
        values: { paid_minor_units: paid },
      },
    });
  expect(replay(200)).toMatchObject({
    requestState: 'completed',
    attempts: [{ ok: true }],
  });
  expect(replay(199).requestState).toBe('open');
  expect(scenario.apply().requestState).toBe('open');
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
        const detail = reader.step(flow.flowId, step.ref);
        expect(detail.preview).toEqual(previewJourneyStep(model, flow, step));
        expect(
          detail.triggers.filter((t) => t.category !== 'missing_evidence'),
        ).toEqual(buildDeterministicWhatIfTriggers(graph, flow, step));
        if (flow.source === 'structural')
          expect(
            detail.triggers.some((t) => t.category === 'missing_evidence'),
          ).toBe(false);
      }
    }
    expect(() => reader.step(first.flowId, 'missing')).toThrow(
      'STEP_NOT_FOUND',
    );
    expect(() => reader.step('missing', 'missing')).toThrow('STEP_NOT_FOUND');
  }
});
