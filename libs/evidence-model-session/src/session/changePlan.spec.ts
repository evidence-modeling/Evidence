import { expect, it, vi } from 'vitest';
import {
  MAX_PLAN_OPERATIONS,
  type ChangePlan,
  type CommandOrigin,
  type PlannedCommand,
} from '@evidence/model-core/change-plan';
import {
  createCatalogModel,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import { createEmptyDomainModel, isJsonValue } from '@evidence/schema';
import { MODEL_OPERATORS } from '../operators/registry.js';
import { OperatorPlan } from '../operators/plan.js';
import { createModelSession, type ModelSession } from './createModelSession.js';
import { applyModelPatches } from './jsonPatches.js';

const scope = { contexts: 'all', createContexts: true } as const;
const host = { ...scope, allowHostCommands: true };
const ui = { kind: 'ui', action: '修改付款故事' } as const;
const cli = { kind: 'cli', command: 'model apply' } as const;
const operator = {
  kind: 'operator',
  name: 'edit_payment',
  inputPath: 'steps.0',
} as const;
const session = () =>
  createModelSession({ document: createRehearsablePaymentModel() });
function plan(s: ModelSession, ...commands: PlannedCommand[]): ChangePlan {
  return {
    base: s.version(),
    reads: [],
    writes: [],
    commands,
    requiredDecisions: [],
    affectedFlows: [],
  };
}

it('replays a contract plan by business key only under host authority and rolls back a late conflict', () => {
  const before = createEmptyDomainModel();
  const s = createModelSession({ document: before });
  const grow = MODEL_OPERATORS.grow_contract;
  const fragment = new OperatorPlan(grow.name);
  grow.plan(
    fragment,
    grow.inputSchema.parse({
      contracts: [
        {
          key: 'sale',
          label: '销售合同',
          roles: [
            { key: 'buyer', label: '买方' },
            { key: 'seller', label: '卖方' },
          ],
          contractEvidence: { key: 'agreement', label: '合同凭证' },
        },
      ],
      manifest: { entryContextRefs: ['sale'] },
    }),
    before,
  );
  const request = plan(s, ...fragment.commands);
  expect(isJsonValue(request)).toBe(true);
  const replay: ChangePlan = JSON.parse(JSON.stringify(request));
  expect(s.preparePlan(replay, scope)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'transaction.invalidSource' }],
  });
  const conflict = plan(s, ...replay.commands, {
    origin: cli,
    command: {
      op: 'update_model_manifest',
      entryContextRefs: ['sale', 'sale'],
    },
  });
  expect(s.preparePlan(conflict, host)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: cli, code: 'manifest.entryContextRefs.duplicate' }],
  });
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
  const candidate = s.preparePlan(replay, host);
  if (candidate.status !== 'prepared') throw Error(JSON.stringify(candidate));
  const { entities, manifest } = candidate.document;
  const id = (key: string) => entities.find((entity) => entity.key === key)?.id;
  expect(manifest.entryContextRefs).toEqual([id('sale')]);
  expect(entities.find((entity) => entity.key === 'agreement')).toMatchObject({
    contextRef: id('sale'),
    roleRefs: [id('buyer'), id('seller')],
  });
  candidate.publish('contract', '销售合同');
  expect(s.preparePlan(replay, host).status).toBe('stale');
  expect(s.undo()).toBe(true);
  expect(s.getDocument()).toBe(before);
});

it('round-trips a mixed-origin plan and commits the candidate as one undoable edit', () => {
  const s = session();
  const before = s.getDocument();
  const request = plan(
    s,
    {
      origin: cli,
      command: {
        op: 'story',
        story: { ...before.stories[0], title: '新付款' },
      },
    },
    {
      origin: operator,
      command: {
        op: 'edit_story',
        storyId: 'payment',
        steps: {
          upsert: [{ id: 'confirm', values: { paid_minor_units: 315 } }],
        },
      },
    },
    {
      origin: ui,
      command: {
        op: 'describe_flow',
        type: 'story',
        id: 'payment',
        description: '复核实收',
      },
    },
  );
  const result = s.preparePlan(JSON.parse(JSON.stringify(request)), host);
  if (result.status !== 'prepared') throw Error(JSON.stringify(result));
  expect(s.getDocument()).toBe(before);
  expect(result.base).toEqual(s.version());
  expect(result.changes.modifiedStoryIds).toEqual(['payment']);
  expect(applyModelPatches(before, result.patches)).toEqual(result.document);
  expect(applyModelPatches(result.document, result.inversePatches)).toEqual(
    before,
  );
  expect(s.canUndo()).toBe(false);
  result.publish('payment', '修改付款');
  expect(s.getCheckpoints()[0].changes).toEqual(result.changes);
  const saved = s.getDocument().stories[0];
  expect(saved).toMatchObject({ title: '新付款', description: '复核实收' });
  expect(saved.steps[2].values).toEqual({ paid_minor_units: 315 });
  expect(s.undo()).toBe(true);
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it('does not grant host authority through provenance or an all-context grant', () => {
  const s = session();
  const before = s.getDocument();
  for (const origin of [
    ui,
    operator,
    cli,
    { kind: 'eml', line: 5, column: 2 },
  ] satisfies CommandOrigin[]) {
    const request = plan(
      s,
      {
        origin: ui,
        command: { op: 'rename', ref: before.entities[0].id, label: '新名称' },
      },
      {
        origin,
        command: {
          op: 'describe_flow',
          type: 'story',
          id: 'payment',
          description: null,
        },
      },
    );
    for (const authority of [
      scope,
      { ...host, contexts: before.entities.map((e) => e.id) },
    ]) {
      expect(s.applyPlan(request, authority)).toMatchObject({
        status: 'invalid',
        diagnostics: [{ code: 'transaction.invalidSource', origin }],
      });
    }
  }
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it('rolls back a valid prefix when the next operator edits a missing step', () => {
  const s = session();
  const before = s.getDocument();
  const result = s.applyPlan(
    plan(
      s,
      {
        origin: cli,
        command: {
          op: 'describe_flow',
          type: 'story',
          id: 'payment',
          description: '未提交',
        },
      },
      {
        origin: operator,
        command: {
          op: 'edit_story',
          storyId: 'payment',
          steps: { remove: ['absent'] },
        },
      },
    ),
    host,
  );
  expect(result).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: operator, code: 'operator.rejected' }],
  });
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it('rejects missing or malformed origins without inventing an EML position', () => {
  const s = session();
  const before = s.getDocument();
  for (const origin of [
    undefined,
    { kind: 'eml', line: 0, column: 2 },
    { kind: 'ui', action: '' },
  ]) {
    const request = plan(s, {
      origin: ui,
      command: { op: 'rename', ref: before.entities[0].id, label: '新标题' },
    });
    const malformed = JSON.parse(
      JSON.stringify({
        ...request,
        commands: [{ ...request.commands[0], origin }],
      }),
    );
    expect(s.preparePlan(malformed, host)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'plan.invalid' }],
    });
  }
  expect(s.getDocument()).toBe(before);
});

