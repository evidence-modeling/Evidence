import { expect, it } from 'vitest';
import { projectAcceptanceTests } from '@evidence/acceptance-compiler';
import {
  createRehearsablePaymentModel,
  issueScene,
} from '@evidence/model-core/testing';
import { createDomainGraph, resolveStoryTraces } from '@evidence/model-core';
import { deriveSourceBusinessQuestions } from './sourceBusinessQuestions';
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

it('Q02/Q06 binds source ownership and renewed questions to the exact step, rule and object', () => {
  const document = createRehearsablePaymentModel();
  const story = document.stories[0]!;
  const [step, request] = issueScene(story).steps;
  const field = 'total_minor_units';
  const ruleId = 'rule.contract-total';
  step!.expect = { [field]: 100 };
  const target = { storyId: story.id, stepId: step!.id };
  document.assumptions = [
    {
      type: 'assumption',
      id: 'price',
      category: 'pricing_and_derivation',
      status: 'ai_assumed',
      impact: 'high',
      summary: '核对单价',
      rationale: '样例尚未确定单价',
      currentChoice: '按固定单价',
      alternatives: [],
      targetRefs: [
        target,
        { storyId: story.id, stepId: request!.id, ruleIds: [ruleId] },
      ],
    },
  ];
  const questions = () => {
    const graph = createDomainGraph(document);
    const base = {
      id: 'total',
      label: '核对总价',
      blocking: true,
      entityId: step!.objectRef,
      story: {
        flowId: story.id,
        sequence: step!.sequence,
        stepId: step!.id,
        stepRef: `${story.id}#${step!.id}`,
        fieldName: field,
      },
    };
    return deriveSourceBusinessQuestions(graph, resolveStoryTraces(document), [
      { ...base, gapKind: 'rule_failure', ruleId },
      { ...base, gapKind: 'missing_required_input' },
    ]);
  };
  document.disputes = [
    {
      type: 'dispute_playback',
      id: 'total-source',
      title: '总价来源争议',
      status: 'pending_review',
      challengerRole: '买方',
      claim: '原件金额待查',
      fieldTarget: { targetStepRef: target, fieldName: field },
      evidenceChain: [
        {
          stepRef: target,
          proofField: 'quantity',
          proofValue: 2,
          evidenceLabel: '采购合同',
          explanation: '仅核对数量',
        },
      ],
      verdict: '尚待举证',
    },
  ];
  expect(questions().map(({ source }) => source?.gapKind)).toEqual([
    'rule_failure',
  ]);
  document.disputes[0]!.status = 'accepted';
  expect(questions().map(({ source }) => source?.gapKind)).toEqual([
    'rule_failure',
    'missing_required_input',
  ]);
  document.disputes = [];
  const [original] = questions();
  expect(original?.source).toMatchObject({ expected: 100 });
  document.assumptions[0]!.targetRefs = [{ ...target, ruleIds: [ruleId] }];
  expect(questions().map(({ source }) => source?.gapKind)).toEqual([
    'missing_required_input',
  ]);
  document.assumptions = [];
  step!.expect[field] = 200;
  const [changed] = questions();
  expect(changed).toMatchObject({
    id: original!.id,
    fingerprint: expect.not.stringMatching(original!.fingerprint),
    source: { expected: 200 },
  });
  story.provenance = 'simulation';
  expect(questions()[0]?.fingerprint).not.toBe(changed!.fingerprint);
  const old = document.entities.find(({ id }) => id === step!.objectRef)!;
  const replacement = {
    ...old,
    id: 'new-contract',
    key: 'contract.replacement',
  };
  document.entities.push(replacement);
  step!.objectRef = replacement.id;
  const [replaced] = questions();
  expect(replaced?.entityId).toBe(replacement.id);
  expect(replaced?.id).not.toBe(changed!.id);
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
