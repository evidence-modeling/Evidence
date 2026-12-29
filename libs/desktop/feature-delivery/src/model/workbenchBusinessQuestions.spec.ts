import { expect, it } from 'vitest';
import { projectAcceptanceTests } from '@evidence/acceptance-compiler';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import {
  createDomainGraph,
  deriveBusinessQuestions,
  resolveStoryTraces,
} from '@evidence/model-core';
import { deriveWorkbenchBusinessQuestions } from './workbenchBusinessQuestions';

it('asks one neutral question about a terminal trial while keeping the full discussion unchanged', () => {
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
    },
  );
  const graph = createDomainGraph(model);
  const original = deriveBusinessQuestions(graph).find(
    ({ code, entityId }) =>
      code === 'unsigned_channel_offer' && entityId === trialRef,
  )!;
  const questions = deriveWorkbenchBusinessQuestions(graph, [], undefined);
  expect(questions.find(({ id }) => id === original.id)).toEqual({
    ...original,
    shortQuestion: '「《试读文章》」之后，双方怎么决定是否继续？',
  });
});

it('asks about the actual missing input, not the missing rehearsal clock, and retires it when filled', () => {
  const model = createRehearsablePaymentModel();
  const story = model.stories[0]!;
  const step = story.steps[1]!;
  const fieldName = 'requested_minor_units';
  const original = step.values[fieldName];
  delete step.values[fieldName];
  delete story.steps[0]!.asOf;
  const current = () => {
    const graph = createDomainGraph(model);
    return deriveWorkbenchBusinessQuestions(
      graph,
      resolveStoryTraces(model),
      projectAcceptanceTests(model, undefined, story.id, undefined, {
        isolatePrefixes: true,
      }).storyReadiness,
    ).filter(({ gap }) => gap !== undefined);
  };
  const question = current().find(({ gap }) => gap?.fieldName === fieldName);
  const field = createDomainGraph(model)
    .getEntity(step.workObjectRef)
    ?.attributes?.find(({ name }) => name === fieldName);
  expect(question).toMatchObject({
    shortQuestion: `实际业务中，「${field?.label}」由谁提供？`,
    title: '演练数据来源',
    question: expect.stringContaining('实际业务由谁或哪个环节提供'),
    entityId: step.workObjectRef,
    gap: {
      flowId: story.id,
      stepRef: `${story.id}#${step.id}`,
      fieldName,
      id: `${story.id}-${step.sequence}-missing_required_input-${fieldName}`,
    },
  });
  expect(current().some(({ gap }) => gap?.id.includes('missing_as_of'))).toBe(
    false,
  );

  story.title = '新的显示标题';
  expect(current().find(({ id }) => id === question?.id)?.fingerprint).toBe(
    question?.fingerprint,
  );
  step.values[fieldName] = original!;
  expect(current().some(({ id }) => id === question?.id)).toBe(false);
});
