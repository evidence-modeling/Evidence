import { expect, it } from 'vitest';
import {
  authoredStories,
  selectStoryPlans,
  storyExecutionPlan,
  storyTarget,
} from '@evidence/model-core';
import type {
  ChangePlan,
  PlannedCommand,
} from '@evidence/model-core/change-plan';
import {
  catalogIds,
  createCatalogModel,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import { createEmptyDomainModel, type Story } from '@evidence/schema';
import { analyzeStoryDeleteImpact } from '../mutations/storyCascadeGc.js';
import { previewFlowRename } from '../operators/renameFlow.js';
import { createModelSession, type ModelSession } from './createModelSession.js';
import { applyModelPatches } from './jsonPatches.js';
import { prepareCommittedTransaction } from './transactions.js';

const scope = { contexts: 'all', createContexts: true } as const;
const origin = { kind: 'cli', command: 'model apply' } as const;
function plan(
  session: ModelSession,
  command: PlannedCommand['command'],
): ChangePlan {
  return {
    base: session.version(),
    commands: [{ origin, command }],
    reads: [],
    writes: [],
    requiredDecisions: [],
    affectedFlows: [],
  };
}
const narrative: Story = {
  type: 'story',
  id: 'notice',
  title: '收到通知',
  inputs: {},
  provenance: 'simulation',
  scenes: [
    {
      id: 'opening',
      title: '开场',
      steps: [{ kind: 'narrative', id: 'message', text: '收到出版通知。' }],
    },
  ],
};
const mixed: Story = {
  type: 'story',
  id: 'register',
  title: '登记出版社',
  inputs: {},
  provenance: 'simulation',
  scenes: [
    {
      id: 'opening',
      title: '登记',
      steps: [
        {
          kind: 'reference',
          id: 'notice',
          storyRef: narrative.id,
          bindings: {},
        },
        {
          kind: 'operation',
          id: 'draft',
          activity: '新建出版社',
          actorRef: catalogIds.ops,
          objectRef: catalogIds.publisher,
          operation: { action: 'create' },
          values: { status: 'draft' },
        },
      ],
    },
  ],
};
const caller: Story = {
  type: 'story',
  id: 'caller',
  title: '出版准备',
  inputs: {},
  provenance: 'simulation',
  scenes: [
    {
      id: 'first',
      title: '准备',
      steps: [
        {
          kind: 'reference',
          id: 'first-call',
          storyRef: mixed.id,
          bindings: {},
        },
      ],
    },
  ],
};

it('saves nested calls in one batch, recompiles callers from the edited original, and restores both sides of a checkpoint', () => {
  const session = createModelSession({ document: createCatalogModel() });
  const { document: before, transaction } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [caller, mixed, narrative] } },
  });
  expect(new Set(transaction?.createdIds)).toEqual(
    new Set(['caller', 'notice', 'register']),
  );
  const availableId = 'register.inline-draft';
  expect(authoredStories(before)).toContainEqual(mixed);
  expect(analyzeStoryDeleteImpact(before, narrative.id).hardBlockers).toEqual(
    expect.arrayContaining([mixed.id, caller.id]),
  );
  const independent = { ...narrative, id: availableId };
  const patched = applyModelPatches(before, [
    { op: 'add', path: '/stories/-', value: independent },
  ]);
  expect(patched.stories).toContainEqual(independent);
  expect(before.stories).not.toContainEqual(independent);
  expect(storyExecutionPlan(patched, caller.id)?.rows).toMatchObject([
    { storyId: mixed.id, stepId: 'draft', alias: 'first-call.draft#draft' },
  ]);
  const edited = structuredClone(narrative);
  edited.scenes[0]!.steps = [
    { kind: 'narrative', id: 'message', text: '确认收到加急通知。' },
  ];
  const prepared = session.preparePlan(
    plan(session, { op: 'author_sources', sources: [edited] }),
    scope,
  );
  if (prepared.status !== 'prepared') throw new Error(JSON.stringify(prepared));
  prepared.publish('edit-original', '更正通知');
  const after = session.getDocument();
  expect(authoredStories(after)).toContainEqual(caller);
  expect(storyExecutionPlan(after, caller.id)?.timeline[0]).toMatchObject({
    storyId: narrative.id,
    text: '确认收到加急通知。',
  });
  expect(session.getCheckpoints()[0]).toMatchObject({
    storyFormat: 2,
    changes: {
      modifiedStoryIds: expect.arrayContaining([
        narrative.id,
        mixed.id,
        caller.id,
      ]),
    },
  });
  expect(applyModelPatches(after, prepared.inversePatches)).toEqual(before);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  expect(session.redo()).toBe(true);
  expect(session.getDocument()).toBe(after);
  expect(session.restoreCheckpoint('edit-original')).toBe(true);
  expect(session.getDocument()).toBe(before);
  const remove = plan(session, {
    op: 'remove',
    kind: 'story',
    ref: narrative.id,
  });
  remove.commands.push(
    { origin, command: { op: 'remove', kind: 'story', ref: mixed.id } },
    { origin, command: { op: 'remove', kind: 'story', ref: caller.id } },
  );
  expect(session.applyPlan(remove, scope).status).toBe('applied');
  expect(authoredStories(session.getDocument()).map((s) => s.id)).toEqual([
    'publish',
  ]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  for (const id of [availableId, mixed.id, narrative.id]) {
    expect(
      session.applyPlan(
        plan(session, { op: 'remove', kind: 'story', ref: id }),
        scope,
      ).status,
    ).toBe('invalid');
    expect(session.getDocument()).toBe(before);
  }
  const { document: pruned } = session.dispatch({
    operator: 'upsert_stories',
    input: {
      storySources: {
        remove: [mixed, caller, narrative].map(({ id }) => ({
          type: 'story' as const,
          id,
        })),
      },
    },
  });
  expect(authoredStories(pruned).map((s) => s.id)).toEqual(['publish']);
  expect(storyExecutionPlan(pruned, caller.id)).toBeUndefined();
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  const { document: deleted } = session.dispatch({
    operator: 'delete_stories',
    input: { storyIds: [narrative.id, caller.id, mixed.id] },
  });
  expect(deleted).toEqual(pruned);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
});

