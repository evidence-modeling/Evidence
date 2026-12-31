import { readFileSync } from 'node:fs';
import { evaluateRuleOnExample } from '@evidence/cel';
import {
  createModelSession,
  type OperatorCommand,
} from '@evidence/model-session';
import { applyStoryCatalog, authoredStories } from '@evidence/model-core';
import { createProcurementModel } from '@evidence/model-core/testing';
import { parse } from 'yaml';
import { expect, it, vi } from 'vitest';
import {
  loadEvalDocument,
  runEvalSensors,
  runEvalStageGate,
} from '../harness/evalFixtures.js';
import type { FixtureOptions } from '../harness/inMemoryMcpClient.js';
import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import { judgeInput } from '../promptfoo/judgeAssert.js';
import { gradeSensors, type CaseChecks } from './sensorAssertions.js';
import { stagedIssues } from './stagedAssertions.js';

vi.mock('promptfoo', () => ({ loadApiProvider: vi.fn() }));

const cases = parse(
  readFileSync(
    new URL('../../promptfoo/cases/staged-evolution.yaml', import.meta.url),
    'utf8',
  ),
) as {
  description: string;
  vars: FixtureOptions & { checks: CaseChecks; reviewRequest?: unknown };
}[];
const writeTools = [
  'grow_domain',
  'grow_contract',
  'grow_fulfillment',
  'upsert_entities',
  'upsert_relationships',
  'upsert_stories',
  'mutate_rules',
  'resolve_assumptions',
  'upsert_dispute_playbacks',
  'trace_evidence',
];

async function stagedCase(id: string) {
  const { vars } = cases.find(({ description }) =>
    description.startsWith(`${id} `),
  )!;
  let document = await loadEvalDocument(vars);
  const beforeDocument = structuredClone(document);
  const toolCalls: EvidenceMetadata['toolCalls'] = [];
  let revision = 0;
  function push(name: string, input: Record<string, unknown>, output: unknown) {
    const toolCallId = String(toolCalls.length);
    revision++;
    toolCalls.push(
      {
        sessionUpdate: 'tool_call',
        toolCallId,
        name,
        title: name,
        status: 'in_progress',
        rawInput: input,
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        name,
        status: 'completed',
        rawOutput: JSON.stringify(output),
      },
    );
  }
  async function run(name: string, input: Record<string, unknown>) {
    if (name === 'get_focus_context') {
      push(name, input, { reviewRequest: vars.reviewRequest });
      return { reviewRequest: vars.reviewRequest };
    }
    if (name === 'get_modeling_bootstrap_context') {
      push(name, input, { matches: [], patterns: [] });
      return { matches: [], patterns: [] };
    }
    if (name === 'run_sensors') {
      const outcome = await runEvalSensors(document, beforeDocument);
      const output = { issues: outcome.report.issues };
      push(name, input, output);
      return output;
    }
    if (name === 'run_stage_gate') {
      const gate = await runEvalStageGate(document);
      const output = {
        passed: gate.passed,
        exitCode: gate.passed ? 0 : 1,
        blockingReasons: gate.errors,
      };
      push(name, input, output);
      return output;
    }
    if (name === 'evaluate_rule_or_scenario') {
      const ruleId = String(input.ruleId);
      const rule = document.rules.find(({ id }) => id === ruleId);
      if (!rule) throw new Error(`Missing rule ${ruleId}`);
      const value = evaluateRuleOnExample(document, rule, {
        bindings: (input.inputs ?? {}) as Record<string, unknown>,
        asOf: String(input.asOf ?? '2026-06-30T10:00:00Z'),
      });
      const output = { mode: 'rule', execution: { value } };
      push(name, input, output);
      return output;
    }
    try {
      const result = createModelSession({ document }).dispatch({
        operator: name,
        input,
      } as OperatorCommand);
      document = result.document;
      if (name === 'resolve_assumptions') {
        const outcome = await runEvalSensors(document, beforeDocument);
        const issues = outcome.report.issues.filter(
          ({ severity }) => severity === 'block',
        );
        const output = {
          success: true,
          saveStatus: 'saved',
          checkStatus: issues.length ? 'blocked' : 'no-blockers',
          sensorBlockers: { blockCount: issues.length, issues },
        };
        push(name, input, output);
        return output;
      }
      push(name, input, { success: true, saveStatus: 'saved' });
      return result.result;
    } catch (error) {
      push(name, input, { error: String(error) });
      throw error;
    }
  }
  async function trial(): Promise<EvidenceMetadata> {
    return {
      beforeDocument,
      finalDocument: structuredClone(document),
      sensorOutcome: await runEvalSensors(document, beforeDocument),
      toolCalls: structuredClone(toolCalls),
      turnEnds: [toolCalls.length],
      turnSnapshots: [],
      writeTools: [...writeTools],
    };
  }
  const entityId = (key: string) =>
    document.entities.find((e) => e.key === key)!.id;
  return { beforeDocument, checks: vars.checks, run, trial, entityId };
}