it('rejects the first over-budget instruction before executing any command', () => {
  const s = session();
  const first: PlannedCommand = {
    origin: ui,
    command: { op: 'rename', ref: 'absent', label: '不应执行' },
  };
  const result = s.applyPlan(
    plan(s, ...Array(MAX_PLAN_OPERATIONS).fill(first), {
      ...first,
      origin: cli,
    }),
    scope,
  );
  expect(result).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: cli, code: 'plan.invalid' }],
  });
  expect(s.canUndo()).toBe(false);
});

it('stages domain stories using business keys without changing fulfillment stories', () => {
  const document = createCatalogModel();
  const [story] = document.domainStories ?? [];
  const s = createModelSession({ document });
  const result = s.applyPlan(
    plan(s, {
      origin: cli,
      command: {
        op: 'domain_story',
        story: { ...story, contextRef: 'context.catalog', title: '出版章节' },
      },
    }),
    host,
  );
  expect(result.status).toBe('applied');
  expect(s.getDocument().domainStories).toEqual([
    { ...story, title: '出版章节' },
  ]);
  expect(s.getDocument().stories).toBe(document.stories);
});

it('resolves an authored read from business keys without changing the source story', () => {
  const s = session();
  const before = s.getDocument();
  const story = before.stories[0];
  const [step] = story.steps;
  const key = (ref: string) => {
    const entity = before.entities.find((e) => e.id === ref);
    if (!entity) throw new Error(`Unknown fixture reference ${ref}`);
    return entity.key;
  };
  const result = s.applyPlan(
    plan(s, {
      origin: cli,
      command: {
        op: 'read_story',
        story: {
          type: 'read_story',
          id: 'payment-read',
          title: '查阅付款',
          origin: 'authored',
          primaryContextRef: key(story.primaryContextRef),
          steps: [
            {
              id: 'read',
              sequence: 1,
              readKind: 'canonical_detail',
              actorRef: key(step.actorRef),
              targetEntityRef: key(step.workObjectRef),
            },
          ],
        },
      },
    }),
    host,
  );
  expect(result.status).toBe('applied');
  expect(s.getDocument().readStories).toMatchObject([
    {
      primaryContextRef: story.primaryContextRef,
      steps: [{ actorRef: step.actorRef, targetEntityRef: step.workObjectRef }],
    },
  ]);
  expect(s.getDocument().stories).toEqual(before.stories);
});

it('keeps explicit flow recycling distinct from EML removal and does not regenerate deleted reads', () => {
  const document = createRehearsablePaymentModel();
  const maintainReads = vi.fn(() => document.readStories);
  const s = createModelSession({ document, maintainReads });
  const command = { op: 'delete_flows' as const, storyIds: ['payment'] };
  expect(s.applyPlan(plan(s, { origin: ui, command }), host)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: ui, code: 'operator.rejected' }],
  });
  expect(s.getDocument()).toBe(document);
  const result = s.applyPlan(
    plan(s, { origin: ui, command: { ...command, cascade: true } }),
    host,
  );
  expect(result.status).toBe('applied');
  expect(s.getDocument().stories).toEqual([]);
  expect(maintainReads).not.toHaveBeenCalled();
  expect(s.undo()).toBe(true);
  expect(s.getDocument().stories[0].title).toBe('正常付款');
});

it('checks creation authority inside a host batch and discards the valid prefix', () => {
  const s = session();
  const before = s.getDocument();
  const request = plan(
    s,
    { origin: ui, command: { op: 'update_model_manifest', name: '修改' } },
    {
      origin: operator,
      command: {
        op: 'merge_entities',
        entities: [
          {
            category: 'context',
            kind: 'domain',
            key: 'ctx.new',
            label: '新建',
          },
        ],
      },
    },
  );
  expect(
    s.preparePlan(request, { ...host, createContexts: false }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: operator, code: 'transaction.invalidSource' }],
  });
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it('rejects invalid fulfillment assignments as located diagnostics, not partially applied edits', () => {
  const s = session();
  const before = s.getDocument();
  const request = plan(
    s,
    { origin: ui, command: { op: 'update_model_manifest', name: '修订' } },
    {
      origin: operator,
      command: {
        op: 'assign_fulfillment_context',
        contextRef: before.stories[0].primaryContextRef,
        requestRef: before.stories[0].steps[0].workObjectRef,
      },
    },
  );
  expect(s.preparePlan(request, host)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: operator, code: 'operator.rejected' }],
  });
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});
