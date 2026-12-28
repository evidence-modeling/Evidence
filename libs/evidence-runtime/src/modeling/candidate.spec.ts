import type { AuthoringPlan } from '@evidence/model-core/change-plan';
import {
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import type { DomainJourneyAST, DomainStoryAST } from '@evidence/schema';
import { expect, it } from 'vitest';
import { rehearseCandidate } from './candidate.js';

const base = { revision: 1, digest: 'a'.repeat(64) };
const origin = { kind: 'eml', line: 1, column: 1 } as const;

function planFor(
  stories: DomainStoryAST[],
  journey?: DomainJourneyAST,
): AuthoringPlan {
  const commands: AuthoringPlan['commands'] = stories.map((story) => ({
    command: { op: 'story', story },
    origin,
  }));
  const affectedFlows = stories.map(({ id }) => id);
  if (journey) {
    commands.push({ command: { op: 'journey', journey }, origin });
    affectedFlows.push(journey.id);
  }
  return {
    base,
    commands,
    reads: [],
    writes: affectedFlows,
    affectedFlows,
    requiredDecisions: [],
  };
}

function accountingFixture() {
  const { model, payment } = createFinanceReplayFixture('shared');
  const caller = model.stories.find(({ id }) => id === 'caller')!;
  const slot = model.entities.find(
    ({ id }) => id === caller.steps[0]!.workObjectRef,
  )!;
  if (slot.category !== 'role')
    throw new Error('Expected the finance evidence role');
  const context = 'e46db8a0-bbfc-402a-a68d-790d92d83153';
  model.entities.push({
    type: 'entity',
    category: 'context',
    kind: 'pre_contract',
    id: context,
    key: 'context.handoff-review',
    label: 'Handoff review',
    name: 'Handoff review',
  });
  model.manifest.entryContextRefs.push(context);
  slot.contextRef = caller.primaryContextRef = context;
  model.relationships.push({
    type: 'relationship',
    id: 'relation.seller-plays-seller',
    kind: 'plays_role',
    sourceRef: model.entities.find(({ key }) => key === 'party.seller-sales')!
      .id,
    targetRef: payment.steps[1]!.actorRef,
    label: '扮演销售方',
  });
  const before = structuredClone({
    ...model,
    stories: model.stories.filter((story) => story !== caller),
    journeys: [],
  });
  return { before, model, caller, journey: model.journeys[0]! };
}

it.each(['root', 'nested'])(
  'rehearses an all-slot %s caller only through its bound journey',
  (position) => {
    const { before, model, caller, journey } = accountingFixture();
    const stories = [caller];
    if (position === 'nested') {
      // Finance itself returns concrete evidence, but its prerequisite makes
      // another call and contributes no authored step to the expanded journey.
      const nested = { ...caller, id: 'nested-caller', title: '复核原件' };
      const finance = model.stories.find(({ id }) => id === 'finance')!;
      finance.prerequisites = [{ storyId: nested.id }];
      finance.steps[0]!.basedOn = [`${nested.id}#${nested.steps[0]!.id}`];
      journey.roleBindings.push({
        slotStepRef: `${nested.id}#${nested.steps[0]!.id}`,
        providerStoryId: 'left',
        returnStepId: 'forward',
        inputBindings: {},
      });
      model.stories.push(nested);
      stories.push(finance, nested);
    }

    expect(
      rehearseCandidate(
        before,
        model,
        planFor(stories, journey),
        base,
        'preview',
      ),
    ).toEqual({
      rehearsals: [
        expect.objectContaining({
          kind: 'journey',
          title: journey.title,
          passed: true,
          gaps: [],
        }),
      ],
      diagnostics: [],
      questions: [],
    });
  },
);

it.each([
  { prior: 'new', introduced: true },
  { prior: 'bound', introduced: true },
  { prior: 'unbound', introduced: false },
])(
  'does not cover a $prior slot caller with a journey through only its first slot',
  ({ prior, introduced }) => {
    const { before, model, caller, journey } = accountingFixture();
    const baseline = prior === 'bound' ? structuredClone(model) : before;
    const first = caller.steps[0]!;
    const secondId = 'second-slot';
    caller.steps.push({ ...first, id: secondId, sequence: 2 });
    if (prior === 'unbound') baseline.stories.push(structuredClone(caller));

    const payment = model.stories.find(({ id }) => id === 'payment')!;
    const sign = payment.steps[0]!;
    const wrapper: DomainStoryAST = {
      ...payment,
      id: 'review',
      title: '复核委托',
      prerequisites: [{ storyId: caller.id }],
      steps: [
        {
          ...sign,
          id: secondId,
          asOf: first.asOf,
          values: { ...sign.values, id: 'order-review' },
        },
      ],
    };
    model.stories.push(wrapper);
    journey.rootStoryId = wrapper.id;
    journey.prerequisiteBindings.push({
      targetRef: caller.id,
      stepId: first.id,
    });
    journey.roleBindings[0]!.slotStepRef = `${caller.id}#${first.id}`;

    const result = rehearseCandidate(
      baseline,
      model,
      planFor([caller, wrapper], journey),
      base,
      'preview',
    );
    expect(result.rehearsals).toMatchObject([
      {
        kind: 'story',
        title: caller.title,
        passed: false,
        gaps: [{ code: 'unbound_story', introduced }],
      },
      { kind: 'journey', title: journey.title, passed: true, gaps: [] },
    ]);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(
      introduced ? ['rehearsal.unbound_story'] : [],
    );
    expect(result.questions).toEqual([]);
  },
);

it.each([true, false])(
  'reports loss of a fragment example only without an alternative (alternative: %s)',
  (alternative) => {
    const { model, caller, journey } = accountingFixture();
    const remaining = alternative
      ? [{ ...journey, id: 'other-accounting' }]
      : [];
    model.journeys.push(...remaining);
    const result = rehearseCandidate(
      model,
      { ...model, journeys: remaining },
      {
        ...planFor([], journey),
        commands: [
          {
            command: { op: 'remove', kind: 'journey', ref: journey.id },
            origin,
          },
        ],
      },
      base,
      'preview',
    );
    if (alternative) {
      expect(result).toEqual({
        rehearsals: [],
        diagnostics: [],
        questions: [],
      });
    } else {
      expect(result.rehearsals).toMatchObject([
        {
          kind: 'story',
          title: caller.title,
          passed: false,
          gaps: [{ code: 'unbound_story', introduced: true }],
        },
      ]);
      expect(result.diagnostics.map(({ code }) => code)).toEqual([
        'rehearsal.unbound_story',
      ]);
    }
  },
);

it('does not count an unavailable journey as coverage for a new slot caller', () => {
  const { model, caller, journey } = accountingFixture();
  journey.status = 'NEEDS_REBIND';
  const before = structuredClone(model);
  const newCaller = { ...caller, id: 'replacement', title: '新委托' };
  model.stories.push(newCaller);
  journey.rootStoryId = newCaller.id;
  for (const binding of journey.roleBindings)
    binding.slotStepRef = binding.slotStepRef.replace(
      `${caller.id}#`,
      `${newCaller.id}#`,
    );
  const result = rehearseCandidate(
    before,
    model,
    planFor([newCaller], journey),
    base,
    'preview',
  );
  expect(result.rehearsals).toMatchObject([
    { kind: 'story', gaps: [{ code: 'unbound_story', introduced: true }] },
    {
      kind: 'journey',
      gaps: [{ code: 'unavailable_journey', introduced: false }],
    },
  ]);
  expect(result.diagnostics).toMatchObject([
    { code: 'rehearsal.unbound_story' },
  ]);
});

it('still reports an all-slot story without a bound journey', () => {
  const { before, model, caller } = accountingFixture();
  model.journeys = [];
  expect(
    rehearseCandidate(before, model, planFor([caller]), base, 'preview'),
  ).toMatchObject({
    rehearsals: [
      {
        kind: 'story',
        title: caller.title,
        passed: false,
        gaps: [{ code: 'unbound_story', introduced: true }],
      },
    ],
  });
});

it.each([
  { quantity: 2, introduced: false },
  { quantity: 3, introduced: true },
])(
  'compares identical rejection text by rule when quantity is $quantity',
  ({ quantity, introduced }) => {
    const before = createRehearsablePaymentModel();
    const payment = before.stories[0]!;
    const sign = payment.steps[0]!;
    const description = '数量不符合签约条件。';
    sign.expect = { '$.code': 'some-other-code' };
    payment.steps = [sign];
    for (const excluded of [2, 3]) {
      before.rules.push({
        type: 'rule',
        id: `rule.excludes-quantity-${excluded}`,
        kind: 'eligibility',
        label: `排除数量 ${excluded}`,
        description,
        contextRef: payment.primaryContextRef,
        trigger: { event: 'before_emit', subjectRef: sign.workObjectRef },
        bindings: { contract: { ref: sign.workObjectRef } },
        expression: `contract.quantity != ${excluded}`,
        resultType: 'bool',
      });
    }
    const story = {
      ...payment,
      title: '复核签约',
      steps: [{ ...sign, values: { ...sign.values, quantity } }],
    };
    const candidate = { ...before, stories: [story] };
    const result = rehearseCandidate(
      before,
      candidate,
      planFor([story]),
      base,
      'preview',
    );
    expect(result.rehearsals).toEqual([
      {
        kind: 'story',
        title: story.title,
        passed: false,
        compiledCount: 0,
        totalCount: 1,
        gaps: [
          {
            code: 'execution_failed',
            message: `HTTP 422。${description}`,
            stepId: sign.id,
            introduced,
          },
          {
            code: 'execution_failed',
            message: '$.code 与填写的预期值不一致。',
            stepId: sign.id,
            introduced: false,
          },
        ],
      },
    ]);
    expect(result.diagnostics.map(({ message }) => message)).toEqual(
      introduced
        ? [`「${story.title}」步骤 ${sign.id}：HTTP 422。${description}`]
        : [],
    );
  },
);