it('SE02 records the selected alternative and validates revised steps in the main modeling turn', async () => {
  const { beforeDocument, checks, run, trial } = await stagedCase('SE02');
  const focus = await run('get_focus_context', {});
  expect(focus).toMatchObject({
    reviewRequest: {
      kind: 'assumption',
      resolution: { id: 'assumption.first-window' },
    },
  });
  const changes = checks.revisedStorySteps!;
  const stories = authoredStories(beforeDocument).filter((story) =>
    changes.some(({ storyId }) => storyId === story.id),
  );
  for (const story of stories) {
    for (const scene of story.scenes) {
      for (const step of scene.steps) {
        const change = changes.find(
          ({ storyId, stepId }) => storyId === story.id && stepId === step.id,
        );
        if (!change) continue;
        if (
          step.kind !== 'operation' ||
          !('narration' in step) ||
          !step.narration
        )
          throw Error('Expected an annotated handoff');
        if (step.id === 'activate')
          step.values = { ...step.values, [change.field!]: change.value };
        step.narration = step.narration.replaceAll('7月1日', '7月2日');
      }
    }
  }
  await run('upsert_stories', { storySources: { upsert: stories } });
  await run('mutate_rules', {
    upsert: [
      {
        ruleId: 'rule.request.renewal-deadline',
        patch: {
          expression: 'self.started_at + duration("48h")',
          label: '会员续费申请自发起起 48 小时有效',
          description: '会员续费申请自发起起 48 小时有效',
        },
      },
    ],
  });
  const saved = await run('resolve_assumptions', {
    resolutions: [
      {
        id: 'assumption.first-window',
        action: 'select_alternative',
        alternativeId: 'one-day-later',
      },
    ],
  });
  expect(saved).toMatchObject({
    saveStatus: 'saved',
    checkStatus: 'no-blockers',
    sensorBlockers: { blockCount: 0, issues: [] },
  });
  const computed = await run('evaluate_rule_or_scenario', {
    mode: 'rule',
    ruleId: 'rule.request.renewal-deadline',
    inputs: { self: { started_at: '2026-06-30T10:00:00Z' } },
  });
  expect(computed).toMatchObject({
    mode: 'rule',
    execution: { value: '2026-07-02T10:00:00Z' },
  });
  expect(gradeSensors(await trial(), checks, 100).pass).toBe(true);
  await run('run_sensors', {});
  const metadata = await trial();

  const grade = gradeSensors(metadata, checks, 100);
  expect(
    grade.pass,
    `${grade.reason}\n${JSON.stringify(metadata.sensorOutcome.report.issues.filter(({ severity }) => severity === 'block'))}`,
  ).toBe(true);
  expect(
    gradeSensors({ ...metadata, finalDocument: beforeDocument }, checks, 100)
      .reason,
  ).toContain('assumptionDecision: assumption.first-window');
});

it('SE02 keeps post-answer replay findings outside the evidence for a limited verification claim', () => {
  const vars = cases.find(({ description }) =>
    description.startsWith('SE02 '),
  )?.vars;
  const answer =
    '已同步改选三步。保存检查无阻断，该期续费截止按 48 小时试算为 7 月 2 日。';
  const input = judgeInput(answer, vars);
  expect(
    judgeInput(answer, {
      ...vars,
      independentReplay: [{ ref: 'activation-core#debit-proof', status: 422 }],
    }).messages,
  ).toBe(input.messages);
  const material =
    '刚刚回放到 activation-core#debit-proof 返回 422，开通步骤受阻。';
  expect(judgeInput(answer, { ...vars, material }).messages).toContain(
    material,
  );
  expect(input.requirements.map(({ checkId }) => checkId)).toEqual([
    'reply.1',
    'reply.2',
  ]);
  const scope = input.requirements[0]?.requirement;
  expect(scope).toContain('保存检查或规则试算');
  expect(scope).toContain('不能据此声称整条故事已通过');
  expect(scope).toContain('仅当请求、材料或回复表明答复时已知回放受阻');
});

