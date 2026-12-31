import { expect, it } from 'vitest';
import { authoredStories, storyExecutionIndex } from '@evidence/model-core';
import type {
  ChangePlan,
  PlannedCommand,
} from '@evidence/model-core/change-plan';
import {
  catalogIds,
  createCatalogModel,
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
  const generated = storyExecutionIndex(before).generated[0]!;
  expect(authoredStories(before)).toContainEqual(mixed);
  expect(analyzeStoryDeleteImpact(before, narrative.id).hardBlockers).toEqual(
    expect.arrayContaining([mixed.id, caller.id]),
  );
  expect(() =>
    applyModelPatches(before, [
      {
        op: 'replace',
        path: '/stories',
        value: [{ ...narrative, id: generated }],
      },
    ]),
  ).toThrow(/步骤组/);
  expect(authoredStories(before)).not.toContainEqual(
    expect.objectContaining({ id: generated }),
  );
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
  expect(
    storyExecutionIndex(after).businessStories.find((s) => s.id === caller.id)
      ?.scenes[0],
  ).toMatchObject({ kind: 'narrative', text: '确认收到加急通知。' });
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
  for (const id of [generated, mixed.id, narrative.id]) {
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
  expect(storyExecutionIndex(pruned).generated).toEqual([]);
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
  expect(storyExecutionIndex(edited).issueStories[0].title).toBe('付款修订');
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
    storyExecutionIndex(after).issueStories.map((s) => s.steps[0]!.activity),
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
    storyExecutionIndex(patched).issueStories.map((s) => s.steps[0]!.activity),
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
  const legacy = structuredClone(before);
  delete legacy.manifest.storyFormat;
  expect(() => session.reloadDocument(legacy)).toThrow(/storyFormat/);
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
