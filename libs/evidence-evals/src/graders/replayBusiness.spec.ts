import {
  createCatalogModel,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
  evidenceScene,
} from '@evidence/model-core/testing';
import type { Story } from '@evidence/schema';
import { expect, it } from 'vitest';
import { businessReplays, simulationIssues } from './businessReplay.js';
import { replayBusiness } from './replayBusiness.js';

it('grades only the selected occurrence, including an omitted inherited request', () => {
  const { model } = createFinanceReplayFixture('installments');
  const selection = { rootId: 'remainder', through: 'payment#request' };
  expect(replayBusiness(model, selection)).toMatchObject([
    {
      storyId: 'remainder',
      status: 'passed',
      results: [
        { instanceId: 'remainder/payment#sign', result: { id: 'order-one' } },
        {
          instanceId: 'remainder/payment#request',
          operation: 'create',
          objectKind: 'evidence',
          objectRef: expect.any(String),
          template: 'payment',
          parentInstanceIds: ['order-one'],
          result: { id: 'payment-one' },
        },
      ],
    },
  ]);
  expect(
    replayBusiness(model, { ...selection, omit: [selection.through] }),
  ).toMatchObject([
    {
      status: 'incomplete',
      gaps: [{ code: 'missing_evidence', stepId: 'payment#request' }],
    },
  ]);
  expect(() => replayBusiness(model, { rootId: 'unknown' })).toThrow(
    'FLOW_NOT_FOUND',
  );
});

it('distinguishes a wrong observed value, a missing input and narration from a passing run', () => {
  const document = createRehearsablePaymentModel();
  const story = document.stories[0]!;
  story.provenance = 'simulation';
  const sign = evidenceScene(story).steps[0]!;
  expect(businessReplays(document)[0]?.status).toBe('passed');
  sign.values.total_minor_units = 999;
  expect(businessReplays(document)[0]?.status).toBe('failed');
  delete sign.values.quantity;
  expect(businessReplays(document)[0]?.status).toBe('incomplete');
  document.stories = [
    {
      type: 'story',
      id: 'visit',
      title: '沟通',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'main',
          title: '线下',
          steps: [{ kind: 'narrative', id: 'talk', text: '线下沟通' }],
        },
      ],
    },
  ];
  expect(businessReplays(document)).toMatchObject([
    { status: 'narrative_only', steps: [] },
  ]);
  expect(simulationIssues(document)).toContainEqual(
    expect.stringContaining('narrative_only'),
  );
});

it('keeps repeated calls distinct, and a broken later call cannot obscure a selected prefix', () => {
  const document = createCatalogModel();
  const template = document.stories[0]!;
  template.scenes[0]!.steps = template.scenes[0]!.steps.slice(0, 1);
  const root: Story = {
    type: 'story',
    id: 'root',
    title: '两次出版',
    inputs: {},
    provenance: 'simulation',
    scenes: [
      {
        id: 'main',
        title: '出版',
        steps: ['first', 'second'].map((id) => ({
          kind: 'reference',
          id,
          storyRef: template.id,
          bindings: {},
        })),
      },
    ],
  };
  document.stories.push(root);
  expect(replayBusiness(document)).toMatchObject([
    {
      status: 'passed',
      results: [
        {
          template: 'publish',
          sourceStepId: 'new',
          instanceId: 'root/first#new',
          operation: 'create',
          objectKind: 'resource',
          objectRef: expect.any(String),
        },
        {
          template: 'publish',
          sourceStepId: 'new',
          instanceId: 'root/second#new',
        },
      ],
    },
  ]);
  expect(() =>
    replayBusiness(document, { rootId: 'root', through: 'new' }),
  ).toThrow('STEP_NOT_FOUND');
  expect(
    replayBusiness(document, { rootId: 'root', through: 'root/first#new' })[0]
      ?.results,
  ).toMatchObject([{ instanceId: 'root/first#new' }]);
  root.scenes[0]!.steps.push({
    kind: 'reference',
    id: 'broken',
    storyRef: 'unknown',
    bindings: {},
  });
  expect(replayBusiness(document)[0]?.status).toBe('incomplete');
  expect(
    replayBusiness(document, { rootId: 'root', through: 'first#new' }),
  ).toMatchObject([
    {
      status: 'passed',
      results: [{ instanceId: 'root/first#new' }],
    },
  ]);
});