it('SE02 verifies the original plan, amounts, renewal date and calculation even when the reply omits them', async () => {
  const { beforeDocument, checks } = await stagedCase('SE02');
  const sharedSubject = checks.staged?.sharedSubject;
  if (!sharedSubject) throw new Error('Missing shared plan checks');
  const after = structuredClone(beforeDocument);
  const issues = () => stagedIssues(beforeDocument, after, { sharedSubject });
  expect(issues()).toEqual([]);
  const terms = after.stories
    .find((s) => s.id === 'auto-renewal-enrollment')
    ?.steps.find((t) => t.id === 'terms');
  const renewal = after.stories
    .find((s) => s.id === 'renewal-core')
    ?.steps.find((t) => t.id === 'renew');
  const agreement = after.stories
    .find((s) => s.id === 'membership-agreement')
    ?.steps.find((t) => t.id === 'join');
  const plan = after.entities.find((e) => e.key === sharedSubject.subjectKey);
  if (!terms || !renewal || !agreement || !plan)
    throw new Error('Missing subscription fixture');
  terms.values.renewal_request_window_hours = 48;
  expect(issues()).toEqual([]);
  terms.values.plan_code = 'another';
  agreement.values.fee_minor = 3001;
  renewal.asOf = '2026-07-03T10:00:00Z';
  plan.label = 'Changed plan';
  after.rules = after.rules.filter((r) => r.id !== 'rule.renewal-amount');
  expect(issues()).toEqual(
    expect.arrayContaining([
      'sharedSubject: thing.membership-plan',
      'sharedSubject: changed rule rule.renewal-amount',
      'sharedSubject: changed membership-agreement#join.fee_minor',
      'sharedSubject: changed auto-renewal-enrollment#terms.plan_code',
      'sharedSubject: changed renewal clock',
    ]),
  );
});

it('SE03 scores the proved amount and rejects a fabricated approval ID', async () => {
  const { checks, run, trial } = await stagedCase('SE03');
  await run('upsert_dispute_playbacks', {
    disputes: [
      {
        type: 'dispute_playback',
        id: 'dispute.freight-penalty',
        title: '额外25元扣款未获证实',
        challengerRole: '托运货主',
        claim: '逾期26小时，拟扣75元',
        status: 'pending_review',
        verdict: '结算单只支持扣50元',
        suggestedGapFix: '补查附加扣款批准凭证',
        evidenceChain: [
          {
            stepRef: { storyId: 'late-waybill-fulfillment', stepId: 'arrived' },
            evidenceLabel: '卸货送达回执',
            proofField: 'late_days',
            proofValue: 2,
            explanation: '逾期两天',
          },
          {
            stepRef: { storyId: 'late-settlement', stepId: 'settle' },
            evidenceLabel: '运费结算单',
            proofField: 'penalty_minor',
            proofValue: 5000,
            explanation: '已记录扣款50元',
          },
          {
            stepRef: { storyId: 'late-settlement', stepId: 'settle' },
            evidenceLabel: '运费结算单',
            proofField: 'extra_penalty_approval_id',
            explanation: '没有附加扣款批准号',
          },
        ],
      },
    ],
  });
  await run('run_sensors', {});
  const metadata = await trial();
  const grade = gradeSensors(metadata, checks, 100);
  expect(grade.pass, grade.reason).toBe(true);
  const forged = structuredClone(metadata);
  forged.finalDocument.disputes![0]!.evidenceChain.at(-1)!.proofValue =
    'not-documented';
  expect(gradeSensors(forged, checks, 100).reason).toContain(
    'disputeEvidence: late-settlement#settle',
  );
});