it('opens repairable drafts without accepting malformed stories or invalid patch results', () => {
  const draft = createEmptyDomainModel({ name: '' });
  draft.stories.push(narrative);
  const session = createModelSession({ document: draft });
  expect(session.getDocument().stories).toEqual([narrative]);
  expect(() =>
    applyModelPatches(draft, [
      { op: 'replace', path: '/stories/0/title', value: '通知' },
    ]),
  ).toThrow(/name/);
  const repaired = applyModelPatches(draft, [
    { op: 'replace', path: '/manifest/name', value: '通知项目' },
  ]);
  expect(repaired.manifest.name).toBe('通知项目');
  const mixed = { ...repaired, readStories: [] };
  expect(() => session.reloadDocument(mixed)).toThrow(/stories/);
  expect(() =>
    session.reloadDocument({
      ...repaired,
      stories: [{ ...narrative, scenes: [] }],
    }),
  ).toThrow();
  expect(session.getDocument()).toBe(draft);
});
it('replays authored edits but rejects detached execution data or dropping originals', () => {
  const session = createModelSession({
    document: createRehearsablePaymentModel(),
  });
  const { document } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [narrative] } },
  });
  const edited = applyModelPatches(document, [
    { op: 'replace', path: '/stories/0/title', value: '付款修订' },
  ]);
  expect(edited.stories[0]!.title).toBe('付款修订');
  expect(() =>
    applyModelPatches(document, [
      { op: 'add', path: '/readStories', value: [] },
    ]),
  ).toThrow(/readStories/);
  expect(authoredStories(document)).toContainEqual(narrative);
  const command = {
    operator: 'update_model_manifest' as const,
    input: { name: '确认付款' },
  };
  const { transaction } = prepareCommittedTransaction(
    document,
    {
      baseline: document,
      command,
      operator: command.operator,
      rationale: '确认付款',
    },
    'mcp',
  );
  expect(() =>
    session.applyCommittedTransaction({
      ...transaction!,
      patches: [{ op: 'remove', path: '/stories' }],
    }),
  ).toThrow(/stories/);
  expect(session.getDocument()).toBe(document);
});

