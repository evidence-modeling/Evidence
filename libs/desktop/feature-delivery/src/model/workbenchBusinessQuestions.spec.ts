import { expect, it } from 'vitest';
import { projectAcceptanceTests } from '@evidence/acceptance-compiler';
import {
  createRehearsablePaymentModel,
  issueScene,
} from '@evidence/model-core/testing';
import { createDomainGraph } from '@evidence/model-core';
import { liveDeliveryPreview } from '@evidence/desktop-testing/liveDelivery';
import { modelHealthFindings } from './modelHealthFindings';
import { deriveWorkbenchBusinessQuestions } from './workbenchBusinessQuestions';

it('keeps an unsigned trial as optional context, not a missing contract or discussion', () => {
  const model = createRehearsablePaymentModel();
  const channelRef = 'a9378e91-ef6a-5ca2-aeb2-803186217c93';
  const trialRef = '16270956-0b55-5d7a-a370-d9ecc7909901';
  model.entities.push(
    {
      type: 'entity',
      category: 'context',
      kind: 'pre_contract',
      id: channelRef,
      key: 'context.trial',
      label: '专栏选读',
      name: 'Trial Channel',
      rootRefs: [trialRef],
    },
    {
      type: 'entity',
      category: 'evidence',
      kind: 'proposal',
      id: trialRef,
      key: 'proposal.trial',
      label: '《试读文章》',
      name: 'Trial Article',
      contextRef: channelRef,
      subjectMatter: 'service',
    },
  );
  const graph = createDomainGraph(model);
  expect(
    deriveWorkbenchBusinessQuestions(graph).some(
      ({ entityId }) => entityId === trialRef,
    ),
  ).toBe(false);
  const findings = modelHealthFindings({
    graph,
    validation: { valid: true, issues: [] },
    analysis: null,
    sensorIssues: [],
    sync: null,
    acceptance: null,
  });
  expect(
    findings.filter(({ entityId }) => entityId === trialRef),
  ).toMatchObject([
    {
      id: `unsigned_channel_offer:${trialRef}`,
      blocking: false,
      healthSeverity: 'notice',
      repair: 'inquiry',
      label: expect.stringContaining('不要求签约'),
    },
  ]);
});

it('EX12 keeps actual rehearsal inputs in preflight with their exact step and field, not in discussions', () => {
  const model = createRehearsablePaymentModel();
  const story = model.stories[0]!;
  const step = issueScene(story).steps[1]!;
  const fieldName = 'requested_minor_units';
  const original = step.values[fieldName];
  const questions = deriveWorkbenchBusinessQuestions(createDomainGraph(model));
  delete step.values[fieldName];
  const current = () => {
    const graph = createDomainGraph(model);
    const { storyReadiness } = projectAcceptanceTests(
      model,
      undefined,
      story.id,
      undefined,
      { isolatePrefixes: true },
    );
    expect(deriveWorkbenchBusinessQuestions(graph).map(({ id }) => id)).toEqual(
      questions.map(({ id }) => id),
    );
    return modelHealthFindings({
      graph,
      validation: { valid: true, issues: [] },
      sensorIssues: [],
      sync: null,
      acceptance: null,
      analysis: { ...liveDeliveryPreview(), storyReadiness },
    });
  };
  const id = `${story.id}-${step.sequence}-missing_required_input-${fieldName}`;
  expect(current()).toContainEqual(
    expect.objectContaining({
      id,
      blocking: true,
      category: 'example',
      repair: 'example',
      entityId: step.objectRef,
      story: expect.objectContaining({
        flowId: story.id,
        stepRef: `${story.id}#${step.id}`,
        fieldName,
      }),
    }),
  );
  step.values[fieldName] = original!;
  expect(current().some((item) => item.id === id)).toBe(false);
});
