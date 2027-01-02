import {
  createPaymentSource,
  evidenceScene,
  createProcurementModel,
} from '@evidence/model-core/testing';
import { expect, it } from 'vitest';
import { runNativeStoryComplexity } from './nativeStoryComplexity.js';
import { runNativeAssumptionGate } from './nativeAssumptionGate.js';

it('scopes a pending assumption to the selected call, never an ambiguous short name', () => {
  const model = createProcurementModel();
  const source = createPaymentSource();
  model.stories = [
    source,
    {
      type: 'story',
      id: 'installments',
      title: '分期付款',
      inputs: {},
      scenes: [
        {
          id: 'payments',
          title: '付款',
          steps: ['deposit', 'balance'].map((id) => ({
            id,
            kind: 'reference',
            storyRef: source.id,
            bindings: {},
          })),
        },
      ],
    },
  ];
  const link = { storyId: 'installments', stepId: 'balance#confirm' };
  model.assumptions = [
    {
      type: 'assumption',
      id: 'payment-window',
      category: 'deadline_and_breach',
      impact: 'medium',
      status: 'ai_assumed',
      summary: '尾款时限',
      rationale: '合同未约定。',
      currentChoice: '一小时',
      alternatives: [
        { id: 'day', label: '一天', businessEffect: '延后违约判断。' },
      ],
      targetRefs: [link],
    },
  ];
  const scope = [source.contextRef!];
  expect(runNativeAssumptionGate(model, scope)).toMatchObject([
    { code: 'ASSUMPTION_UNRESOLVED', contextRef: source.contextRef },
  ]);
  link.stepId = 'confirm';
  expect(runNativeAssumptionGate(model, scope)).toEqual([]);
  expect(runNativeAssumptionGate(model)).toMatchObject([
    { code: 'ASSUMPTION_UNRESOLVED', contextRef: undefined },
  ]);
});

it('reports repeated segments without imposing a length limit', () => {
  const model = createProcurementModel();
  const story = createPaymentSource();
  const scene = evidenceScene(story);
  scene.steps = Array.from({ length: 15 }, (_, index) => ({
    ...scene.steps[index % scene.steps.length]!,
    id: `step-${index + 1}`,
    sequence: index + 1,
    basedOn: [],
  }));
  model.stories = [
    story,
    {
      ...createPaymentSource(),
      id: 'downstream',
      prerequisites: [{ storyId: story.id }],
    },
  ];
  expect(
    runNativeStoryComplexity(model).map(({ code, issueId }) => [code, issueId]),
  ).toEqual([
    [
      'STORY_REPEATED_SEGMENT',
      `audit_story_complexity:STORY_REPEATED_SEGMENT:${story.id}`,
    ],
  ]);
});

it('distinguishes replayed prefix steps from a branch that starts at its trigger', () => {
  const model = createProcurementModel();
  const story = createPaymentSource();
  const scene = evidenceScene(story);
  const [sign, request, confirmation] = scene.steps;
  model.stories = [
    story,
    {
      ...story,
      id: 'late',
      kind: 'breach_branch',
      forkedFrom: { storyId: story.id, stepId: request!.id },
      scenes: [{ ...scene, steps: [confirmation!] }],
    },
  ];
  expect(runNativeStoryComplexity(model)).toEqual([]);
  evidenceScene(model.stories[1]!).steps = [sign!, request!, confirmation!];
  expect(runNativeStoryComplexity(model)).toMatchObject([
    { code: 'STORY_BRANCH_REPLAYS_PREFIX', severity: 'warn' },
  ]);
});