it('renames a referenced original without renaming its call alias or losing inline operations', () => {
  const session = createModelSession({ document: createCatalogModel() });
  const { document: before } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [caller, mixed, narrative] } },
  });
  const { rename, previewRevision } = previewFlowRename(before, {
    mode: 'id',
    source: { kind: 'story', id: narrative.id },
    newId: 'urgent',
  });
  const { document } = session.dispatch({
    operator: 'rename_flow',
    input: { rename, previewRevision },
  });
  const stories = authoredStories(document);
  expect(stories.find((s) => s.id === mixed.id)?.scenes[0]?.steps).toEqual([
    { kind: 'reference', id: 'notice', storyRef: 'urgent', bindings: {} },
    mixed.scenes[0]!.steps[1],
  ]);
  expect(stories).toContainEqual(caller);
  expect(stories).toContainEqual({ ...narrative, id: 'urgent' });
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
});

it('renames only the root of an instance link to the second of two identical calls', () => {
  const document = createRehearsablePaymentModel();
  const payment = document.stories[0]!;
  const replay: Story = {
    ...caller,
    scenes: [
      {
        id: 'review',
        title: '复核',
        steps: ['first', 'caller'].map((id) => ({
          kind: 'reference',
          id,
          storyRef: payment.id,
          bindings: {},
        })),
      },
    ],
  };
  document.stories.push(replay);
  document.assumptions = [
    {
      type: 'assumption',
      id: 'payment-window',
      category: 'deadline_and_breach',
      impact: 'medium',
      status: 'ai_assumed',
      summary: '付款时限',
      rationale: '第二笔尚未确认时限。',
      currentChoice: '一小时',
      alternatives: [
        { id: 'day', label: '一天', businessEffect: '延后违约判断。' },
      ],
      targetRefs: [{ storyId: replay.id, stepId: 'caller/caller#request' }],
    },
  ];
  const session = createModelSession({ document });
  const { rename, previewRevision } = previewFlowRename(document, {
    mode: 'id',
    source: { kind: 'story', id: replay.id },
    newId: 'review-payments',
  });
  const { document: changed } = session.dispatch({
    operator: 'rename_flow',
    input: { rename, previewRevision },
  });
  const link = changed.assumptions![0]!.targetRefs[0]!;
  expect(link).toEqual({
    storyId: 'review-payments',
    stepId: 'review-payments/caller#request',
  });
  expect(storyTarget(changed, link.storyId, link.stepId!)?.ref).toBe(
    'caller#request',
  );
  expect(storyTarget(changed, link.storyId, 'request')).toBeUndefined();
});