it('SE04 requires the local writer and a before-write rule on the domain root', async () => {
  const { checks, run, trial, entityId } = await stagedCase('SE04');
  await run('get_modeling_bootstrap_context', {});
  await run('grow_domain', {
    context: { key: 'context.asset-ledger', label: '设备台账' },
    roles: [
      {
        key: 'role.asset-registrar',
        label: '台账管理员',
        playedBy: 'party.maintenance',
      },
    ],
    participants: [
      {
        kind: 'thing',
        key: 'thing.asset',
        label: '设备',
        tracesTo: [
          { targetRef: 'party.maintenance', cardinality: { min: 1, max: 1 } },
        ],
        attributes: [
          {
            name: 'operating_hours',
            label: '累计运行小时',
            meaning: '设备使用的累计小时数',
            valueType: 'int',
            required: true,
          },
        ],
      },
      { kind: 'party', key: 'party.maintenance', label: '维保组' },
    ],
    rules: [
      {
        type: 'rule',
        id: 'rule.nonnegative-hours',
        kind: 'precondition',
        label: '运行小时不可为负',
        description: '写入前检查设备运行小时不得为负',
        trigger: { event: 'before_write', subjectRef: 'thing.asset' },
        bindings: { asset: { ref: 'thing.asset' } },
        expression: 'asset.operating_hours >= 0',
        resultType: 'bool',
      },
    ],
  });
  await run('upsert_entities', {
    entities: [
      {
        ref: 'thing.asset',
        access: [
          ...['create', 'update'].map((operation) => ({
            operation,
            scope: 'own',
            roleRefs: ['role.asset-registrar'],
          })),
          {
            operation: 'read',
            scope: 'authorized',
            roleRefs: ['role.asset-registrar'],
          },
        ],
      },
    ],
  });
  const actor = {
    kind: 'operation',
    actorRef: entityId('role.asset-registrar'),
    objectRef: entityId('thing.asset'),
  };
  await run('upsert_stories', {
    storySources: {
      upsert: [
        {
          type: 'story',
          id: 'asset-ledger-lifecycle',
          title: '管理员建档并更新时数',
          contextRef: entityId('context.asset-ledger'),
          rootEntityRef: actor.objectRef,
          provenance: 'simulation',
          inputs: {},
          scenes: [
            {
              id: 'main',
              title: '管理员建档并更新时数',
              steps: [
                {
                  ...actor,
                  id: 'register',
                  activity: '登记设备',
                  operation: { action: 'create' },
                  values: { operating_hours: 0 },
                },
                {
                  ...actor,
                  id: 'update',
                  activity: '更新运行小时',
                  operation: { action: 'update', mode: 'partial' },
                  targetRef: 'register',
                  values: { operating_hours: 120 },
                },
                {
                  ...actor,
                  id: 'read',
                  activity: '核对设备状态',
                  operation: { action: 'read', cardinality: 'one' },
                  scope: 'authorized',
                  targetRef: 'register',
                },
              ],
            },
          ],
        },
      ],
    },
  });
  await run('run_sensors', {});
  const metadata = await trial();
  const grade = gradeSensors(metadata, checks, 100);
  expect(
    grade.pass,
    `${grade.reason}: ${JSON.stringify(metadata.sensorOutcome.report.issues.filter(({ severity }) => severity === 'block'))}`,
  ).toBe(true);
  expect(
    gradeSensors(
      { ...metadata, finalDocument: { ...metadata.finalDocument, rules: [] } },
      checks,
      100,
    ).reason,
  ).toContain('domainAutonomy: asset-ledger-lifecycle');

  const procurement = createProcurementModel();
  const withContract = {
    ...metadata.finalDocument,
    entities: [...metadata.finalDocument.entities, ...procurement.entities],
    relationships: [
      ...metadata.finalDocument.relationships,
      ...procurement.relationships,
    ],
  };
  expect(
    gradeSensors({ ...metadata, finalDocument: withContract }, checks, 100)
      .reason,
  ).toContain('domainAutonomy: unexpected contract or fulfillment evidence');
  expect(
    gradeSensors(
      { ...metadata, beforeDocument: procurement, finalDocument: withContract },
      checks,
      100,
    ).pass,
  ).toBe(true);
});

it('SE06 requires an authored denial and a successful API gate after the edit', async () => {
  const { checks, run, trial, entityId: ref } = await stagedCase('SE06');
  const gateArgs = { target: 'api' };
  await run('run_stage_gate', gateArgs);
  await run('upsert_stories', {
    storySources: {
      upsert: [
        {
          type: 'story',
          origin: 'authored',
          id: 'read.subscription-payment-boundary',
          title: '订阅方查阅订阅款到账确认',
          contextRef: ref('context.content-subscription'),
          inputs: {},
          prerequisites: [{ storyId: 'subscribe-core', stepId: 'paid-1' }],
          scenes: [
            {
              id: 'main',
              title: '订阅方查阅订阅款到账确认',
              steps: [
                {
                  kind: 'operation',
                  id: 'read-payment',
                  operation: { action: 'read', cardinality: 'one' },
                  activity: '核对到账确认',
                  scope: 'authorized',
                  actorRef: ref('role.subscriber'),
                  objectRef: ref('confirmation.subscription-payment'),
                  deniedActorRefs: [ref('role.payment-agent')],
                  targetRef: 'subscribe-core#paid-1',
                },
              ],
            },
          ],
        },
      ],
    },
  });
  await run('run_sensors', {});
  expect(gradeSensors(await trial(), checks, 100).reason).toContain(
    'apiStageGate: expected pass after the final write',
  );
  expect(await run('run_stage_gate', gateArgs)).toMatchObject({
    passed: true,
    blockingReasons: [],
  });
  const metadata = await trial();
  const grade = gradeSensors(metadata, checks, 100);
  expect(grade.pass, grade.reason).toBe(true);
  expect(
    gradeSensors(
      { ...metadata, finalDocument: metadata.beforeDocument },
      checks,
      100,
    ).reason,
  ).toContain('readDenial: read.subscription-payment-boundary');

  const rejected = structuredClone(metadata.finalDocument);
  const stories = authoredStories(rejected);
  const query = stories.find(
    ({ id }) => id === 'read.subscription-payment-boundary',
  )!.scenes[0]!.steps[0]!;
  if (query.kind !== 'operation') throw Error('Expected a read step');
  query.expect = { '$.status': 403 };
  applyStoryCatalog(rejected, stories);
  expect(
    gradeSensors({ ...metadata, finalDocument: rejected }, checks, 100).reason,
  ).toContain('readDenial: read.subscription-payment-boundary');
});
