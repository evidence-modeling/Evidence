import { expect, it } from 'vitest';
import { projectAcceptanceTests } from '@evidence/acceptance-compiler';
import { createRehearsablePaymentModel } from '@evidence/model-core/testing';
import { createDomainGraph, resolveStoryTraces } from '@evidence/model-core';
import { deriveWorkbenchBusinessQuestions } from './workbenchBusinessQuestions';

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
  expect(question).toMatchObject({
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