it('migrates the caller namespace of a delegated receipt without changing the slot alias', () => {
  const { model } = createFinanceReplayFixture('shared');
  const slot = model.entities.find(
    (entity) => entity.key === 'role.finance-handoff',
  );
  if (slot?.category !== 'role') throw Error('Expected finance slot');
  const contextRef = 'ed0e2b27-1c87-45c4-b5ac-d01bad8af333';
  model.entities.push({
    type: 'entity',
    category: 'context',
    kind: 'pre_contract',
    id: contextRef,
    key: 'context.billing',
    name: 'Billing',
    label: '结算',
  });
  slot.contextRef = contextRef;
  model.stories.find((story) => story.id === 'caller')!.contextRef = contextRef;
  const stepId = 'caller/@accounting-call/finance#return';
  model.assumptions = [
    {
      type: 'assumption',
      id: 'handoff-rule',
      category: 'evidence_sufficiency',
      impact: 'medium',
      status: 'ai_assumed',
      summary: '凭证交接',
      rationale: '接收方待确认。',
      currentChoice: '财务',
      alternatives: [
        { id: 'owner', label: '主管', businessEffect: '交由主管核对。' },
      ],
      targetRefs: [{ storyId: 'accounting', stepId }],
    },
  ];
  const { changes } = previewFlowRename(model, {
    mode: 'id',
    source: { kind: 'story', id: 'caller' },
    newId: 'billing',
  });
  expect(changes).toContainEqual({
    path: '/assumptions/0/targetRefs/0/stepId',
    before: stepId,
    after: 'billing/@accounting-call/finance#return',
  });
});

it('tracks an authored-only scene edit and keeps each overridden call local when changing the original operation', () => {
  const document = createRehearsablePaymentModel();
  const [story] = authoredStories(document);
  story.scenes[0]!.id = 'original';
  const replay: Story = {
    ...caller,
    scenes: [
      {
        id: 'review',
        title: '复核',
        steps: [
          {
            kind: 'reference',
            id: 'payment',
            storyRef: story.id,
            bindings: {},
            overrides: { label: '另一笔付款' },
          },
        ],
      },
    ],
  };
  const session = createModelSession({ document });
  const { document: before } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [replay, story] } },
  });
  const changed = structuredClone(story);
  changed.scenes[0]!.title = '交易记录';
  const { transaction } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [changed] } },
  });
  expect(transaction?.affectedIds).toEqual([story.id]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  const step = changed.scenes[0]!.steps[0]!;
  if (step.kind !== 'operation')
    throw new Error('Expected the issue operation');
  step.activity = '核对采购协议';
  const { document: after } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [changed] } },
  });
  expect(authoredStories(after)).toContainEqual(replay);
  expect(
    selectStoryPlans(after).map((plan) => plan.rows[0]!.step.activity),
  ).toEqual([step.activity, step.activity]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  const original = authoredStories(before).find((s) => s.id === story.id)!;
  const sign = original.scenes[0]!.steps[0]!;
  if (sign.kind !== 'operation')
    throw new Error('Expected the issue operation');
  sign.activity = '签约复核';
  const external = prepareCommittedTransaction(
    before,
    {
      baseline: before,
      operator: 'upsert_stories',
      rationale: '复核签约步骤',
      command: {
        operator: 'upsert_stories',
        input: { storySources: { upsert: [original] } },
      },
    },
    'mcp',
  );
  if (!external.transaction) throw new Error('Expected a story edit');
  session.applyCommittedTransaction(external.transaction);
  const patched = session.getDocument();
  expect(
    selectStoryPlans(patched).map((plan) => plan.rows[0]!.step.activity),
  ).toEqual(['签约复核', '签约复核']);
  expect(authoredStories(patched)).toEqual(
    expect.arrayContaining([original, replay]),
  );
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
});

it('binds only model references in a portable story, preserving aliases, prose and sample values', () => {
  const document = createCatalogModel();
  const publisher = document.entities.find(
    (entity) => entity.id === catalogIds.publisher,
  )!;
  if (publisher.category !== 'participant')
    throw new Error('Expected publisher');
  const { id: _, ...entity } = publisher;
  const key = 'party.archive';
  const session = createModelSession({ document });
  const story: Story = {
    ...narrative,
    id: 'archive',
    contextRef: catalogIds.context,
    rootEntityRef: key,
    inputs: { target: key },
    scenes: [
      {
        id: 'start',
        title: key,
        steps: [
          {
            kind: 'operation',
            id: key,
            activity: key,
            operation: { action: 'create' },
            objectRef: key,
            actorRef: catalogIds.ops,
            values: { status: key },
          },
          {
            kind: 'narrative',
            id: 'visit',
            text: '小林参观档案馆',
            activity: {
              actor: '小林',
              activity: '参观',
              workObject: key,
              objectRef: key,
            },
          },
        ],
      },
    ],
  };
  const request = plan(session, {
    op: 'create',
    entity: {
      ...entity,
      key,
      name: 'Archive',
      label: '档案馆',
      access: [
        { operation: 'create', scope: 'global', roleRefs: [catalogIds.ops] },
      ],
    },
  });
  request.commands.push({
    origin,
    command: { op: 'author_sources', sources: [story] },
  });
  const saved = session.applyPlan(request, scope);
  if (saved.status !== 'applied') throw new Error(JSON.stringify(saved));
  const archiveId = saved.document.entities.find((e) => e.key === key)!.id;
  expect(
    authoredStories(saved.document).find((s) => s.id === story.id),
  ).toMatchObject({
    rootEntityRef: archiveId,
    inputs: { target: archiveId },
    scenes: [
      {
        title: key,
        steps: [
          {
            id: key,
            activity: key,
            objectRef: archiveId,
            values: { status: key },
          },
          {
            id: 'visit',
            text: '小林参观档案馆',
            activity: { workObject: key, objectRef: archiveId },
          },
        ],
      },
    ],
  });
  expect(story.rootEntityRef).toBe(key);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(document);
});

it('rejects a portable attempt to mark a narrative as a record and rolls back a broken host batch', () => {
  const before = createEmptyDomainModel();
  const session = createModelSession({ document: before });
  expect(
    session.applyPlan(
      plan(session, {
        op: 'author_sources',
        sources: [{ ...narrative, provenance: 'record' }],
      }),
      scope,
    ),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'transaction.invalidSource' }],
  });
  expect(
    session.applyPlan(
      plan(session, { op: 'edit_story_sources', upsert: [narrative, caller] }),
      { ...scope, allowHostCommands: true },
    ),
  ).toMatchObject({ status: 'invalid' });
  expect(session.getDocument()).toBe(before);
  expect(session.canUndo()).toBe(false);
});

it('refuses stale format snapshots and history without changing the live document or undo stack', () => {
  const before = createEmptyDomainModel();
  const session = createModelSession({ document: before });
  const command = {
    operator: 'upsert_stories' as const,
    input: { storySources: { upsert: [narrative] } },
  };
  const { transaction } = prepareCommittedTransaction(
    before,
    {
      baseline: before,
      operator: command.operator,
      command,
      rationale: '记录通知',
    },
    'agent',
  );
  expect(transaction?.storyFormat).toBe(2);
  const { storyFormat: _format, ...manifest } = before.manifest;
  expect(() =>
    // @ts-expect-error External snapshots may omit the required story format.
    session.reloadDocument({ ...before, manifest }),
  ).toThrow(/storyFormat/);
  expect(() =>
    applyModelPatches(before, [
      { op: 'remove', path: '/manifest/storyFormat' },
    ]),
  ).toThrow(/storyFormat/);
  expect(() =>
    session.applyCommittedTransaction(
      JSON.parse(JSON.stringify({ ...transaction, storyFormat: 1 })),
    ),
  ).toThrow(expect.objectContaining({ code: 'transaction.invalidSource' }));
  expect(session.getDocument()).toBe(before);
  expect(session.canUndo()).toBe(false);
  session.applyCommittedTransaction(transaction!);
  expect(authoredStories(session.getDocument())).toEqual([narrative]);
  expect(
    session.applyPlan(
      plan(session, { op: 'remove', kind: 'story', ref: narrative.id }),
      scope,
    ).status,
  ).toBe('applied');
  expect(authoredStories(session.getDocument())).toEqual([]);
  expect(session.undo()).toBe(true);
  expect(authoredStories(session.getDocument())).toEqual([narrative]);
});
